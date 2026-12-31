"""Foreground worker loop for ragdata — embeds pending documents via Bifrost Gemini Embedding 2."""

from __future__ import annotations

import json as _json
import logging
import os
from pathlib import Path
import time
from typing import Any

from dotenv import load_dotenv
import httpx
import psycopg

from ragdata.documents import RagDoc, build_all_documents
from ragdata.paths import LOG_PATH, PROJECT_ROOT, STOP_FLAG_PATH, ensure_dirs
from ragdata.rate_limiter import EmbeddingRateLimiter

logger = logging.getLogger("ragdata.worker")

EMBEDDING_MODEL = os.getenv("RAGDATA_EMBEDDING_MODEL", "@cf/qwen/qwen3-embedding-0.6b")
EMBEDDING_DIM = 1024
MAX_BATCH_ITEMS = 50
MAX_BATCH_TOKENS = 14_000


def _resolve_cloudflare_config() -> tuple[str, str]:
    """Resolve Cloudflare API key & account ID from .env or ~/.bifrost/.env."""
    load_dotenv(PROJECT_ROOT / ".env")
    load_dotenv(Path.home() / ".bifrost" / ".env")
    key = (os.getenv("CLOUDFLARE_API_KEY") or "").strip()
    acct = (os.getenv("CLOUDFLARE_ACCOUNT_ID") or "").strip()
    if not key or not acct:
        raise RuntimeError("Faltan CLOUDFLARE_API_KEY o CLOUDFLARE_ACCOUNT_ID en .env / ~/.bifrost/.env")
    return acct, key


def _setup_logging() -> None:
    ensure_dirs()
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
        handlers=[logging.FileHandler(LOG_PATH, encoding="utf-8")],
    )


def _get_bifrost_config() -> tuple[str, str]:
    load_dotenv(PROJECT_ROOT / ".env")
    base_url = (os.getenv("BIFROST_BASE_URL") or "http://127.0.0.1:8080").rstrip("/")
    vk = os.getenv("BIFROST_RAG_VIRTUAL_KEY") or os.getenv("BIFROST_VIRTUAL_KEY") or ""
    return base_url, vk


def _vector_literal(vec: list[float]) -> str:
    return "[" + ",".join(f"{x:.6f}" for x in vec) + "]"


def sync_queue(dsn: str) -> dict[str, int]:
    """Build all RAG docs and enqueue only new or content-changed documents."""
    with psycopg.connect(dsn) as conn:
        docs = build_all_documents(conn)
        by_key = {(d.source_type, d.source_id): d for d in docs}
        with conn.cursor() as cur:
            cur.execute("SELECT source_type, source_id, content_hash, status FROM ops.ragdata_jobs")
            existing = {(r[0], r[1]): (r[2], r[3]) for r in cur.fetchall()}

            to_upsert: list[tuple[Any, ...]] = []
            for key, d in by_key.items():
                prev = existing.get(key)
                if prev is None or prev[0] != d.content_hash or prev[1] == "failed":
                    to_upsert.append((d.source_type, d.source_id, d.content_hash, "pending", d.tokens_est))

            if to_upsert:
                cur.executemany(
                    """
                    INSERT INTO ops.ragdata_jobs (source_type, source_id, content_hash, status, error_message, tokens_est, updated_at)
                    VALUES (%s, %s, %s, %s, NULL, %s, now())
                    ON CONFLICT (source_type, source_id) DO UPDATE
                      SET content_hash = EXCLUDED.content_hash,
                          status = EXCLUDED.status,
                          error_message = NULL,
                          tokens_est = EXCLUDED.tokens_est,
                          updated_at = now()
                    """,
                    to_upsert,
                )
        conn.commit()
    return {"total_docs": len(docs), "enqueued": len(to_upsert)}


def _embed_batch(
    client: httpx.Client,
    account_id: str,
    api_key: str,
    texts: list[str],
    model: str = EMBEDDING_MODEL,
) -> list[list[float]]:
    """True batched Cloudflare Workers AI embeddings: 1 HTTP request for the entire list."""
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/{model}"
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    payload = {"text": texts}
    for attempt in range(4):
        resp = client.post(url, headers=headers, json=payload)
        if resp.status_code == 200:
            res = resp.json().get("result") or {}
            data = res.get("data") or []
            return data
        if resp.status_code in (429, 500, 502, 503, 504):
            wait = 2.0 * (2 ** attempt)
            logger.warning("Cloudflare AI HTTP %s, retrying in %.1fs", resp.status_code, wait)
            time.sleep(wait)
            continue
        raise RuntimeError(f"Cloudflare AI HTTP {resp.status_code}: {resp.text[:240]}")
    raise RuntimeError("Cloudflare AI embedding batch failed after retries")


