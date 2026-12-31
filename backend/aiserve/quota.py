"""Server-side per-user CDMX daily quota enforcement in PostgreSQL."""

from __future__ import annotations

from datetime import datetime, timedelta
import logging
import os
from typing import Any
from zoneinfo import ZoneInfo

from dotenv import load_dotenv
import psycopg

from aiserve.config import PROJECT_ROOT

logger = logging.getLogger(__name__)

DAILY_LIMIT = 20
CDMX_TZ = ZoneInfo("America/Mexico_City")
_ENV_LOADED = False


def _ensure_env() -> None:
    global _ENV_LOADED
    if not _ENV_LOADED:
        load_dotenv(PROJECT_ROOT / ".env")
        _ENV_LOADED = True


def _get_db_url() -> str | None:
    _ensure_env()
    return os.getenv("DATABASE_URL") or None


def current_cdmx_date_str() -> str:
    return datetime.now(CDMX_TZ).strftime("%Y-%m-%d")


def next_reset_cdmx_iso() -> str:
    now = datetime.now(CDMX_TZ)
    tomorrow = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    return tomorrow.isoformat()


def get_quota_status(
    user_sub: str | None,
    limit: int = DAILY_LIMIT,
    unlimited: bool = False,
) -> dict[str, Any]:
    """Return current `{ used, limit, remaining, unlimited, date, resetsAt }` without incrementing."""
    date_str = current_cdmx_date_str()
    resets_at = next_reset_cdmx_iso()
    if not user_sub:
        return {
            "used": 0,
            "limit": limit,
            "remaining": limit,
            "unlimited": unlimited,
            "date": date_str,
            "resetsAt": resets_at,
        }
    db_url = _get_db_url()
    if not db_url:
        return {
            "used": 0,
            "limit": limit,
            "remaining": limit,
            "unlimited": unlimited,
            "date": date_str,
            "resetsAt": resets_at,
        }
    try:
        with psycopg.connect(db_url, connect_timeout=3) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT used_count FROM ops.cuadrix_daily_quota WHERE user_sub = %s AND cdmx_date = %s",
                    (user_sub, date_str),
                )
                row = cur.fetchone()
                used = int(row[0]) if row else 0
    except Exception as exc:
        logger.warning("Quota read failed for %s: %s", user_sub[:12], exc)
        used = 0
    return {
        "used": used,
        "limit": limit,
        "remaining": limit if unlimited else max(0, limit - used),
        "unlimited": unlimited,
        "date": date_str,
        "resetsAt": resets_at,
    }


def consume_quota_if_allowed(
    user_sub: str | None,
    limit: int = DAILY_LIMIT,
    unlimited: bool = False,
) -> tuple[bool, dict[str, Any]]:
    """Atomically increment daily quota ONLY when called after a successful response.
    When `unlimited=True` (strictly verified server-side admin email), always allows past 20/20.
    """
    date_str = current_cdmx_date_str()
    resets_at = next_reset_cdmx_iso()
    if not user_sub:
        return True, {
            "used": 0,
            "limit": limit,
            "remaining": limit,
            "unlimited": unlimited,
            "date": date_str,
            "resetsAt": resets_at,
        }
    db_url = _get_db_url()
    if not db_url:
        return True, {
            "used": 0,
            "limit": limit,
            "remaining": limit,
            "unlimited": unlimited,
            "date": date_str,
            "resetsAt": resets_at,
        }
    try:
        with psycopg.connect(db_url, connect_timeout=3) as conn:
            with conn.cursor() as cur:
                if unlimited:
                    cur.execute(
                        """
                        INSERT INTO ops.cuadrix_daily_quota (user_sub, cdmx_date, used_count, updated_at)
                        VALUES (%s, %s, 1, now())
                        ON CONFLICT (user_sub, cdmx_date) DO UPDATE
                          SET used_count = ops.cuadrix_daily_quota.used_count + 1,
                              updated_at = now()
                        RETURNING used_count
                        """,
                        (user_sub, date_str),
                    )
                    row = cur.fetchone()
                    conn.commit()
                    used = int(row[0]) if row else 1
                    return True, {
                        "used": used,
                        "limit": limit,
                        "remaining": limit,
                        "unlimited": True,
                        "date": date_str,
                        "resetsAt": resets_at,
                    }
                cur.execute(
                    """
                    INSERT INTO ops.cuadrix_daily_quota (user_sub, cdmx_date, used_count, updated_at)
                    VALUES (%s, %s, 1, now())
                    ON CONFLICT (user_sub, cdmx_date) DO UPDATE
                      SET used_count = ops.cuadrix_daily_quota.used_count + 1,
                          updated_at = now()
                      WHERE ops.cuadrix_daily_quota.used_count < %s
                    RETURNING used_count
                    """,
                    (user_sub, date_str, limit),
                )
                row = cur.fetchone()
                if row is not None:
                    conn.commit()
                    used = int(row[0])
                    return True, {
                        "used": used,
                        "limit": limit,
                        "remaining": max(0, limit - used),
                        "unlimited": False,
                        "date": date_str,
                        "resetsAt": resets_at,
                    }
                cur.execute(
                    "SELECT used_count FROM ops.cuadrix_daily_quota WHERE user_sub = %s AND cdmx_date = %s",
                    (user_sub, date_str),
                )
                cur_row = cur.fetchone()
                used = int(cur_row[0]) if cur_row else limit
            conn.commit()
            return False, {
                "used": used,
                "limit": limit,
                "remaining": 0,
                "unlimited": False,
                "date": date_str,
                "resetsAt": resets_at,
            }
    except Exception as exc:
        logger.warning("Quota increment failed for %s: %s", user_sub[:12], exc)
        # Fail-open on transient DB error so user isn't blocked unjustly
        return True, {
            "used": 0,
            "limit": limit,
            "remaining": limit,
            "unlimited": unlimited,
            "date": date_str,
            "resetsAt": resets_at,
        }
