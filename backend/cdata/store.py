"""PostgreSQL persistence layer for `cdata` daemon state and task queue."""

from __future__ import annotations

from typing import Any

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from chronos_scrapers.config import Settings

from .tasks import TaskSpec


class TaskStore:
    """Short-lived pooled/direct PostgreSQL helper for `ops.cdata_tasks`."""

    def __init__(self, dsn: str | None = None) -> None:
        self.dsn = dsn or Settings.load().database_url

    def _connect(self) -> psycopg.Connection[dict[str, Any]]:
        return psycopg.connect(self.dsn, row_factory=dict_row, autocommit=True)

    # =========================================================================
    # Daemon state
    # =========================================================================

    def set_daemon_state(
        self, status: str, *, pid: int | None = None, socket_path: str | None = None
    ) -> None:
        with self._connect() as conn:
            if status == "running":
                conn.execute(
                    """
                    UPDATE ops.cdata_daemon_state
                    SET status = 'running',
                        pid = %s,
                        socket_path = %s,
                        started_at = now(),
                        updated_at = now()
                    WHERE id = 1
                    """,
                    (pid, socket_path),
                )
            elif status == "draining":
                conn.execute(
                    """
                    UPDATE ops.cdata_daemon_state
                    SET status = 'draining', updated_at = now()
                    WHERE id = 1
                    """
                )
            else:
                conn.execute(
                    """
                    UPDATE ops.cdata_daemon_state
                    SET status = 'stopped',
                        pid = NULL,
                        socket_path = NULL,
                        updated_at = now()
                    WHERE id = 1
                    """
                )

    def get_daemon_state(self) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM ops.cdata_daemon_state WHERE id = 1").fetchone()
            return dict(row) if row else {"id": 1, "status": "stopped", "pid": None}

    # =========================================================================
    # Task queries & lifecycle
    # =========================================================================

    def get_active_tasks(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            return list(
                conn.execute(
                    """
                    SELECT t.*, dep.task_key AS depends_on_key, dep.status AS depends_on_status
                    FROM ops.cdata_tasks t
                    LEFT JOIN ops.cdata_tasks dep ON dep.id = t.depends_on_id
                    WHERE t.status IN ('queued', 'running')
                    ORDER BY t.id ASC
                    """
                ).fetchall()
            )

    def get_latest_task_for_key(self, task_key: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT t.*, dep.task_key AS depends_on_key, dep.status AS depends_on_status
                FROM ops.cdata_tasks t
                LEFT JOIN ops.cdata_tasks dep ON dep.id = t.depends_on_id
                WHERE t.task_key = %s
                ORDER BY t.id DESC
                LIMIT 1
                """,
                (task_key,),
            ).fetchone()
            return dict(row) if row else None

    def get_task(self, task_id: int) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT t.*, dep.task_key AS depends_on_key, dep.status AS depends_on_status
                FROM ops.cdata_tasks t
                LEFT JOIN ops.cdata_tasks dep ON dep.id = t.depends_on_id
                WHERE t.id = %s
                """,
                (task_id,),
            ).fetchone()
            return dict(row) if row else None

    def get_recent_tasks_by_key(self, limit: int = 20) -> list[dict[str, Any]]:
        with self._connect() as conn:
            return list(
                conn.execute(
                    """
                    SELECT *
                    FROM (
                        SELECT DISTINCT ON (t.task_key)
                               t.*, dep.task_key AS depends_on_key, dep.status AS depends_on_status
                        FROM ops.cdata_tasks t
                        LEFT JOIN ops.cdata_tasks dep ON dep.id = t.depends_on_id
                        ORDER BY t.task_key, t.id DESC
                    ) sub
                    ORDER BY
                        CASE status
                            WHEN 'running' THEN 1
                            WHEN 'queued' THEN 2
                            WHEN 'paused' THEN 3
                            WHEN 'failed' THEN 4
                            WHEN 'stopped' THEN 5
                            ELSE 6
                        END,
                        id DESC
                    LIMIT %s
                    """,
                    (limit,),
                ).fetchall()
            )

    def enqueue_task(
        self,
        spec: TaskSpec,
        *,
        depends_on_id: int | None = None,
        fresh: bool = False,
        limit_count: int | None = None,
        log_path: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO ops.cdata_tasks (
                    task_key, host_group, status, depends_on_id, fresh,
                    limit_count, log_path, metadata
                )
                VALUES (%s, %s, 'queued', %s, %s, %s, %s, %s)
                RETURNING *
                """,
                (
                    spec.key,
                    spec.host_group,
                    depends_on_id,
                    fresh,
                    limit_count,
                    log_path,
                    Jsonb(metadata or {}),
                ),
            ).fetchone()
            assert row is not None
            return dict(row)

    def mark_running(self, task_id: int, worker_pid: int, log_path: str) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE ops.cdata_tasks
                SET status = 'running',
                    worker_pid = %s,
                    log_path = %s,
                    started_at = now(),
                    paused_at = NULL,
                    finished_at = NULL,
                    current_item = 'starting...',
                    updated_at = now()
                WHERE id = %s
                """,
                (worker_pid, log_path, task_id),
            )

    def update_progress(
        self,
        task_id: int,
        *,
        done: int | None = None,
        total: int | None = None,
        upserted: int | None = None,
        errors: int | None = None,
        current_item: str | None = None,
        last_error: str | None = None,
        run_id: int | None = None,
    ) -> None:
        sets: list[str] = ["updated_at = now()"]
        params: list[Any] = []
        if done is not None:
            sets.append("progress_done = %s")
            params.append(int(done))
        if total is not None:
            sets.append("progress_total = %s")
            params.append(int(total))
        if upserted is not None:
            sets.append("items_upserted = %s")
            params.append(int(upserted))
        if errors is not None:
            sets.append("errors_count = %s")
            params.append(int(errors))
        if current_item is not None:
            sets.append("current_item = %s")
            params.append(str(current_item)[:180])
        if last_error is not None:
            sets.append("last_error = %s")
            params.append(str(last_error)[:500])
        if run_id is not None:
            sets.append("scrape_run_id = %s")
            params.append(int(run_id))

        params.append(task_id)
        with self._connect() as conn:
            conn.execute(
                f"UPDATE ops.cdata_tasks SET {', '.join(sets)} WHERE id = %s",
                params,
            )

    def mark_finished(
        self,
        task_id: int,
        status: str,
        *,
        last_error: str | None = None,
    ) -> None:
        with self._connect() as conn:
            if status == "paused":
                conn.execute(
                    """
                    UPDATE ops.cdata_tasks
                    SET status = 'paused',
                        worker_pid = NULL,
                        paused_at = now(),
                        current_item = COALESCE(current_item, 'paused'),
                        last_error = COALESCE(%s, last_error),
                        updated_at = now()
                    WHERE id = %s
                    """,
                    (last_error, task_id),
                )
            else:
                conn.execute(
                    """
                    UPDATE ops.cdata_tasks
                    SET status = %s,
                        worker_pid = NULL,
                        finished_at = now(),
                        last_error = COALESCE(%s, last_error),
                        updated_at = now()
                    WHERE id = %s
                    """,
                    (status, last_error, task_id),
                )

    def pause_all_queued(self) -> int:
        with self._connect() as conn:
            cur = conn.execute(
                """
                UPDATE ops.cdata_tasks
                SET status = 'paused',
                    paused_at = now(),
                    current_item = 'paused on daemon shutdown',
                    updated_at = now()
                WHERE status = 'queued'
                """
            )
            return cur.rowcount

    def reconcile_orphaned_running(self) -> int:
        """Mark stale `running` tasks left after a crash as `paused` so they can resume."""
        with self._connect() as conn:
            cur = conn.execute(
                """
                UPDATE ops.cdata_tasks
                SET status = 'paused',
                    worker_pid = NULL,
                    paused_at = now(),
                    last_error = 'recovered from unexpected daemon stop',
                    updated_at = now()
                WHERE status = 'running'
                """
            )
            return cur.rowcount

    def check_prerequisites(self, task_key: str) -> str | None:
        """Return an error message if required upstream tables are empty, else None."""
        checks: dict[str, tuple[str, str]] = {
            "mp-link-institutions": (
                "SELECT count(*) AS c FROM augmented.mp_universities",
                "augmented.mp_universities is empty — run 'cdata n mp-universities' first",
            ),
            "mp-professors": (
                "SELECT count(*) AS c FROM linking.institution_mp_universities",
                "linking.institution_mp_universities is empty — run 'cdata n mp-link-institutions' first",
            ),
            "mp-link-professors": (
                "SELECT count(*) AS c FROM augmented.mp_professors",
                "augmented.mp_professors is empty — run 'cdata n mp-professors' first",
            ),
            "mp-profiles": (
                "SELECT count(*) AS c FROM linking.instructor_mp_profiles",
                "linking.instructor_mp_profiles is empty — run 'cdata n mp-link-professors' first",
            ),
            "cedula": (
                "SELECT count(*) AS c FROM official.instructors",
                "official.instructors is empty — run 'cdata n schools' first",
            ),
        }
        check = checks.get(task_key)
        if not check:
            return None
        sql, msg = check
        with self._connect() as conn:
            row = conn.execute(sql).fetchone()
            count = int(row["c"]) if row else 0
            return msg if count == 0 else None

    # =========================================================================
    # Read-only DB summary for `cdata i`
    # =========================================================================

    def get_db_info(self) -> dict[str, Any]:
        """Return total counts by schema and per-school coverage stats (no Cartesian joins)."""
        with self._connect() as conn:
            totals_rows = conn.execute(
                """
                SELECT 'official.institutions' AS tbl, count(*) AS cnt FROM official.institutions
                UNION ALL SELECT 'official.subjects', count(*) FROM official.subjects
                UNION ALL SELECT 'official.course_offerings', count(*) FROM official.course_offerings WHERE is_active
                UNION ALL SELECT 'official.instructors', count(*) FROM official.instructors
                UNION ALL SELECT 'official.schedule_blocks', count(*) FROM official.schedule_blocks
                UNION ALL SELECT 'augmented.mp_universities', count(*) FROM augmented.mp_universities
                UNION ALL SELECT 'augmented.mp_professors', count(*) FROM augmented.mp_professors
                UNION ALL SELECT 'augmented.mp_reviews', count(*) FROM augmented.mp_reviews
                UNION ALL SELECT 'augmented.mp_merged_profiles', count(*) FROM augmented.mp_merged_profiles
                UNION ALL SELECT 'augmented.sep_cedulas', count(*) FROM augmented.sep_cedulas
                UNION ALL SELECT 'linking.institution_mp_universities', count(*) FROM linking.institution_mp_universities
                UNION ALL SELECT 'linking.instructor_mp_profiles', count(*) FROM linking.instructor_mp_profiles
                UNION ALL SELECT 'linking.instructor_cedulas', count(*) FROM linking.instructor_cedulas WHERE is_primary = true
                UNION ALL SELECT 'ai.professor_insights', count(*) FROM ai.professor_insights
                UNION ALL SELECT 'ai.rag_documents', count(*) FROM ai.rag_documents
                """
            ).fetchall()
            totals = {str(r["tbl"]): int(r["cnt"]) for r in totals_rows}

            school_rows = conn.execute(
                """
                SELECT
                    i.slug,
                    coalesce(s.cnt, 0)  AS subjects,
                    coalesce(co.cnt, 0) AS offerings,
                    coalesce(sb.cnt, 0) AS schedule_blocks,
                    coalesce(ins.cnt, 0) AS instructors,
                    coalesce(mu.cnt, 0) AS mp_univs,
                    coalesce(mp.cnt, 0) AS mp_linked,
                    coalesce(cd.cnt, 0) AS cedulas_linked
                FROM official.institutions i
                LEFT JOIN (SELECT institution_id, count(*) AS cnt FROM official.subjects GROUP BY 1) s
                    ON s.institution_id = i.id
                LEFT JOIN (SELECT institution_id, count(*) AS cnt FROM official.course_offerings WHERE is_active GROUP BY 1) co
                    ON co.institution_id = i.id
                LEFT JOIN (
                    SELECT o.institution_id, count(*) AS cnt
                    FROM official.schedule_blocks b
                    JOIN official.course_offerings o ON o.id = b.offering_id
                    WHERE o.is_active
                    GROUP BY 1
                ) sb ON sb.institution_id = i.id
                LEFT JOIN (SELECT institution_id, count(*) AS cnt FROM official.instructors GROUP BY 1) ins
                    ON ins.institution_id = i.id
                LEFT JOIN (SELECT institution_id, count(*) AS cnt FROM linking.institution_mp_universities GROUP BY 1) mu
                    ON mu.institution_id = i.id
                LEFT JOIN (
                    SELECT x.institution_id, count(DISTINCT l.instructor_id) AS cnt
                    FROM linking.instructor_mp_profiles l
                    JOIN official.instructors x ON x.id = l.instructor_id
                    GROUP BY 1
                ) mp ON mp.institution_id = i.id
                LEFT JOIN (
                    SELECT x.institution_id, count(DISTINCT lc.instructor_id) AS cnt
                    FROM linking.instructor_cedulas lc
                    JOIN official.instructors x ON x.id = lc.instructor_id
                    WHERE lc.is_primary = true
                    GROUP BY 1
                ) cd ON cd.institution_id = i.id
                ORDER BY i.slug
                """
            ).fetchall()

            return {"totals": totals, "schools": [dict(r) for r in school_rows]}
