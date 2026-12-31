"""Configuration loader for Chronos AI batch analysis."""

from __future__ import annotations

from dataclasses import dataclass
import logging
import os
from pathlib import Path

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class AISettings:
    """Runtime settings for the AI batch analysis pipeline."""

    database_url: str
    bifrost_base_url: str = "http://127.0.0.1:8080"
    bifrost_virtual_key: str | None = None
    bifrost_api_key: str | None = None
    model: str = "ifm/IFM/K2-Horizon-375B-A23B"
    max_reviews: int = 180
    max_input_tokens: int | None = None
    concurrency: int = 4
    timeout_seconds: float = 120.0
    max_retries: int = 3
    temperature: float = 0.1
    reasoning_effort: str | None = "high"
    log_level: str = "INFO"

    @classmethod
    def load(
        cls,
        *,
        env_path: Path | None = None,
        dsn_override: str | None = None,
        bifrost_url_override: str | None = None,
        virtual_key_override: str | None = None,
        model_override: str | None = None,
        max_reviews_override: int | None = None,
        max_input_tokens_override: int | None = None,
        concurrency_override: int | None = None,
        timeout_override: float | None = None,
        reasoning_effort_override: str | None = None,
    ) -> AISettings:
        load_dotenv(env_path or (PROJECT_ROOT / ".env"))
        db_url = dsn_override or os.getenv("DATABASE_URL")
        if not db_url:
            raise RuntimeError(
                "DATABASE_URL is not configured. Create .env from .env.example or pass --dsn."
            )

        base_url = (
            bifrost_url_override
            or os.getenv("BIFROST_BASE_URL")
            or "http://127.0.0.1:8080"
        ).rstrip("/")

        vk = virtual_key_override or os.getenv("BIFROST_VIRTUAL_KEY") or None
        api_key = os.getenv("BIFROST_API_KEY") or None
        model = model_override or os.getenv("BIFROST_MODEL") or "ifm/IFM/K2-Horizon-375B-A23B"
        raw_max_tokens = os.getenv("CHRONOS_AI_MAX_INPUT_TOKENS")
        max_input_tokens = (
            max_input_tokens_override
            if max_input_tokens_override is not None
            else (int(raw_max_tokens) if raw_max_tokens and raw_max_tokens.strip() else None)
        )

        return cls(
            database_url=db_url,
            bifrost_base_url=base_url,
            bifrost_virtual_key=vk,
            bifrost_api_key=api_key,
            model=model,
            max_reviews=(
                max_reviews_override
                if max_reviews_override is not None
                else int(os.getenv("CHRONOS_AI_MAX_REVIEWS", "180"))
            ),
            max_input_tokens=max_input_tokens,
            concurrency=(
                concurrency_override
                if concurrency_override is not None
                else int(os.getenv("CHRONOS_AI_CONCURRENCY", "4"))
            ),
            timeout_seconds=(
                timeout_override
                if timeout_override is not None
                else float(os.getenv("CHRONOS_AI_TIMEOUT", "120"))
            ),
            max_retries=int(os.getenv("CHRONOS_AI_MAX_RETRIES", "3")),
            temperature=float(os.getenv("CHRONOS_AI_TEMPERATURE", "0.1")),
            reasoning_effort=(
                None
                if (
                    (reasoning_effort_override or os.getenv("CHRONOS_AI_REASONING_EFFORT", "high"))
                    .strip()
                    .lower()
                    in ("", "off", "disabled", "null")
                )
                else (reasoning_effort_override or os.getenv("CHRONOS_AI_REASONING_EFFORT", "high")).strip().lower()
            ),
            log_level=os.getenv("CHRONOS_LOG_LEVEL", "INFO").upper(),
        )


def configure_logging(level: str = "INFO") -> None:
    """Configure concise structured logging to stderr."""
    logging.basicConfig(
        level=getattr(logging, level.upper(), logging.INFO),
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )
