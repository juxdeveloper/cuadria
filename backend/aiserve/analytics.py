"""PostgreSQL user tracking, RAG query analytics, feedback, and 2-year retention."""

from __future__ import annotations

import logging
import os
from typing import Any

from dotenv import load_dotenv
import psycopg

from aiserve.config import PROJECT_ROOT
from aiserve.quota import current_cdmx_date_str

logger = logging.getLogger(__name__)
_ENV_LOADED = False


def _ensure_env() -> None:
    global _ENV_LOADED
    if not _ENV_LOADED:
        load_dotenv(PROJECT_ROOT / ".env")
        _ENV_LOADED = True


def _get_db_url() -> str | None:
    _ensure_env()
    return os.getenv("DATABASE_URL") or None


def upsert_user(
    *,
    google_sub: str,
    email: str | None = None,
) -> int | None:
    """Create or update a user in `app.users` and return its internal `id`.

    Fail-open: returns None if DATABASE_URL is missing or PostgreSQL is unreachable.
    """
    sub = (google_sub or "").strip()
    if not sub:
        return None
    db_url = _get_db_url()
    if not db_url:
        return None

    clean_email = (email or "").strip().lower() or f"{sub}@google-sub.local"

    try:
        with psycopg.connect(db_url, connect_timeout=3) as conn:
            with conn.cursor() as cur:
                is_real_email = not clean_email.endswith("@google-sub.local")
                try:
                    cur.execute("SAVEPOINT upsert_user_sp")
                    cur.execute(
                        """
                        INSERT INTO app.users (google_sub, email, last_login_at, login_count, updated_at)
                        VALUES (%s, %s, now(), 1, now())
                        ON CONFLICT (google_sub) DO UPDATE
                          SET email = CASE
                                WHEN EXCLUDED.email NOT LIKE '%%@google-sub.local' THEN EXCLUDED.email
                                ELSE app.users.email
                              END,
                              display_name = NULL,
                              last_login_at = now(),
                              login_count = app.users.login_count + 1,
                              updated_at = now()
                        RETURNING id
                        """,
                        (sub, clean_email),
                    )
                    row = cur.fetchone()
                    cur.execute("RELEASE SAVEPOINT upsert_user_sp")
                except psycopg.errors.UniqueViolation:
                    cur.execute("ROLLBACK TO SAVEPOINT upsert_user_sp")
                    if not is_real_email:
                        raise
                    # Email already exists under a different/truncated google_sub:
                    # reconcile it in place to preserve chat_queries history.
                    cur.execute(
                        """
                        UPDATE app.users
                        SET google_sub = %s,
                            display_name = NULL,
                            last_login_at = now(),
                            login_count = login_count + 1,
                            updated_at = now()
                        WHERE lower(email) = %s
                        RETURNING id
                        """,
                        (sub, clean_email),
                    )
                    row = cur.fetchone()
                conn.commit()
                return int(row[0]) if row else None
    except Exception as exc:
        logger.warning("upsert_user failed for %s: %s", sub[:12], exc)
        return None


def log_chat_query(
    *,
    client_query_id: str | None,
    user_sub: str | None,
    user_email: str | None = None,
    user_name: str | None = None,
    topic: str,
    intent: str | None = None,
    skill_used: str | None = None,
    screen_route: str | None = None,
    router_source: str | None = None,
    prof_context_mode: str | None = None,
    recalled_context: bool = False,
    prompt_text: str,
    retrieval_count: int = 0,
    top_similarity_score: float | None = None,
    model_used: str | None = None,
    provider: str | None = None,
    tokens_in: int | None = None,
    tokens_out: int | None = None,
    latency_ms: int | None = None,
    status: str = "ok",
) -> None:
    """Persist a Cuadrix RAG query and its telemetry into `app.chat_queries`."""
    if not user_sub:
        return
    db_url = _get_db_url()
    if not db_url:
        return

    user_id = upsert_user(
        google_sub=user_sub,
        email=user_email,
    )
    if user_id is None:
        return

    cdmx_date = current_cdmx_date_str()
    try:
        with psycopg.connect(db_url, connect_timeout=3) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO app.chat_queries (
                        user_id, query_date, topic, intent, prompt_text,
                        tokens_in, tokens_out, client_query_id, skill_used,
                        screen_route, router_source, prof_context_mode,
                        recalled_context, retrieval_count, top_similarity_score,
                        model_used, provider, latency_ms, status
                    )
                    VALUES (
                        %s, %s, %s, %s, %s,
                        %s, %s, %s, %s,
                        %s, %s, %s,
                        %s, %s, %s,
                        %s, %s, %s, %s
                    )
                    ON CONFLICT (client_query_id) WHERE client_query_id IS NOT NULL DO NOTHING
                    """,
                    (
                        user_id,
                        cdmx_date,
                        (topic or "general")[:64],
                        intent[:64] if intent else None,
                        (prompt_text or "")[:4000],
                        tokens_in,
                        tokens_out,
                        client_query_id,
                        skill_used[:64] if skill_used else None,
                        screen_route[:160] if screen_route else None,
                        router_source[:64] if router_source else None,
                        prof_context_mode[:32] if prof_context_mode else None,
                        bool(recalled_context),
                        max(0, int(retrieval_count or 0)),
                        float(top_similarity_score) if top_similarity_score is not None else None,
                        model_used[:120] if model_used else None,
                        provider[:64] if provider else None,
                        int(latency_ms) if latency_ms is not None else None,
                        (status or "ok")[:32],
                    ),
                )
                conn.commit()
    except Exception as exc:
        logger.warning("log_chat_query failed: %s", exc)


def record_query_feedback(
    *,
    client_query_id: str,
    user_sub: str,
    feedback: int | None,
) -> bool:
    """Record or clear thumbs-up (1) / thumbs-down (-1) feedback for a query."""
    qid = (client_query_id or "").strip()
    sub = (user_sub or "").strip()
    if not qid or not sub:
        return False
    if feedback not in (-1, 1, None):
        return False

    db_url = _get_db_url()
    if not db_url:
        return False

    try:
        with psycopg.connect(db_url, connect_timeout=3) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE app.chat_queries q
                    SET feedback = %s,
                        feedback_at = CASE WHEN %s IS NULL THEN NULL ELSE now() END
                    FROM app.users u
                    WHERE q.user_id = u.id
                      AND q.client_query_id = %s
                      AND u.google_sub = %s
                    """,
                    (feedback, feedback, qid, sub),
                )
                updated = cur.rowcount > 0
                conn.commit()
                return updated
    except Exception as exc:
        logger.warning("record_query_feedback failed: %s", exc)
        return False


def purge_inactive_users(retention_years: int = 2) -> dict[str, int]:
    """Execute the 2-year inactivity retention purge in PostgreSQL."""
    db_url = _get_db_url()
    if not db_url:
        return {"deletedUsers": 0, "deletedQuotaRows": 0}
    interval_str = f"{max(1, int(retention_years))} years"
    try:
        with psycopg.connect(db_url, connect_timeout=10) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT deleted_users, deleted_quota_rows FROM app.purge_inactive_users(%s::interval)",
                    (interval_str,),
                )
                row = cur.fetchone()
                conn.commit()
                return {
                    "deletedUsers": int(row[0]) if row else 0,
                    "deletedQuotaRows": int(row[1]) if row else 0,
                }
    except Exception as exc:
        logger.warning("purge_inactive_users failed: %s", exc)
        return {"deletedUsers": 0, "deletedQuotaRows": 0}
