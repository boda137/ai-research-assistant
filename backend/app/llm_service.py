"""Conversation windowing, async OpenAI streaming and upstream error handling."""

import logging
from collections.abc import AsyncIterator, Sequence
from typing import Any

import openai
from openai import AsyncOpenAI

from app.config import Settings
from app.prompts import PromptManager, prompt_manager
from app.schemas import ChatMessage, ChatRequest, DoneEvent, StreamErrorEvent, TokenEvent

logger = logging.getLogger(__name__)

StreamEvent = TokenEvent | DoneEvent | StreamErrorEvent


def apply_sliding_window(
    history: Sequence[ChatMessage], new_message: str, window_size: int
) -> list[dict[str, str]]:
    """Return the last ``window_size`` messages, always ending with the new one.

    The system prompt is not part of the window; the caller prepends it.
    """
    if window_size < 1:
        raise ValueError("window_size must be at least 1")
    conversation = [{"role": item.role, "content": item.content} for item in history]
    conversation.append({"role": "user", "content": new_message})
    return conversation[-window_size:]


def _error(code: str, message: str, retryable: bool) -> StreamErrorEvent:
    return StreamErrorEvent(code=code, message=message, retryable=retryable)


def translate_error(exc: Exception) -> StreamErrorEvent:
    """Map an exception to a safe, user-facing event without leaking upstream details."""
    # Order matters: subclasses must be checked before their base classes.
    if isinstance(exc, (openai.AuthenticationError, openai.PermissionDeniedError)):
        return _error("llm_auth_error", "The AI service rejected the server's credentials.", False)
    if isinstance(exc, openai.RateLimitError):
        if exc.code == "insufficient_quota":
            return _error("llm_quota_exceeded", "The AI service quota is exhausted.", False)
        return _error("llm_rate_limited", "The AI service is busy. Try again shortly.", True)
    if isinstance(exc, openai.NotFoundError):
        return _error("llm_model_unavailable", "The configured AI model is unavailable.", False)
    if isinstance(exc, openai.BadRequestError):
        if exc.code == "context_length_exceeded":
            return _error(
                "context_too_long", "This conversation is too long. Clear the chat.", False
            )
        return _error("llm_bad_request", "The AI service could not process this request.", False)
    if isinstance(exc, openai.APITimeoutError):
        return _error("llm_timeout", "The AI service took too long to respond.", True)
    if isinstance(exc, openai.APIConnectionError):
        return _error("llm_unreachable", "Could not reach the AI service.", True)
    if isinstance(exc, openai.APIError):
        return _error("llm_upstream_error", "The AI service returned an error.", True)
    return _error("internal_error", "Something went wrong while generating a reply.", True)


class LLMService:
    """Thin asynchronous wrapper around the OpenAI Chat Completions streaming API."""

    def __init__(
        self,
        settings: Settings,
        prompts: PromptManager = prompt_manager,
        client: AsyncOpenAI | None = None,
    ) -> None:
        self._settings = settings
        self._prompts = prompts
        self._client = client
        if self._client is None and settings.llm_configured:
            self._client = AsyncOpenAI(
                api_key=settings.openai_api_key.get_secret_value().strip(),
                base_url=settings.openai_base_url,
                timeout=settings.openai_timeout_seconds,
                max_retries=settings.openai_max_retries,
            )

    @property
    def is_configured(self) -> bool:
        return self._client is not None

    @property
    def model(self) -> str:
        return self._settings.openai_model

    def build_messages(self, request: ChatRequest) -> list[dict[str, str]]:
        system = {"role": "system", "content": self._prompts.build_system_prompt(request.mode)}
        window = apply_sliding_window(
            request.history, request.message, self._settings.context_window_messages
        )
        return [system, *window]

    def _completion_options(self, messages: list[dict[str, str]]) -> dict[str, Any]:
        options: dict[str, Any] = {
            "model": self._settings.openai_model,
            "messages": messages,
            "stream": True,
            "max_completion_tokens": self._settings.openai_max_output_tokens,
        }
        if self._settings.openai_temperature is not None:
            options["temperature"] = self._settings.openai_temperature
        if self._settings.openai_reasoning_effort is not None:
            options["reasoning_effort"] = self._settings.openai_reasoning_effort
        return options

    async def stream_reply(
        self, messages: list[dict[str, str]], request_id: str | None = None
    ) -> AsyncIterator[StreamEvent]:
        """Yield token events, then exactly one terminal ``done`` or ``error`` event."""
        if self._client is None:
            yield _error("llm_not_configured", "The server has no AI API key configured.", False)
            return

        finish_reason: str | None = None
        produced_text = False
        try:
            stream = await self._client.chat.completions.create(
                **self._completion_options(messages)
            )
            # The context manager closes the upstream connection, including when the
            # browser disconnects and this generator is cancelled.
            async with stream:
                async for chunk in stream:
                    if not chunk.choices:
                        continue
                    choice = chunk.choices[0]
                    text = choice.delta.content or getattr(choice.delta, "refusal", None)
                    if text:
                        produced_text = True
                        yield TokenEvent(content=text)
                    if choice.finish_reason:
                        finish_reason = choice.finish_reason
        except Exception as exc:  # converted to a safe event; cancellation still propagates
            event = translate_error(exc)
            # Only metadata is logged: upstream messages can echo prompts or key fragments.
            logger.error(
                "LLM request failed request_id=%s code=%s type=%s status=%s",
                request_id,
                event.code,
                type(exc).__name__,
                getattr(exc, "status_code", None),
            )
            yield event
            return

        if finish_reason is None:
            yield _error("stream_interrupted", "The reply was cut off. Please retry.", True)
        elif not produced_text:
            yield _error(
                "empty_response",
                "The model returned no text. Try a narrower question.",
                True,
            )
        else:
            known = finish_reason if finish_reason in {"length", "content_filter"} else "stop"
            yield DoneEvent(finish_reason=known)

    async def aclose(self) -> None:
        if self._client is not None:
            await self._client.close()