def run_worker() -> int:
    _setup_logging()
    load_dotenv(PROJECT_ROOT / ".env")
    dsn = os.environ["DATABASE_URL"]
    account_id, api_key = _resolve_cloudflare_config()
    model = os.getenv("RAGDATA_EMBEDDING_MODEL", EMBEDDING_MODEL)

    if STOP_FLAG_PATH.exists():
        STOP_FLAG_PATH.unlink(missing_ok=True)

    should_stop = lambda: STOP_FLAG_PATH.exists()

    logger.info("ragdata worker starting (model=%s, dim=%d)", model, EMBEDDING_DIM)
    # Seamlessly recover any previously failed jobs so we always reach 100%
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE ops.ragdata_jobs SET status = 'pending', error_message = NULL WHERE status = 'failed'")
            recovered = cur.rowcount
        conn.commit()
    if recovered:
        logger.info("Recovered %d previous job(s) back to pending.", recovered)

    sync_stats = sync_queue(dsn)
    logger.info("Queue synced: %s", sync_stats)

    with psycopg.connect(dsn) as conn:
        docs_by_key = {(d.source_type, d.source_id): d for d in build_all_documents(conn)}

    limiter = EmbeddingRateLimiter()
    processed_session = 0
    consecutive_errors = 0
    t_start = time.monotonic()

    with httpx.Client(timeout=45.0) as client, psycopg.connect(dsn) as conn:
        while not should_stop():
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT source_type, source_id, tokens_est
                    FROM ops.ragdata_jobs
                    WHERE status = 'pending'
                    ORDER BY
                        CASE source_type
                            WHEN 'app_manual' THEN 0
                            WHEN 'career_plan_guide' THEN 1
                            WHEN 'subject_overview' THEN 2
                            ELSE 3
                        END,
                        id ASC
                    LIMIT %s
                    """,
                    (MAX_BATCH_ITEMS * 2,),
                )
                rows = cur.fetchall()

            if not rows:
                logger.info("All ragdata jobs complete! session_done=%d", processed_session)
                limiter.snapshot({"running": False, "state": "complete", "session_done": processed_session})
                return 0

            # Pack a batch respecting both MAX_BATCH_ITEMS and MAX_BATCH_TOKENS
            batch: list[RagDoc] = []
            batch_tokens = 0
            for stype, sid, _tok in rows:
                doc = docs_by_key.get((stype, sid))
                if not doc:
                    continue
                if batch and (len(batch) >= MAX_BATCH_ITEMS or batch_tokens + doc.tokens_est > MAX_BATCH_TOKENS):
                    break
                batch.append(doc)
                batch_tokens += doc.tokens_est

            if not batch:
                break

            if not limiter.acquire(batch_tokens, items=len(batch), should_stop=should_stop):
                reason = "stopped" if should_stop() else "rpd_exhausted"
                logger.warning("Stopping ragdata worker: %s", reason)
                limiter.snapshot({"running": False, "state": reason, "session_done": processed_session})
                return 0

            try:
                vecs = _embed_batch(client, account_id, api_key, [d.content for d in batch], model=model)
                if len(vecs) != len(batch):
                    raise RuntimeError(f"Expected {len(batch)} vectors, got {len(vecs)}")

                with conn.cursor() as cur:
                    cur.executemany(
                        """
                        INSERT INTO ai.rag_documents
                            (instructor_id, institution_id, subject_id, source_type, source_id, content, content_hash, embedding, metadata, updated_at)
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s::vector, %s::jsonb, now())
                        ON CONFLICT (source_type, source_id) DO UPDATE
                          SET content = EXCLUDED.content,
                              content_hash = EXCLUDED.content_hash,
                              embedding = EXCLUDED.embedding,
                              metadata = EXCLUDED.metadata,
                              institution_id = EXCLUDED.institution_id,
                              subject_id = EXCLUDED.subject_id,
                              instructor_id = EXCLUDED.instructor_id,
                              updated_at = now()
                        """,
                        [
                            (
                                d.instructor_id,
                                d.institution_id,
                                d.subject_id,
                                d.source_type,
                                d.source_id,
                                d.content,
                                d.content_hash,
                                _vector_literal(v),
                                _json.dumps(d.metadata or {}, ensure_ascii=False),
                            )
                            for d, v in zip(batch, vecs)
                        ],
                    )
                    cur.executemany(
                        """
                        UPDATE ops.ragdata_jobs
                        SET status = 'done', error_message = NULL, updated_at = now()
                        WHERE source_type = %s AND source_id = %s
                        """,
                        [(d.source_type, d.source_id) for d in batch],
                    )
                conn.commit()
                processed_session += len(batch)
                consecutive_errors = 0
                elapsed = max(0.1, time.monotonic() - t_start)
                rate = processed_session / elapsed
                logger.info(
                    "Embedded batch=%d tokens≈%d | session_done=%d (%.1f docs/s)",
                    len(batch), batch_tokens, processed_session, rate,
                )
                limiter.snapshot({
                    "running": True,
                    "state": "running",
                    "model": model,
                    "session_done": processed_session,
                    "docs_per_sec": round(rate, 2),
                })
                time.sleep(0.05)
            except Exception as exc:
                conn.rollback()
                consecutive_errors += 1
                wait_s = min(60.0, 5.0 * (2 ** min(consecutive_errors - 1, 3)))
                logger.warning(
                    "Transient batch error (keeping pending for auto-retry in %.0fs): %s",
                    wait_s,
                    str(exc)[:180],
                )
                # Keep items as 'pending' so the daemon ALWAYS reaches 100% seamlessly
                time.sleep(wait_s)

    limiter.snapshot({"running": False, "state": "stopped", "session_done": processed_session})
    return 0
