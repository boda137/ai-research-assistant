"""FastAPI application: middleware, rate limiting, error handling and routes."""

import asyncio
import contextlib
import logging
import math
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel
from slowapi import Limiter
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address
from starlette.datastructures import Headers, MutableHeaders
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import __version__
from app.config import get_settings
from app.llm_service import LLMService
from app.schemas import (
    ChatRequest,
    DoneEvent,
    ErrorDetail,
    ErrorResponse,
    HealthResponse,
    MetaEvent,
    StreamErrorEvent,
    TokenEvent,
)

settings = get_settings()
logging.basicConfig(
    level=settings.log_level, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
)
logger = logging.getLogger("app")

limiter = Limiter(key_func=get_remote_address, storage_uri=settings.rate_limit_storage_uri)

EVENT_NAMES: dict[type[BaseModel], str] = {
    MetaEvent: "meta",
    TokenEvent: "token",
    DoneEvent: "done",
    StreamErrorEvent: "error",
}


def error_response(
    request: Request | None,
    status_code: int,
    code: str,
    message: str,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    """Build the single error envelope used by every non-streaming failure."""
    request_id = getattr(request.state, "request_id", None) if request else None
    body = ErrorResponse(error=ErrorDetail(code=code, message=message, request_id=request_id))
    return JSONResponse(body.model_dump(), status_code=status_code, headers=headers)


# --- ASGI middleware (pure ASGI, so streaming responses are never buffered) ---------


class SecurityHeadersMiddleware:
    """Attach a request ID and defensive response headers."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request_id = uuid.uuid4().hex
        scope.setdefault("state", {})["request_id"] = request_id

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["X-Request-ID"] = request_id
                headers["X-Content-Type-Options"] = "nosniff"
                headers["X-Frame-Options"] = "DENY"
                headers["Referrer-Policy"] = "no-referrer"
                headers.setdefault("Cache-Control", "no-store")
            await send(message)

        await self.app(scope, receive, send_with_headers)


class BodySizeLimitMiddleware:
    """Reject oversized bodies before they are parsed, with or without Content-Length."""

    def __init__(self, app: ASGIApp, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] not in {"POST", "PUT", "PATCH"}:
            await self.app(scope, receive, send)
            return

        declared = Headers(scope=scope).get("content-length", "")
        if declared.isdigit() and int(declared) > self.max_bytes:
            await self._reject(scope, receive, send)
            return

        buffered: list[Message] = []
        size = 0
        while True:
            message = await receive()
            buffered.append(message)
            if message["type"] != "http.request":
                break
            size += len(message.get("body", b""))
            if size > self.max_bytes:
                await self._reject(scope, receive, send)
                return
            if not message.get("more_body", False):
                break

        async def replay() -> Message:
            return buffered.pop(0) if buffered else await receive()

        await self.app(scope, replay, send)

    async def _reject(self, scope: Scope, receive: Receive, send: Send) -> None:
        response = error_response(
            Request(scope), 413, "payload_too_large", "The request body is too large."
        )
        await response(scope, receive, send)


# --- Application ---------------------------------------------------------------------


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    service = LLMService(settings)
    application.state.llm_service = service
    if not service.is_configured:
        logger.warning("OPENAI_API_KEY is not set; chat requests will return 503.")
    try:
        yield
    finally:
        await service.aclose()


app = FastAPI(
    title="AI Research Assistant API",
    version=__version__,
    lifespan=lifespan,
    docs_url=None if settings.is_production else "/docs",
    redoc_url=None,
    openapi_url=None if settings.is_production else "/openapi.json",
)
app.state.limiter = limiter

# The last middleware added is the outermost. CORS is outermost so that browsers can
# read error responses such as 413 and 429.
app.add_middleware(BodySizeLimitMiddleware, max_bytes=settings.max_request_bytes)
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "Accept"],
    expose_headers=["Retry-After", "X-Request-ID"],
    max_age=600,
)


@app.exception_handler(RateLimitExceeded)
async def handle_rate_limit(request: Request, exc: RateLimitExceeded) -> JSONResponse:
    retry_after = 60
    current = getattr(request.state, "view_rate_limit", None)
    if current is not None:
        item, identifiers = current
        reset_at = limiter.limiter.get_window_stats(item, *identifiers).reset_time
        retry_after = max(1, math.ceil(reset_at - time.time()))
    return error_response(
        request,
        429,
        "rate_limit_exceeded",
        f"Too many requests. Try again in {retry_after} seconds.",
        headers={"Retry-After": str(retry_after)},
    )


@app.exception_handler(RequestValidationError)
async def handle_validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
    # Report where and why, but never echo the submitted values back.
    problems = [
        f"{'.'.join(str(part) for part in error['loc'] if part != 'body') or 'body'}: "
        f"{error['msg']}"
        for error in exc.errors()[:5]
    ]
    return error_response(request, 422, "validation_error", "; ".join(problems))


@app.exception_handler(StarletteHTTPException)
async def handle_http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
    return error_response(request, exc.status_code, "http_error", str(exc.detail), exc.headers)


@app.exception_handler(Exception)
async def handle_unexpected_error(request: Request, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled error request_id=%s", getattr(request.state, "request_id", None))
    return error_response(request, 500, "internal_error", "An unexpected error occurred.")


# --- Dependencies and streaming helpers ----------------------------------------------


@limiter.limit(settings.rate_limit)
async def enforce_rate_limit(request: Request) -> None:
    """Count one request against the caller's IP.

    Used as a dependency so that requests failing schema validation are counted too.
    """


def get_llm_service(request: Request) -> LLMService:
    return request.app.state.llm_service


def format_sse(event: BaseModel) -> str:
    # JSON escapes newlines, so each payload always fits on a single "data:" line.
    return f"event: {EVENT_NAMES[type(event)]}\ndata: {event.model_dump_json()}\n\n"


async def with_heartbeat(source: AsyncIterator[str], interval: float) -> AsyncIterator[str]:
    """Interleave SSE comments while ``source`` is quiet (e.g. while a model reasons).

    ``source`` is consumed inside one dedicated task, which is cancelled if the client
    goes away; that cancellation closes the upstream OpenAI request.
    """
    queue: asyncio.Queue[str | None] = asyncio.Queue(maxsize=64)

    async def produce() -> None:
        try:
            async for item in source:
                await queue.put(item)
        except Exception:
            logger.exception("Stream producer failed")
        await queue.put(None)

    producer = asyncio.create_task(produce())
    try:
        while True:
            try:
                item = await asyncio.wait_for(queue.get(), timeout=interval)
            except TimeoutError:
                yield ": keep-alive\n\n"
                continue
            if item is None:
                return
            yield item
    finally:
        producer.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await producer


# --- Routes --------------------------------------------------------------------------


@app.get("/api/health", response_model=HealthResponse, tags=["system"])
async def health(llm: LLMService = Depends(get_llm_service)) -> HealthResponse:
    return HealthResponse(version=__version__, llm_configured=llm.is_configured)


@app.post(
    "/api/chat/stream",
    tags=["chat"],
    dependencies=[Depends(enforce_rate_limit)],
    response_class=StreamingResponse,
    responses={
        200: {"content": {"text/event-stream": {}}, "description": "Server-Sent Events"},
        413: {"model": ErrorResponse},
        422: {"model": ErrorResponse},
        429: {"model": ErrorResponse},
        503: {"model": ErrorResponse},
    },
)
async def chat_stream(
    payload: ChatRequest,
    request: Request,
    llm: LLMService = Depends(get_llm_service),
):
    request_id: str = request.state.request_id
    if not llm.is_configured:
        return error_response(
            request, 503, "llm_not_configured", "The server has no AI API key configured."
        )

    messages = llm.build_messages(payload)

    async def events() -> AsyncIterator[str]:
        yield format_sse(
            MetaEvent(
                mode=payload.mode,
                model=llm.model,
                context_messages=len(messages) - 1,
                request_id=request_id,
            )
        )
        async for event in llm.stream_reply(messages, request_id):
            yield format_sse(event)

    return StreamingResponse(
        with_heartbeat(events(), settings.sse_heartbeat_seconds),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )
