"""Request, response and stream-event models."""

import re
from enum import StrEnum
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_MESSAGE_CHARS = 4_000
MAX_ASSISTANT_CHARS = 32_000
MAX_HISTORY_ITEMS = 20

# Characters with no place in a chat message: C0/C1 controls (except tab, LF, CR),
# unpaired surrogates, and invisible "tag" characters used to hide instructions.
_DISALLOWED_CHARS = re.compile(
    "[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff\U000e0000-\U000e007f]"
)


def sanitize_text(value: str) -> str:
    """Remove disallowed characters and surrounding whitespace."""
    return _DISALLOWED_CHARS.sub("", value).strip()


class ResearchMode(StrEnum):
    CONCISE = "concise"
    DEEP_DIVE = "deep_dive"
    COMPARATIVE = "comparative"


class ChatMessage(BaseModel):
    """One earlier turn. The ``system`` role is deliberately not accepted."""

    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=MAX_ASSISTANT_CHARS)

    @field_validator("content")
    @classmethod
    def clean_content(cls, value: str) -> str:
        cleaned = sanitize_text(value)
        if not cleaned:
            raise ValueError("content must not be blank")
        return cleaned

    @model_validator(mode="after")
    def enforce_user_limit(self) -> "ChatMessage":
        if self.role == "user" and len(self.content) > MAX_MESSAGE_CHARS:
            raise ValueError(f"user messages are limited to {MAX_MESSAGE_CHARS} characters")
        return self


class ChatRequest(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "example": {
                "message": "How does retrieval-augmented generation reduce hallucinations?",
                "mode": "concise",
                "history": [],
            }
        },
    )

    message: str = Field(min_length=1, max_length=MAX_MESSAGE_CHARS)
    mode: ResearchMode = ResearchMode.CONCISE
    history: list[ChatMessage] = Field(default_factory=list, max_length=MAX_HISTORY_ITEMS)

    @field_validator("message")
    @classmethod
    def clean_message(cls, value: str) -> str:
        cleaned = sanitize_text(value)
        if not cleaned:
            raise ValueError("message must not be blank")
        return cleaned


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    version: str
    llm_configured: bool


class ErrorDetail(BaseModel):
    code: str
    message: str
    request_id: str | None = None


class ErrorResponse(BaseModel):
    error: ErrorDetail


class MetaEvent(BaseModel):
    """First SSE event of every stream."""

    mode: ResearchMode
    model: str
    context_messages: int
    request_id: str | None = None


class TokenEvent(BaseModel):
    content: str


class DoneEvent(BaseModel):
    finish_reason: Literal["stop", "length", "content_filter"]


class StreamErrorEvent(BaseModel):
    code: str
    message: str
    retryable: bool
