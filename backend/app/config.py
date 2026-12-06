"""Application configuration, loaded from environment variables and ``backend/.env``."""

from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from limits import parse_many
from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ENV_FILE = Path(__file__).resolve().parent.parent / ".env"


class Settings(BaseSettings):
    """Typed, validated settings. Invalid values stop the app at startup."""

    model_config = SettingsConfigDict(
        env_file=ENV_FILE,
        env_file_encoding="utf-8",
        env_ignore_empty=True,
        extra="ignore",
    )

    # OpenAI
    openai_api_key: SecretStr = SecretStr("")
    openai_model: str = "gpt-6-luna"
    openai_base_url: str | None = None
    openai_reasoning_effort: Literal["none", "low", "medium", "high", "xhigh"] | None = None
    openai_temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    openai_max_output_tokens: int = Field(default=8192, ge=256, le=128_000)
    openai_timeout_seconds: float = Field(default=60.0, gt=0)
    openai_max_retries: int = Field(default=2, ge=0, le=5)

    # Security
    allowed_origins: str = "http://localhost:3000,http://127.0.0.1:3000"
    rate_limit: str = "15/minute"
    rate_limit_storage_uri: str = "memory://"
    max_request_bytes: int = Field(default=1_000_000, ge=10_000, le=10_000_000)

    # Conversation memory
    context_window_messages: int = Field(default=10, ge=1, le=50)

    # Server
    environment: Literal["development", "production"] = "development"
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"
    sse_heartbeat_seconds: float = Field(default=15.0, gt=0, le=60)

    @field_validator("allowed_origins")
    @classmethod
    def validate_origins(cls, value: str) -> str:
        origins = [item.strip().rstrip("/") for item in value.split(",") if item.strip()]
        if not origins:
            raise ValueError("ALLOWED_ORIGINS must list at least one origin")
        for origin in origins:
            parts = urlsplit(origin)
            if "*" in origin or parts.scheme not in {"http", "https"} or not parts.netloc:
                raise ValueError(f"Invalid origin {origin!r}: use exact http(s) origins")
            if parts.path or parts.query or parts.fragment:
                raise ValueError(f"Invalid origin {origin!r}: remove the path or query")
        return ",".join(origins)

    @field_validator("rate_limit")
    @classmethod
    def validate_rate_limit(cls, value: str) -> str:
        parse_many(value)  # raises ValueError on bad syntax
        return value

    @property
    def cors_origins(self) -> list[str]:
        return self.allowed_origins.split(",")

    @property
    def is_production(self) -> bool:
        return self.environment == "production"

    @property
    def llm_configured(self) -> bool:
        return bool(self.openai_api_key.get_secret_value().strip())


@lru_cache
def get_settings() -> Settings:
    """Return the process-wide settings instance."""
    return Settings()
