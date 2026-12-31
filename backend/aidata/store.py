"""PostgreSQL repository for aidata jobs, failures, daemon state, and dataset overview."""

from __future__ import annotations

from datetime import datetime, timezone
import json
from typing import Any

import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from chronos_ai.db import SQL_USEFUL_REVIEW_FILTER
from chronos_ai.prompt import PROMPT_VERSION


class JobConflictError(RuntimeError):
    """Raised when an active job with the same key already exists."""


def merge_provider_stats(
    base_list: list[dict[str, Any]] | None,
    add_list: list[dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    """Merge per-provider telemetry lists, summing counters and preserving latest metadata."""
    merged: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    for source in (base_list or [], add_list or []):
        if not isinstance(source, list):
            continue
        for item in source:
            if not isinstance(item, dict) or not item.get("provider"):
                continue
            prov = str(item["provider"])
            if prov not in merged:
                merged[prov] = {
                    "provider": prov,
                    "model": item.get("model"),
                    "priority": item.get("priority"),
                    "rpm_limit": item.get("rpm_limit"),
                    "concurrency": item.get("concurrency"),
                    "saved": 0,
                    "skipped": 0,
                    "failed": 0,
                    "prompt_tokens": 0,
                    "completion_tokens": 0,
                    "exhausted": bool(item.get("exhausted")),
                }
                order.append(prov)
            dst = merged[prov]
            for fld in ("model", "priority", "rpm_limit", "concurrency"):
                if item.get(fld) is not None:
                    dst[fld] = item[fld]
            dst["exhausted"] = bool(item.get("exhausted"))
            for counter in ("saved", "skipped", "failed", "prompt_tokens", "completion_tokens"):
                dst[counter] += int(item.get(counter) or 0)
    return [merged[p] for p in order]


def _job_elapsed_seconds(job: dict[str, Any]) -> float:
    started = job.get("started_at")
    if not isinstance(started, datetime):
        return 0.0
    end = job.get("finished_at") or job.get("paused_at") or job.get("updated_at") or datetime.now(timezone.utc)
    if not isinstance(end, datetime):
        end = datetime.now(timezone.utc)
    return max(0.0, (end - started).total_seconds())


def build_history_offset(job: dict[str, Any]) -> dict[str, Any]:
    """Snapshot cumulative counters of a job so resuming in-place preserves totals."""
    meta = job.get("metadata") if isinstance(job.get("metadata"), dict) else {}
    prev_off = meta.get("history_offset") if isinstance(meta.get("history_offset"), dict) else {}
    elapsed_prev = float(prev_off.get("elapsed_seconds") or 0.0)
    run_started_raw = meta.get("run_started_at")
    if isinstance(run_started_raw, str):
        try:
            rs = datetime.fromisoformat(run_started_raw.replace("Z", "+00:00"))
            end = job.get("finished_at") or job.get("paused_at") or job.get("updated_at") or datetime.now(timezone.utc)
            if not isinstance(end, datetime):
                end = datetime.now(timezone.utc)
            run_elapsed = max(0.0, (end - rs).total_seconds())
            elapsed_total = elapsed_prev + run_elapsed
        except ValueError:
            elapsed_total = _job_elapsed_seconds(job)
    else:
        elapsed_total = _job_elapsed_seconds(job)

    providers = meta.get("providers") if isinstance(meta.get("providers"), list) else []
    return {
        "done": int(job.get("progress_done") or 0),
        "saved": int(job.get("saved_count") or 0),
        "skipped": int(job.get("skipped_count") or 0),
        "failed": int(job.get("failed_count") or 0),
        "prompt_tokens": int(job.get("prompt_tokens") or 0),
        "completion_tokens": int(job.get("completion_tokens") or 0),
        "fallback_count": int(job.get("fallback_count") or 0),
        "elapsed_seconds": round(elapsed_total, 2),
        "providers": providers,
    }


class AIDataStore:
    """Thread-safe pooled PostgreSQL store for `ops.aidata_*` tables."""

    def __init__(self, dsn: str, min_size: int = 1, max_size: int = 6) -> None:
        self.dsn = dsn
        self._pool = ConnectionPool(
            conninfo=dsn,
            min_size=min_size,
            max_size=max_size,
            kwargs={"row_factory": dict_row},
            open=True,
        )

    def close(self) -> None:
        self._pool.close()

    def __enter__(self) -> AIDataStore:
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    # ------------------------------------------------------------------
    # Daemon state & router config
    # ------------------------------------------------------------------

    def get_daemon_state(self) -> dict[str, Any]:
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT * FROM ops.aidata_daemon_state WHERE id = 1")
                row = cur.fetchone()
        return dict(row) if row else {"id": 1, "status": "stopped", "pid": None, "router_config": {}}

    def set_daemon_state(self, *, status: str, pid: int | None, socket_path: str | None) -> None:
        now = datetime.now(timezone.utc)
        started_at = now if status == "running" else None
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE ops.aidata_daemon_state
                    SET status = %s,
                        pid = %s,
                        socket_path = %s,
                        started_at = COALESCE(%s, started_at),
                        updated_at = now()
                    WHERE id = 1
                    """,
                    (status, pid, socket_path, started_at),
                )
            conn.commit()

    def save_router_config(self, config: dict[str, Any]) -> None:
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE ops.aidata_daemon_state
                    SET router_config = %s::jsonb,
                        updated_at = now()
                    WHERE id = 1
                    """,
                    (json.dumps(config),),
                )
            conn.commit()

    def load_router_config(self) -> dict[str, Any]:
        state = self.get_daemon_state()
        cfg = state.get("router_config")
        return dict(cfg) if isinstance(cfg, dict) else {}

    # ------------------------------------------------------------------
    # Job lifecycle
    # ------------------------------------------------------------------

    def recover_orphaned_jobs(self) -> int:
        """Mark stale `running` jobs from a crashed daemon as `paused`."""
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE ops.aidata_jobs
                    SET status = 'paused',
                        paused_at = now(),
                        worker_pid = NULL,
                        last_error = COALESCE(last_error, 'Recovered after daemon restart'),
                        updated_at = now()
                    WHERE status = 'running'
                    """
                )
                count = cur.rowcount
            conn.commit()
        return count

    def enqueue_job(
        self,
        *,
        job_key: str,
        mode: str,
        instructor_ids: list[int] | None = None,
        min_reviews: int = 1,
        limit_count: int | None = None,
        concurrency: int = 2,
        max_input_tokens: int | None = None,
        max_reviews: int = 180,
        model_override: str | None = None,
        force: bool = False,
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        sql = """
            INSERT INTO ops.aidata_jobs (
                job_key, mode, status, instructor_ids, min_reviews, limit_count,
                concurrency, max_input_tokens, max_reviews, model_override, force, metadata
            )
            VALUES (
                %s, %s, 'queued', %s, %s, %s,
                %s, %s, %s, %s, %s, %s::jsonb
            )
            RETURNING *
        """
        try:
            with self._pool.connection() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        sql,
                        (
                            job_key,
                            mode,
                            instructor_ids,
                            min_reviews,
                            limit_count,
                            max(1, concurrency),
                            max_input_tokens,
                            max(1, max_reviews),
                            model_override,
                            force,
                            json.dumps(metadata or {}),
                        ),
                    )
                    row = cur.fetchone()
                conn.commit()
        except psycopg.errors.UniqueViolation as exc:
            raise JobConflictError(f"Job '{job_key}' is already queued or running.") from exc
        assert row is not None
        return dict(row)

    def reopen_job(
        self,
        job_id: int,
        *,
        min_reviews: int | None = None,
        limit_count: int | None = None,
        concurrency: int | None = None,
        max_input_tokens: int | None = None,
        model_override: str | None = None,
        force: bool | None = None,
    ) -> dict[str, Any]:
        """Resume an existing paused/stopped/failed job row in place without duplicating it."""
        job = self.get_job(job_id)
        if not job:
            raise ValueError(f"Job #{job_id} not found.")
        if job["status"] in ("running", "queued"):
            raise JobConflictError(f"Job '{job['job_key']}' (#{job_id}) is already {job['status']}.")

        meta = dict(job.get("metadata")) if isinstance(job.get("metadata"), dict) else {}
        # Snapshot cumulative totals only when not doing a full --force re-run
        new_force = bool(job.get("force")) if force is None else bool(force)
        if new_force and not bool(job.get("force")):
            meta.pop("history_offset", None)
        else:
            meta["history_offset"] = build_history_offset(job)
        meta.pop("run_started_at", None)
        meta.pop("run_providers", None)

        sql = """
            UPDATE ops.aidata_jobs
            SET status = 'queued',
                min_reviews = %s,
                limit_count = %s,
                concurrency = %s,
                max_input_tokens = %s,
                model_override = %s,
                force = %s,
                worker_pid = NULL,
                paused_at = NULL,
                finished_at = NULL,
                queued_at = now(),
                metadata = %s::jsonb,
                updated_at = now()
            WHERE id = %s
            RETURNING *
        """
        try:
            with self._pool.connection() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        sql,
                        (
                            int(job["min_reviews"]) if min_reviews is None else max(1, int(min_reviews)),
                            job.get("limit_count") if limit_count is None else limit_count,
                            int(job["concurrency"]) if concurrency is None else max(1, int(concurrency)),
                            job.get("max_input_tokens") if max_input_tokens is None else max_input_tokens,
                            job.get("model_override") if model_override is None else model_override,
                            new_force,
                            json.dumps(meta),
                            job_id,
                        ),
                    )
                    row = cur.fetchone()
                conn.commit()
        except psycopg.errors.UniqueViolation as exc:
            raise JobConflictError(f"Job '{job['job_key']}' is already queued or running.") from exc
        assert row is not None
        return dict(row)

    def consolidate_job_key(self, job_key: str) -> dict[str, Any] | None:
        """Merge duplicate non-running job rows for `job_key` into the latest row with zero data loss."""
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT * FROM ops.aidata_jobs WHERE job_key = %s ORDER BY id ASC",
                    (job_key,),
                )
                rows = [dict(r) for r in cur.fetchall()]
                if not rows:
                    return None
                if len(rows) == 1:
                    return rows[0]
                if any(r["status"] == "running" for r in rows):
                    raise JobConflictError(
                        f"Cannot consolidate '{job_key}' while a worker is actively running. Pause it first."
                    )

                survivor = rows[-1]
                survivor_id = int(survivor["id"])
                old_ids = [int(r["id"]) for r in rows[:-1]]

                total_done = 0
                total_saved = 0
                total_skipped = 0
                total_failed = 0
                total_pt = 0
                total_ct = 0
                total_fb = 0
                total_elapsed = 0.0
                merged_providers: list[dict[str, Any]] = []
                earliest_started: datetime | None = None
                max_progress_total = 0

                for r in rows:
                    meta = r.get("metadata") if isinstance(r.get("metadata"), dict) else {}
                    off = meta.get("history_offset") if isinstance(meta.get("history_offset"), dict) else None
                    # Avoid double-counting if a row already includes history_offset in its top-level columns
                    total_done += int(r.get("progress_done") or 0)
                    total_saved += int(r.get("saved_count") or 0)
                    total_skipped += int(r.get("skipped_count") or 0)
                    total_failed += int(r.get("failed_count") or 0)
                    total_pt += int(r.get("prompt_tokens") or 0)
                    total_ct += int(r.get("completion_tokens") or 0)
                    total_fb += int(r.get("fallback_count") or 0)
                    if off and off.get("elapsed_seconds"):
                        total_elapsed += float(off["elapsed_seconds"])
                    else:
                        total_elapsed += _job_elapsed_seconds(r)
                    p_list = meta.get("providers") if isinstance(meta.get("providers"), list) else []
                    merged_providers = merge_provider_stats(merged_providers, p_list)
                    st = r.get("started_at")
                    if isinstance(st, datetime) and (earliest_started is None or st < earliest_started):
                        earliest_started = st
                    ptot = int(r.get("progress_total") or 0)
                    if ptot > max_progress_total:
                        max_progress_total = ptot

                # Progress total should be at least cumulative done + latest remaining estimate
                last_rem = max(0, int(survivor.get("progress_total") or 0) - int(survivor.get("progress_done") or 0))
                progress_total = max(max_progress_total, total_done + last_rem)

                new_meta = dict(survivor.get("metadata")) if isinstance(survivor.get("metadata"), dict) else {}
                new_meta["providers"] = merged_providers
                new_meta["history_offset"] = {
                    "done": total_done,
                    "saved": total_saved,
                    "skipped": total_skipped,
                    "failed": total_failed,
                    "prompt_tokens": total_pt,
                    "completion_tokens": total_ct,
                    "fallback_count": total_fb,
                    "elapsed_seconds": round(total_elapsed, 2),
                    "providers": merged_providers,
                }
                new_meta["consolidated_from_ids"] = old_ids
                new_meta.pop("run_started_at", None)
                new_meta.pop("run_providers", None)

                cur.execute(
                    "UPDATE ops.aidata_failures SET last_job_id = %s WHERE last_job_id = ANY(%s)",
                    (survivor_id, old_ids),
                )
                cur.execute(
                    "DELETE FROM ops.aidata_jobs WHERE id = ANY(%s)",
                    (old_ids,),
                )
                cur.execute(
                    """
                    UPDATE ops.aidata_jobs
                    SET progress_done = %s,
                        progress_total = %s,
                        saved_count = %s,
                        skipped_count = %s,
                        failed_count = %s,
                        prompt_tokens = %s,
                        completion_tokens = %s,
                        fallback_count = %s,
                        started_at = COALESCE(%s, started_at),
                        metadata = %s::jsonb,
                        updated_at = now()
                    WHERE id = %s
                    RETURNING *
                    """,
                    (
                        total_done,
                        progress_total,
                        total_saved,
                        total_skipped,
                        total_failed,
                        total_pt,
                        total_ct,
                        total_fb,
                        earliest_started,
                        json.dumps(new_meta),
                        survivor_id,
                    ),
                )
                row = cur.fetchone()
            conn.commit()
        assert row is not None
        return dict(row)

    def get_job(self, job_id: int) -> dict[str, Any] | None:
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT * FROM ops.aidata_jobs WHERE id = %s", (job_id,))
                row = cur.fetchone()
        return dict(row) if row else None

    def get_active_job(self, job_ref: str | None = None) -> dict[str, Any] | None:
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                if job_ref is None:
                    cur.execute(
                        "SELECT * FROM ops.aidata_jobs "
                        "WHERE status IN ('running', 'queued') "
                        "ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, id ASC LIMIT 1"
                    )
                elif job_ref.isdigit():
                    cur.execute("SELECT * FROM ops.aidata_jobs WHERE id = %s", (int(job_ref),))
                else:
                    cur.execute(
                        "SELECT * FROM ops.aidata_jobs WHERE job_key = %s ORDER BY id DESC LIMIT 1",
                        (job_ref,),
                    )
                row = cur.fetchone()
        return dict(row) if row else None

    def resolve_job(self, job_ref: str | None = None) -> dict[str, Any] | None:
        """Resolve a job by numeric ID, job_key, or return the most recent active/latest job."""
        if job_ref is not None:
            return self.get_active_job(job_ref)
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT * FROM ops.aidata_jobs "
                    "ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, id DESC "
                    "LIMIT 1"
                )
                row = cur.fetchone()
        return dict(row) if row else None

    def list_jobs(self, *, limit: int = 12) -> list[dict[str, Any]]:
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT * FROM ops.aidata_jobs "
                    "ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, id DESC "
                    "LIMIT %s",
                    (limit,),
                )
                return [dict(r) for r in cur.fetchall()]

    def list_queued_jobs(self) -> list[dict[str, Any]]:
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT * FROM ops.aidata_jobs WHERE status = 'queued' ORDER BY queued_at ASC, id ASC"
                )
                return [dict(r) for r in cur.fetchall()]

    def list_running_jobs(self) -> list[dict[str, Any]]:
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT * FROM ops.aidata_jobs WHERE status = 'running' ORDER BY id ASC"
                )
                return [dict(r) for r in cur.fetchall()]

    def mark_job_running(self, job_id: int, *, worker_pid: int, log_path: str) -> None:
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE ops.aidata_jobs
                    SET status = 'running',
                        worker_pid = %s,
                        log_path = %s,
                        started_at = COALESCE(started_at, now()),
                        updated_at = now()
                    WHERE id = %s
                    """,
                    (worker_pid, log_path, job_id),
                )
            conn.commit()

    def update_job_progress(
        self,
        job_id: int,
        *,
        progress_done: int,
        progress_total: int,
        saved_count: int,
        skipped_count: int,
        failed_count: int,
        prompt_tokens: int,
        completion_tokens: int,
        fallback_count: int,
        current_item: str | None = None,
        last_error: str | None = None,
    ) -> None:
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE ops.aidata_jobs
                    SET progress_done = %s,
                        progress_total = %s,
                        saved_count = %s,
                        skipped_count = %s,
                        failed_count = %s,
                        prompt_tokens = %s,
                        completion_tokens = %s,
                        fallback_count = %s,
                        current_item = %s,
                        last_error = COALESCE(%s, last_error),
                        updated_at = now()
                    WHERE id = %s
                    """,
                    (
                        progress_done,
                        progress_total,
                        saved_count,
                        skipped_count,
                        failed_count,
                        prompt_tokens,
                        completion_tokens,
                        fallback_count,
                        current_item,
                        last_error,
                        job_id,
                    ),
                )
            conn.commit()

    def finalize_job(self, job_id: int, *, status: str, last_error: str | None = None) -> None:
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE ops.aidata_jobs
                    SET status = %s,
                        worker_pid = NULL,
                        paused_at = CASE WHEN %s = 'paused' THEN now() ELSE paused_at END,
                        finished_at = CASE WHEN %s IN ('completed', 'failed', 'stopped') THEN now() ELSE finished_at END,
                        last_error = COALESCE(%s, last_error),
                        updated_at = now()
                    WHERE id = %s
                    """,
                    (status, status, status, last_error, job_id),
                )
            conn.commit()

    # ------------------------------------------------------------------
    # Failure tracking (for `aidata n --failed`)
    # ------------------------------------------------------------------

    def record_failure(
        self,
        *,
        instructor_id: int,
        job_id: int,
        prompt_version: str,
        error: str,
    ) -> None:
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO ops.aidata_failures (instructor_id, last_job_id, attempts, prompt_version, last_error, failed_at)
                    VALUES (%s, %s, 1, %s, %s, now())
                    ON CONFLICT (instructor_id) DO UPDATE SET
                        last_job_id = EXCLUDED.last_job_id,
                        attempts = ops.aidata_failures.attempts + 1,
                        prompt_version = EXCLUDED.prompt_version,
                        last_error = EXCLUDED.last_error,
                        failed_at = now()
                    """,
                    (instructor_id, job_id, prompt_version, error[:1000]),
                )
            conn.commit()

    def clear_failure(self, instructor_id: int) -> None:
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute("DELETE FROM ops.aidata_failures WHERE instructor_id = %s", (instructor_id,))
            conn.commit()

    def list_failed_instructor_ids(self, *, limit: int | None = None) -> list[int]:
        sql = "SELECT instructor_id FROM ops.aidata_failures ORDER BY failed_at DESC, instructor_id ASC"
        params: list[Any] = []
        if limit is not None:
            sql += " LIMIT %s"
            params.append(limit)
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(sql, params)
                return [int(r["instructor_id"]) for r in cur.fetchall()]

    # ------------------------------------------------------------------
    # Dataset overview for `aidata t`
    # ------------------------------------------------------------------

    def get_provider_total_tokens(self) -> dict[str, int]:
        """Sum cumulative `(prompt_tokens + completion_tokens)` per provider across all jobs."""
        totals: dict[str, int] = {}
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT metadata FROM ops.aidata_jobs")
                for row in cur.fetchall():
                    meta = row.get("metadata") if isinstance(row.get("metadata"), dict) else {}
                    plist = meta.get("providers") if isinstance(meta.get("providers"), list) else []
                    for item in plist:
                        if not isinstance(item, dict) or not item.get("provider"):
                            continue
                        prov = str(item["provider"])
                        tok = int(item.get("prompt_tokens") or 0) + int(item.get("completion_tokens") or 0)
                        if tok > 0:
                            totals[prov] = totals.get(prov, 0) + tok
        return totals

    def get_dataset_overview(self, *, prompt_version: str = PROMPT_VERSION) -> dict[str, Any]:
        """Return live eligibility, completion, stale, failed, and review noise stats."""
        sql_profs = f"""
            WITH per_prof AS (
                SELECT mp.instructor_id,
                       count(r.id) AS total_reviews,
                       count(r.id) FILTER (WHERE {SQL_USEFUL_REVIEW_FILTER}) AS useful_reviews,
                       ai.id AS ai_id,
                       ai.prompt_version AS ai_prompt_version
                FROM augmented.mp_merged_profiles mp
                LEFT JOIN augmented.mp_reviews r
                  ON r.mp_professor_id = ANY(mp.source_mp_ids)
                LEFT JOIN ai.professor_insights ai
                  ON ai.instructor_id = mp.instructor_id
                 AND ai.is_latest = true
                GROUP BY mp.instructor_id, ai.id, ai.prompt_version
            )
            SELECT
                count(*) AS merged_profiles,
                count(*) FILTER (WHERE useful_reviews = 0) AS no_useful_reviews,
                count(*) FILTER (WHERE useful_reviews >= 1) AS eligible_1_plus,
                count(*) FILTER (WHERE useful_reviews >= 5) AS eligible_5_plus,
                count(*) FILTER (WHERE useful_reviews > 180) AS over_180_reviews,
                count(*) FILTER (WHERE ai_id IS NOT NULL AND ai_prompt_version = %s) AS done_current,
                count(*) FILTER (WHERE ai_id IS NOT NULL AND ai_prompt_version <> %s) AS stale_prompt,
                count(*) FILTER (WHERE useful_reviews >= 1 AND ai_id IS NULL) AS pending_1_plus,
                count(*) FILTER (WHERE useful_reviews >= 5 AND ai_id IS NULL) AS pending_5_plus
            FROM per_prof
        """
        sql_reviews = f"""
            SELECT
                count(*) AS total_reviews,
                count(*) FILTER (WHERE length(trim(coalesce(r.text_review, ''))) = 0) AS blank_reviews,
                count(*) FILTER (WHERE {SQL_USEFUL_REVIEW_FILTER}) AS useful_reviews
            FROM augmented.mp_reviews r
        """
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(sql_profs, (prompt_version, prompt_version))
                prof_stats = dict(cur.fetchone() or {})
                cur.execute(sql_reviews)
                rev_stats = dict(cur.fetchone() or {})
                cur.execute("SELECT count(*) AS cnt FROM ops.aidata_failures")
                failed_cnt = int((cur.fetchone() or {}).get("cnt") or 0)
                cur.execute(
                    "SELECT model_name, count(*) AS cnt FROM ai.professor_insights "
                    "WHERE is_latest = true GROUP BY model_name ORDER BY cnt DESC"
                )
                by_model = [dict(r) for r in cur.fetchall()]

        total_rev = int(rev_stats.get("total_reviews") or 0)
        useful_rev = int(rev_stats.get("useful_reviews") or 0)
        blank_rev = int(rev_stats.get("blank_reviews") or 0)
        return {
            **prof_stats,
            "failed_pending": failed_cnt,
            "total_reviews": total_rev,
            "useful_reviews": useful_rev,
            "blank_reviews": blank_rev,
            "filtered_noise_reviews": max(0, total_rev - useful_rev - blank_rev),
            "prompt_version": prompt_version,
            "by_model": by_model,
        }
