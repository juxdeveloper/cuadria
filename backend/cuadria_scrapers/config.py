"""Configuration loader for Cuadria scrapers."""

from __future__ import annotations

from dataclasses import dataclass
import logging
import os
from pathlib import Path

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class Settings:
    """Runtime settings loaded from environment / `.env`."""

    database_url: str
    log_level: str = "INFO"
    http_timeout: float = 30.0

    @classmethod
    def load(cls, env_path: Path | None = None, dsn_override: str | None = None) -> Settings:
        load_dotenv(env_path or (PROJECT_ROOT / ".env"))
        db_url = dsn_override or os.getenv("DATABASE_URL")
        if not db_url:
            raise RuntimeError(
                "DATABASE_URL is not configured. Create .env from .env.example or pass --dsn."
            )
        return cls(
            database_url=db_url,
            log_level=os.getenv("CUADRIA_LOG_LEVEL", "INFO").upper(),
            http_timeout=float(os.getenv("CUADRIA_HTTP_TIMEOUT", "30")),
        )


def configure_logging(level: str = "INFO") -> None:
    """Configure concise structured logging to stderr."""
    logging.basicConfig(
        level=getattr(logging, level.upper(), logging.INFO),
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )
