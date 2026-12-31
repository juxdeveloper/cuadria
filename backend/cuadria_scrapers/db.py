"""PostgreSQL repository layer for Cuadria scrapers (psycopg v3 + connection pool)."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone
import json
import logging
from typing import Any, Iterable

from psycopg.errors import DeadlockDetected, SerializationFailure
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool
import time

from .models import (
    CedulaInput,
    MPProfessorInput,
    MPReviewInput,
    MPUniversityInput,
    OfferingInput,
)
from .normalize import (
    clean_text,
    extract_title_and_name,
    is_unassigned_professor,
    normalize_key,
)

LOGGER = logging.getLogger(__name__)


class Database:
    """Thread-safe, pooled PostgreSQL repository with atomic idempotent upserts."""

    def __init__(self, dsn: str, min_size: int = 1, max_size: int = 4) -> None:
        self.dsn = dsn
        self.pool = ConnectionPool(conninfo=dsn, min_size=min_size, max_size=max_size, open=True)

    def close(self) -> None:
        self.pool.close()

    def __enter__(self) -> Database:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()

    # =========================================================================
    # ops: Scrape Runs & Resumable Checkpoints
    # =========================================================================

    def start_run(
        self,
        source_type: str,
        source_slug: str,
        mode: str = "full",
        metadata: dict[str, Any] | None = None,
    ) -> int:
        with self.pool.connection() as conn:
            row = conn.execute(
                """
                INSERT INTO ops.scrape_runs (source_type, source_slug, mode, metadata)
                VALUES (%s, %s, %s, %s)
                RETURNING id
                """,
                (source_type, source_slug, mode, Jsonb(metadata or {})),
            ).fetchone()
            conn.commit()
            assert row is not None
            return int(row[0])

    def finish_run(
        self,
        run_id: int,
        status: str,
        *,
        items_processed: int = 0,
        items_upserted: int = 0,
        errors_count: int = 0,
        error_summary: str | None = None,
    ) -> None:
        with self.pool.connection() as conn:
            conn.execute(
                """
                UPDATE ops.scrape_runs
                SET status = %s,
                    finished_at = now(),
                    items_processed = %s,
                    items_upserted = %s,
                    errors_count = %s,
                    error_summary = %s
                WHERE id = %s
                """,
                (status, items_processed, items_upserted, errors_count, error_summary, run_id),
            )
            conn.commit()

    def get_completed_checkpoints(
        self, source_slug: str, scope_key: str, step_name: str
    ) -> set[str]:
        with self.pool.connection() as conn:
            rows = conn.execute(
                """
                SELECT item_key
                FROM ops.scrape_checkpoints
                WHERE source_slug = %s
                  AND scope_key = %s
                  AND step_name = %s
                  AND status = 'completed'
                """,
                (source_slug, scope_key, step_name),
            ).fetchall()
            return {r[0] for r in rows}

    def get_done_or_skipped_checkpoints(
        self, source_slug: str, scope_key: str, step_name: str
    ) -> set[str]:
        """Return item keys already completed OR skipped so incremental runs never re-query them."""
        with self.pool.connection() as conn:
            rows = conn.execute(
                """
                SELECT item_key
                FROM ops.scrape_checkpoints
                WHERE source_slug = %s
                  AND scope_key = %s
                  AND step_name = %s
                  AND status IN ('completed', 'skipped')
                """,
                (source_slug, scope_key, step_name),
            ).fetchall()
            return {r[0] for r in rows}

    def save_checkpoint(
        self,
        source_slug: str,
        scope_key: str,
        step_name: str,
        item_key: str,
        status: str,
        run_id: int | None = None,
        last_error: str | None = None,
    ) -> None:
        with self.pool.connection() as conn:
            conn.execute(
                """
                INSERT INTO ops.scrape_checkpoints (
                    source_slug, scope_key, step_name, item_key, status, run_id, attempts, last_error
                )
                VALUES (%s, %s, %s, %s, %s, %s, 1, %s)
                ON CONFLICT (source_slug, scope_key, step_name, item_key) DO UPDATE SET
                    status = EXCLUDED.status,
                    run_id = EXCLUDED.run_id,
                    attempts = ops.scrape_checkpoints.attempts + 1,
                    last_error = EXCLUDED.last_error,
                    updated_at = now()
                """,
                (source_slug, scope_key, step_name, item_key, status, run_id, last_error),
            )
            conn.commit()

    def clear_checkpoints(self, source_slug: str, scope_key: str, step_name: str) -> None:
        with self.pool.connection() as conn:
            conn.execute(
                """
                DELETE FROM ops.scrape_checkpoints
                WHERE source_slug = %s AND scope_key = %s AND step_name = %s
                """,
                (source_slug, scope_key, step_name),
            )
            conn.commit()

    # =========================================================================
    # official: Institutions, Terms & Atomic Offering Persistence
    # =========================================================================

    def get_institution_id(self, slug: str) -> int:
        with self.pool.connection() as conn:
            row = conn.execute(
                "SELECT id FROM official.institutions WHERE slug = %s", (slug,)
            ).fetchone()
            if not row:
                raise RuntimeError(
                    f"Institution '{slug}' not found in official.institutions. Run db/migrate.py first."
                )
            return int(row[0])

    def upsert_term(
        self,
        institution_id: int,
        term_code: str,
        raw_term_code: str | None = None,
        is_current: bool = True,
    ) -> int:
        with self.pool.connection() as conn:
            if is_current:
                conn.execute(
                    """
                    UPDATE official.academic_terms
                    SET is_current = false
                    WHERE institution_id = %s AND term_code <> %s AND is_current = true
                    """,
                    (institution_id, term_code),
                )
            row = conn.execute(
                """
                INSERT INTO official.academic_terms (institution_id, term_code, raw_term_code, is_current)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (institution_id, term_code) DO UPDATE SET
                    raw_term_code = COALESCE(EXCLUDED.raw_term_code, official.academic_terms.raw_term_code),
                    is_current = EXCLUDED.is_current,
                    last_seen_at = now()
                RETURNING id
                """,
                (institution_id, term_code, raw_term_code, is_current),
            ).fetchone()
            conn.commit()
            assert row is not None
            return int(row[0])

    def persist_offerings_batch(
        self,
        institution_id: int,
        term_id: int,
        run_id: int,
        offerings: Iterable[OfferingInput],
        *,
        checkpoint: tuple[str, str, str, str] | None = None,
    ) -> int:
        """Atomically persist a batch of normalized course offerings + optional checkpoint.

        All upserts for the batch occur in a single PostgreSQL transaction so a crash or
        interrupt never leaves partial offerings or duplicate rows. Retries automatically
        on transient PostgreSQL deadlocks when multiple schools scrape concurrently.
        """
        offerings_list = list(offerings)
        max_attempts = 3
        for attempt in range(1, max_attempts + 1):
            try:
                return self._persist_offerings_batch_once(
                    institution_id, term_id, run_id, offerings_list, checkpoint=checkpoint
                )
            except (DeadlockDetected, SerializationFailure):
                if attempt == max_attempts:
                    raise
                LOGGER.warning(
                    "Transient DB deadlock persisting batch (attempt %d/%d); retrying...",
                    attempt,
                    max_attempts,
                )
                time.sleep(0.15 * attempt)
        return 0

    def _persist_offerings_batch_once(
        self,
        institution_id: int,
        term_id: int,
        run_id: int,
        offerings: list[OfferingInput],
        *,
        checkpoint: tuple[str, str, str, str] | None = None,
    ) -> int:
        upserted = 0
        with self.pool.connection() as conn:
            with conn.transaction():
                for off in offerings:
                    subj_code = clean_text(off.subject_code)
                    subj_name = clean_text(off.subject_name) or subj_code
                    group_code = clean_text(off.group_code)
                    if not subj_code or not group_code:
                        continue

                    # 1. Subject
                    is_lab = off.offering_type.upper() in ("L", "L+")
                    subj_row = conn.execute(
                        """
                        INSERT INTO official.subjects (institution_id, subject_code, name, is_lab)
                        VALUES (%s, %s, %s, %s)
                        ON CONFLICT (institution_id, subject_code) DO UPDATE SET
                            name = CASE
                                WHEN length(EXCLUDED.name) >= length(official.subjects.name)
                                THEN EXCLUDED.name ELSE official.subjects.name END,
                            is_lab = official.subjects.is_lab OR EXCLUDED.is_lab,
                            updated_at = now()
                        RETURNING id
                        """,
                        (institution_id, subj_code, subj_name, is_lab),
                    ).fetchone()
                    assert subj_row is not None
                    subject_id = int(subj_row[0])

                    # 2. Optional Career & Study Plan
                    career_id: int | None = None
                    if off.career_code:
                        c_row = conn.execute(
                            """
                            INSERT INTO official.careers (institution_id, career_code, name)
                            VALUES (%s, %s, %s)
                            ON CONFLICT (institution_id, career_code) DO UPDATE SET
                                name = COALESCE(NULLIF(EXCLUDED.name, ''), official.careers.name)
                            RETURNING id
                            """,
                            (institution_id, clean_text(off.career_code), clean_text(off.career_name) or clean_text(off.career_code)),
                        ).fetchone()
                        assert c_row is not None
                        career_id = int(c_row[0])

                    plan_id: int | None = None
                    if off.plan_code:
                        p_row = conn.execute(
                            """
                            INSERT INTO official.study_plans (institution_id, career_id, plan_code, name, modality)
                            VALUES (%s, %s, %s, %s, %s)
                            ON CONFLICT (institution_id, plan_code) DO UPDATE SET
                                career_id = COALESCE(EXCLUDED.career_id, official.study_plans.career_id),
                                name = COALESCE(NULLIF(EXCLUDED.name, ''), official.study_plans.name),
                                modality = COALESCE(EXCLUDED.modality, official.study_plans.modality)
                            RETURNING id
                            """,
                            (institution_id, career_id, clean_text(off.plan_code), clean_text(off.plan_name) or None, off.modality),
                        ).fetchone()
                        assert p_row is not None
                        plan_id = int(p_row[0])

                    # 3. Course Offering (read previous seats_left for delta snapshot)
                    avail = off.availability
                    prev_seats_row = conn.execute(
                        """
                        SELECT id, seats_left
                        FROM official.course_offerings
                        WHERE term_id = %s AND subject_id = %s AND group_code = %s
                          AND section_code = %s AND offering_type = %s
                        """,
                        (term_id, subject_id, group_code, off.section_code or "", off.offering_type or "T"),
                    ).fetchone()
                    prev_seats_left = prev_seats_row[1] if prev_seats_row else None

                    off_row = conn.execute(
                        """
                        INSERT INTO official.course_offerings (
                            institution_id, term_id, subject_id, group_code, section_code,
                            offering_type, modality, shift, semester_number, is_first_semester_only,
                            syllabus_url, total_seats, enrolled_seats, seats_left, quota_is_live,
                            quota_updated_at, external_group_id, is_active, last_seen_run_id, extra
                        )
                        VALUES (
                            %s, %s, %s, %s, %s,
                            %s, %s, %s, %s, %s,
                            %s, %s, %s, %s, %s,
                            %s, %s, true, %s, %s
                        )
                        ON CONFLICT (term_id, subject_id, group_code, section_code, offering_type)
                        DO UPDATE SET
                            modality = COALESCE(EXCLUDED.modality, official.course_offerings.modality),
                            shift = COALESCE(EXCLUDED.shift, official.course_offerings.shift),
                            semester_number = COALESCE(EXCLUDED.semester_number, official.course_offerings.semester_number),
                            is_first_semester_only = EXCLUDED.is_first_semester_only,
                            syllabus_url = COALESCE(EXCLUDED.syllabus_url, official.course_offerings.syllabus_url),
                            total_seats = COALESCE(EXCLUDED.total_seats, official.course_offerings.total_seats),
                            enrolled_seats = COALESCE(EXCLUDED.enrolled_seats, official.course_offerings.enrolled_seats),
                            seats_left = COALESCE(EXCLUDED.seats_left, official.course_offerings.seats_left),
                            quota_is_live = EXCLUDED.quota_is_live,
                            quota_updated_at = COALESCE(EXCLUDED.quota_updated_at, official.course_offerings.quota_updated_at),
                            external_group_id = COALESCE(EXCLUDED.external_group_id, official.course_offerings.external_group_id),
                            is_active = true,
                            last_seen_run_id = EXCLUDED.last_seen_run_id,
                            extra = official.course_offerings.extra || EXCLUDED.extra,
                            updated_at = now()
                        RETURNING id
                        """,
                        (
                            institution_id,
                            term_id,
                            subject_id,
                            group_code,
                            off.section_code or "",
                            off.offering_type or "T",
                            off.modality,
                            off.shift,
                            off.semester_number,
                            off.is_first_semester_only,
                            off.syllabus_url,
                            avail.total_seats if avail else None,
                            avail.enrolled_seats if avail else None,
                            avail.seats_left if avail else None,
                            avail.is_live if avail else False,
                            datetime.now(timezone.utc) if avail and (avail.total_seats is not None or avail.seats_left is not None) else None,
                            off.external_group_id,
                            run_id,
                            Jsonb(off.extra or {}),
                        ),
                    ).fetchone()
                    assert off_row is not None
                    offering_id = int(off_row[0])

                    # Quota snapshot only when live quota is present and changed (or first observation)
                    if avail and avail.is_live and avail.seats_left is not None:
                        if prev_seats_row is None or prev_seats_left != avail.seats_left:
                            conn.execute(
                                """
                                INSERT INTO official.quota_snapshots (
                                    offering_id, total_seats, enrolled_seats, seats_left
                                ) VALUES (%s, %s, %s, %s)
                                """,
                                (offering_id, avail.total_seats, avail.enrolled_seats, avail.seats_left),
                            )

                    # 4. Offering <-> Plan / Career
                    if plan_id is not None or career_id is not None:
                        conn.execute(
                            """
                            INSERT INTO official.offering_plans (offering_id, plan_id, career_id)
                            VALUES (%s, %s, %s)
                            ON CONFLICT DO NOTHING
                            """,
                            (offering_id, plan_id, career_id),
                        )

                    # 5. Instructors & Helpers
                    instructor_id_by_raw: dict[str, int] = {}
                    conn.execute(
                        "DELETE FROM official.offering_instructors WHERE offering_id = %s",
                        (offering_id,),
                    )
                    for idx, inst in enumerate(off.instructors):
                        if is_unassigned_professor(inst.raw_name):
                            continue
                        title_prefix, clean_name = extract_title_and_name(inst.raw_name)
                        if not clean_name or is_unassigned_professor(clean_name):
                            continue

                        inst_row = conn.execute(
                            """
                            INSERT INTO official.instructors (
                                institution_id, external_id, full_name, raw_name,
                                title_prefix, name_format, email
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s)
                            ON CONFLICT (institution_id, normalized_name) DO UPDATE SET
                                external_id = COALESCE(EXCLUDED.external_id, official.instructors.external_id),
                                title_prefix = COALESCE(EXCLUDED.title_prefix, official.instructors.title_prefix),
                                email = COALESCE(EXCLUDED.email, official.instructors.email),
                                updated_at = now()
                            RETURNING id
                            """,
                            (
                                institution_id,
                                inst.external_id,
                                clean_name,
                                clean_text(inst.raw_name),
                                title_prefix,
                                inst.name_format,
                                inst.email,
                            ),
                        ).fetchone()
                        assert inst_row is not None
                        instructor_id = int(inst_row[0])
                        instructor_id_by_raw[inst.raw_name] = instructor_id
                        instructor_id_by_raw[clean_name] = instructor_id

                        conn.execute(
                            """
                            INSERT INTO official.offering_instructors (
                                offering_id, instructor_id, role, raw_role_label, display_order
                            )
                            VALUES (%s, %s, %s, %s, %s)
                            ON CONFLICT (offering_id, instructor_id, role) DO UPDATE SET
                                raw_role_label = COALESCE(EXCLUDED.raw_role_label, official.offering_instructors.raw_role_label),
                                display_order = LEAST(official.offering_instructors.display_order, EXCLUDED.display_order)
                            """,
                            (offering_id, instructor_id, inst.role, inst.raw_role_label, idx),
                        )

                    # 6. Schedule Blocks (merge into day_mask + integer minutes, replace atomically)
                    conn.execute(
                        "DELETE FROM official.schedule_blocks WHERE offering_id = %s",
                        (offering_id,),
                    )
                    merged_blocks: dict[tuple, list] = {}
                    for blk in off.schedule_blocks:
                        blk_inst_id = (
                            instructor_id_by_raw.get(blk.instructor_raw_name)
                            if blk.instructor_raw_name
                            else None
                        )
                        start_min = (
                            blk.start_time.hour * 60 + blk.start_time.minute
                            if blk.start_time is not None
                            else None
                        )
                        end_min = (
                            blk.end_time.hour * 60 + blk.end_time.minute
                            if blk.end_time is not None
                            else None
                        )
                        day_bit = (1 << (blk.day_of_week - 1)) if blk.day_of_week is not None else 0
                        classroom = clean_text(blk.classroom) or None
                        key = (blk_inst_id, start_min, end_min, classroom, blk.block_type)
                        if key not in merged_blocks:
                            merged_blocks[key] = [day_bit, set()]
                        else:
                            merged_blocks[key][0] |= day_bit
                        if blk.raw_schedule:
                            merged_blocks[key][1].add(blk.raw_schedule)

                    for (blk_inst_id, start_min, end_min, classroom, block_type), (
                        day_mask,
                        raw_set,
                    ) in merged_blocks.items():
                        raw_schedule = " | ".join(sorted(raw_set)) if raw_set else None
                        conn.execute(
                            """
                            INSERT INTO official.schedule_blocks (
                                offering_id, instructor_id, day_mask, start_minute,
                                end_minute, classroom, block_type, raw_schedule
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                            ON CONFLICT DO NOTHING
                            """,
                            (
                                offering_id,
                                blk_inst_id,
                                day_mask,
                                start_min,
                                end_min,
                                classroom,
                                block_type,
                                raw_schedule,
                            ),
                        )

                    upserted += 1

                if checkpoint is not None:
                    src_slug, scope_key, step_name, item_key = checkpoint
                    conn.execute(
                        """
                        INSERT INTO ops.scrape_checkpoints (
                            source_slug, scope_key, step_name, item_key, status, run_id, attempts
                        )
                        VALUES (%s, %s, %s, %s, 'completed', %s, 1)
                        ON CONFLICT (source_slug, scope_key, step_name, item_key) DO UPDATE SET
                            status = 'completed',
                            run_id = EXCLUDED.run_id,
                            attempts = ops.scrape_checkpoints.attempts + 1,
                            last_error = NULL,
                            updated_at = now()
                        """,
                        (src_slug, scope_key, step_name, item_key, run_id),
                    )
        return upserted

    def deactivate_stale_offerings(
        self, institution_id: int, term_id: int, run_id: int
    ) -> int:
        """Mark offerings not seen in a completed full run as inactive."""
        with self.pool.connection() as conn:
            cur = conn.execute(
                """
                UPDATE official.course_offerings
                SET is_active = false, updated_at = now()
                WHERE institution_id = %s
                  AND term_id = %s
                  AND is_active = true
                  AND (last_seen_run_id IS NULL OR last_seen_run_id <> %s)
                """,
                (institution_id, term_id, run_id),
            )
            conn.commit()
            return cur.rowcount

    def link_fingenieria_labs(self, institution_id: int) -> int:
        """Link FIngenieria L+ lab subjects (code = theory_code + 5000) to theory subjects."""
        with self.pool.connection() as conn:
            cur = conn.execute(
                r"""
                UPDATE official.subjects lab
                SET linked_theory_subject_id = theory.id,
                    is_lab = true,
                    updated_at = now()
                FROM official.subjects theory
                WHERE lab.institution_id = %s
                  AND theory.institution_id = lab.institution_id
                  AND lab.subject_code ~ '^\d+$'
                  AND theory.subject_code ~ '^\d+$'
                  AND lab.subject_code::int = theory.subject_code::int + 5000
                  AND lab.linked_theory_subject_id IS DISTINCT FROM theory.id
                """,
                (institution_id,),
            )
            conn.commit()
            return cur.rowcount

    # =========================================================================
    # augmented & linking: MisProfesores.com (Pipeline Steps 2 - 6)
    # =========================================================================

    def upsert_mp_universities(self, universities: Iterable[MPUniversityInput]) -> int:
        rows = [
            (
                u.mp_university_id,
                u.slug,
                u.name,
                u.city,
                u.state,
                u.num_professors,
                u.url,
            )
            for u in universities
        ]
        if not rows:
            return 0
        with self.pool.connection() as conn:
            with conn.cursor() as cur:
                cur.executemany(
                    """
                    INSERT INTO augmented.mp_universities (
                        mp_university_id, slug, name, city, state, num_professors, url
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (mp_university_id) DO UPDATE SET
                        slug = EXCLUDED.slug,
                        name = EXCLUDED.name,
                        city = EXCLUDED.city,
                        state = EXCLUDED.state,
                        num_professors = EXCLUDED.num_professors,
                        url = EXCLUDED.url,
                        updated_at = now()
                    """,
                    rows,
                )
            conn.commit()
        return len(rows)

    def fuzzy_link_institutions_to_mp(self, min_score: float = 0.42) -> int:
        """Step 3: Match official UNAM institutions to augmented.mp_universities.

        Uses the 3-layer keyword rules stored in `official.institutions.scraping_config`:
          1. `mp_match_rules.include_regex` (+ generic UNAM umbrella when `include_unam_umbrella=true`)
          2. Location allowlist for CDMX/DF/CU/EdoMex + `location_exclude_regex`
          3. `exclude_regex` denylist (other universities & other UNAM faculties)
        Falls back to `pg_trgm` alias similarity if a school has no `mp_match_rules`.
        """
        linked = 0
        with self.pool.connection() as conn:
            institutions = conn.execute(
                """
                SELECT id, slug, name, normalized_name, scraping_config
                FROM official.institutions
                ORDER BY id
                """
            ).fetchall()

            for inst_id, slug, name, norm_name, cfg in institutions:
                cfg_dict = cfg or {}
                rules = cfg_dict.get("mp_match_rules")
                umbrella_ids = [int(x) for x in (cfg_dict.get("mp_umbrella_ids") or [])]

                if rules and rules.get("include_regex"):
                    include_re = str(rules["include_regex"])
                    exclude_re = str(rules.get("exclude_regex") or "^$")
                    loc_exclude_re = str(rules.get("location_exclude_regex") or "^$")
                    use_umbrella = bool(rules.get("include_unam_umbrella", False))
                    umbrella_re = (
                        r"^[,.\s]*(UNAM|UNIVERSIDAD NACIONAL AUTONOMA DE MEXICO|U\.N\.A\.M\.)[,.\s]*$"
                        r"|^[,.\s]*UNIVERSIDAD NACIONAL AUTONOMA DE MEX"
                    )
                    loc_allow_re = (
                        r"(CDMX|CIUDAD DE MEXICO|CUIDAD DE MEXICO|CMDX|MEXCO|DISTRITO FEDERAL"
                        r"|D\.\s*F\.?|\yDF\y|COYOACAN|\yCU\y|CIUDAD UNIVERSITARIA|MEXICO)"
                    )

                    # Refresh keyword links for this institution cleanly
                    conn.execute(
                        "DELETE FROM linking.institution_mp_universities WHERE institution_id = %s",
                        (inst_id,),
                    )
                    cur = conn.execute(
                        """
                        WITH base AS (
                            SELECT mp_university_id, normalized_name,
                                   trim(upper(public.immutable_unaccent(
                                       coalesce(city, '') || ' ' || coalesce(state, '')
                                   ))) AS loc
                            FROM augmented.mp_universities
                        ),
                        matched AS (
                            SELECT
                                mp_university_id,
                                CASE
                                    WHEN normalized_name ~ %s AND normalized_name LIKE '%%UNAM%%' THEN 1.000
                                    WHEN normalized_name ~ %s THEN 0.920
                                    ELSE 0.780
                                END AS score,
                                CASE
                                    WHEN normalized_name ~ %s THEN 'keyword_faculty'
                                    ELSE 'unam_umbrella'
                                END AS method
                            FROM base
                            WHERE (
                                normalized_name ~ %s
                                OR (%s AND normalized_name ~ %s)
                            )
                            AND (loc = '' OR loc ~ %s)
                            AND loc !~ %s
                            AND normalized_name !~ %s
                        )
                        INSERT INTO linking.institution_mp_universities (
                            institution_id, mp_university_id, match_score, match_method
                        )
                        SELECT %s, m.mp_university_id, m.score, m.method
                        FROM matched m
                        ON CONFLICT (institution_id, mp_university_id) DO UPDATE SET
                            match_score = GREATEST(linking.institution_mp_universities.match_score, EXCLUDED.match_score),
                            match_method = EXCLUDED.match_method,
                            linked_at = now()
                        """,
                        (
                            include_re,
                            include_re,
                            include_re,
                            include_re,
                            use_umbrella,
                            umbrella_re,
                            loc_allow_re,
                            loc_exclude_re,
                            exclude_re,
                            inst_id,
                        ),
                    )
                    linked += cur.rowcount

                    if umbrella_ids:
                        u_cur = conn.execute(
                            """
                            INSERT INTO linking.institution_mp_universities (
                                institution_id, mp_university_id, match_score, match_method
                            )
                            SELECT %s, u.mp_university_id, 0.800, 'unam_umbrella'
                            FROM augmented.mp_universities u
                            WHERE u.mp_university_id = ANY(%s::int[])
                            ON CONFLICT (institution_id, mp_university_id) DO UPDATE SET
                                match_score = GREATEST(linking.institution_mp_universities.match_score, EXCLUDED.match_score),
                                match_method = EXCLUDED.match_method,
                                linked_at = now()
                            """,
                            (inst_id, umbrella_ids),
                        )
                        linked += u_cur.rowcount
                    continue

                # Fallback: pg_trgm alias matching
                aliases = [norm_name]
                for alias in cfg_dict.get("mp_search_aliases", []):
                    norm_alias = normalize_key(alias)
                    if norm_alias and norm_alias not in aliases:
                        aliases.append(norm_alias)

                matches = conn.execute(
                    """
                    WITH alias_list AS (SELECT unnest(%s::text[]) AS q)
                    SELECT u.mp_university_id,
                           max(similarity(u.normalized_name, a.q)) AS best_sim
                    FROM augmented.mp_universities u
                    CROSS JOIN alias_list a
                    WHERE similarity(u.normalized_name, a.q) >= %s
                       OR (u.normalized_name LIKE '%%UNAM%%' AND similarity(u.normalized_name, a.q) >= %s)
                    GROUP BY u.mp_university_id
                    ORDER BY best_sim DESC
                    LIMIT 15
                    """,
                    (aliases, min_score, max(0.30, min_score - 0.10)),
                ).fetchall()

                for mp_univ_id, score in matches:
                    conn.execute(
                        """
                        INSERT INTO linking.institution_mp_universities (
                            institution_id, mp_university_id, match_score, match_method
                        )
                        VALUES (%s, %s, %s, 'pg_trgm_alias')
                        ON CONFLICT (institution_id, mp_university_id) DO UPDATE SET
                            match_score = GREATEST(linking.institution_mp_universities.match_score, EXCLUDED.match_score),
                            linked_at = now()
                        """,
                        (inst_id, mp_univ_id, round(float(score), 3)),
                    )
                    linked += 1
            conn.commit()
        return linked

    def get_linked_mp_universities(self, only_unfetched: bool = True) -> list[tuple[int, str, str, int]]:
        where = "AND u.professors_fetched_at IS NULL" if only_unfetched else ""
        with self.pool.connection() as conn:
            rows = conn.execute(
                f"""
                SELECT DISTINCT u.mp_university_id, u.slug, u.name, u.num_professors
                FROM augmented.mp_universities u
                JOIN linking.institution_mp_universities l
                  ON l.mp_university_id = u.mp_university_id
                WHERE 1=1 {where}
                ORDER BY u.mp_university_id
                """
            ).fetchall()
            return [(int(r[0]), str(r[1]), str(r[2]), int(r[3])) for r in rows]

    def upsert_mp_professors(
        self, mp_university_id: int, professors: Iterable[MPProfessorInput]
    ) -> int:
        rows = [
            (
                p.mp_professor_id,
                mp_university_id,
                p.slug,
                p.first_name,
                p.last_name,
                p.full_name,
                p.faculty,
                p.url,
                p.global_score,
                p.total_ratings,
            )
            for p in professors
        ]
        with self.pool.connection() as conn:
            with conn.transaction():
                if rows:
                    with conn.cursor() as cur:
                        cur.executemany(
                            """
                            INSERT INTO augmented.mp_professors (
                                mp_professor_id, mp_university_id, slug, first_name, last_name,
                                full_name, faculty, url, global_score, total_ratings
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                            ON CONFLICT (mp_professor_id) DO UPDATE SET
                                mp_university_id = EXCLUDED.mp_university_id,
                                slug = COALESCE(NULLIF(EXCLUDED.slug, ''), augmented.mp_professors.slug),
                                first_name = EXCLUDED.first_name,
                                last_name = EXCLUDED.last_name,
                                full_name = EXCLUDED.full_name,
                                faculty = EXCLUDED.faculty,
                                url = EXCLUDED.url,
                                global_score = COALESCE(EXCLUDED.global_score, augmented.mp_professors.global_score),
                                total_ratings = GREATEST(EXCLUDED.total_ratings, augmented.mp_professors.total_ratings),
                                updated_at = now()
                            """,
                            rows,
                        )
                conn.execute(
                    "UPDATE augmented.mp_universities SET professors_fetched_at = now() WHERE mp_university_id = %s",
                    (mp_university_id,),
                )
        return len(rows)

    def fuzzy_link_instructors_to_mp(self, min_score: float = 0.68) -> int:
        """Step 5: Fuzzy-match official.instructors to augmented.mp_professors within linked universities."""
        with self.pool.connection() as conn:
            cur = conn.execute(
                """
                INSERT INTO linking.instructor_mp_profiles (
                    instructor_id, mp_professor_id, match_score, match_method
                )
                SELECT
                    i.id,
                    p.mp_professor_id,
                    round(similarity(i.normalized_name, p.normalized_name)::numeric, 3) AS sim,
                    CASE
                        WHEN i.normalized_name = p.normalized_name THEN 'exact'
                        ELSE 'pg_trgm_scoped'
                    END AS method
                FROM official.instructors i
                JOIN linking.institution_mp_universities lu
                  ON lu.institution_id = i.institution_id
                JOIN augmented.mp_professors p
                  ON p.mp_university_id = lu.mp_university_id
                WHERE p.normalized_name %% i.normalized_name
                  AND similarity(i.normalized_name, p.normalized_name) >= %s
                ON CONFLICT (instructor_id, mp_professor_id) DO UPDATE SET
                    match_score = GREATEST(linking.instructor_mp_profiles.match_score, EXCLUDED.match_score),
                    match_method = EXCLUDED.match_method,
                    linked_at = now()
                """,
                (min_score,),
            )
            conn.commit()
            return cur.rowcount

    def get_linked_mp_professors_for_fetch(
        self, only_unfetched: bool = True, limit: int | None = None
    ) -> list[tuple[int, str]]:
        where = "AND p.reviews_fetched_at IS NULL" if only_unfetched else ""
        lim = f"LIMIT {int(limit)}" if limit else ""
        with self.pool.connection() as conn:
            rows = conn.execute(
                f"""
                SELECT DISTINCT p.mp_professor_id, p.url
                FROM augmented.mp_professors p
                JOIN linking.instructor_mp_profiles l
                  ON l.mp_professor_id = p.mp_professor_id
                WHERE 1=1 {where}
                ORDER BY p.mp_professor_id
                {lim}
                """
            ).fetchall()
            return [(int(r[0]), str(r[1])) for r in rows]

    def upsert_mp_profile_and_reviews(
        self,
        mp_professor_id: int,
        *,
        slug: str,
        canonical_url: str,
        full_name: str,
        global_score: float | None,
        recommendation_percentage: float | None,
        difficulty_level: float | None,
        tags: dict[str, int],
        total_ratings: int,
        reviews: Iterable[MPReviewInput],
    ) -> int:
        review_rows = [
            (
                mp_professor_id,
                r.content_hash,
                r.score,
                r.easiness,
                Jsonb(r.tags),
                r.addition_date,
                r.text_review,
                r.subject,
                r.mandatory_attendance,
                r.given_grade,
                r.class_interest,
            )
            for r in reviews
        ]
        with self.pool.connection() as conn:
            with conn.transaction():
                conn.execute(
                    """
                    UPDATE augmented.mp_professors
                    SET slug = COALESCE(NULLIF(%s, ''), slug),
                        url = COALESCE(NULLIF(%s, ''), url),
                        full_name = COALESCE(NULLIF(%s, ''), full_name),
                        global_score = %s,
                        recommendation_percentage = %s,
                        difficulty_level = %s,
                        tags = %s,
                        total_ratings = %s,
                        profile_fetched_at = now(),
                        reviews_fetched_at = now(),
                        updated_at = now()
                    WHERE mp_professor_id = %s
                    """,
                    (
                        slug,
                        canonical_url,
                        full_name,
                        global_score,
                        recommendation_percentage,
                        difficulty_level,
                        Jsonb(tags),
                        total_ratings,
                        mp_professor_id,
                    ),
                )
                if review_rows:
                    with conn.cursor() as cur:
                        cur.executemany(
                            """
                            INSERT INTO augmented.mp_reviews (
                                mp_professor_id, content_hash, score, easiness, tags,
                                addition_date, text_review, subject, mandatory_attendance,
                                given_grade, class_interest
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                            ON CONFLICT (mp_professor_id, content_hash) DO UPDATE SET
                                tags = EXCLUDED.tags,
                                fetched_at = now()
                            """,
                            review_rows,
                        )
        return len(review_rows)

    def rebuild_mp_merged_profiles(self) -> int:
        """Step 6: Merge all linked MisProfesores profiles per official instructor."""
        with self.pool.connection() as conn:
            rows = conn.execute(
                """
                SELECT
                    l.instructor_id,
                    p.mp_professor_id,
                    p.slug,
                    p.url,
                    p.global_score,
                    p.recommendation_percentage,
                    p.difficulty_level,
                    p.tags,
                    p.total_ratings,
                    (SELECT count(*) FROM augmented.mp_reviews r WHERE r.mp_professor_id = p.mp_professor_id) AS rev_cnt
                FROM linking.instructor_mp_profiles l
                JOIN augmented.mp_professors p ON p.mp_professor_id = l.mp_professor_id
                ORDER BY l.instructor_id, p.mp_professor_id
                """
            ).fetchall()

            grouped: dict[int, list[tuple[Any, ...]]] = defaultdict(list)
            for row in rows:
                grouped[int(row[0])].append(row)

            merged_count = 0
            with conn.transaction():
                for inst_id, items in grouped.items():
                    mp_ids: list[int] = []
                    slugs: list[str] = []
                    urls: list[str] = []
                    merged_tags: dict[str, int] = defaultdict(int)
                    total_ratings = 0
                    reviews_count = 0

                    w_score_num = w_score_den = 0.0
                    w_rec_num = w_rec_den = 0.0
                    w_diff_num = w_diff_den = 0.0

                    for _, mp_id, slug, url, g_score, rec_pct, diff, tags_json, ratings, rev_cnt in items:
                        mp_ids.append(int(mp_id))
                        if slug:
                            slugs.append(str(slug))
                        if url:
                            urls.append(str(url))
                        weight = max(int(ratings or 0), 1)
                        total_ratings += int(ratings or 0)
                        reviews_count += int(rev_cnt or 0)

                        if g_score is not None:
                            w_score_num += float(g_score) * weight
                            w_score_den += weight
                        if rec_pct is not None:
                            w_rec_num += float(rec_pct) * weight
                            w_rec_den += weight
                        if diff is not None:
                            w_diff_num += float(diff) * weight
                            w_diff_den += weight

                        for tag_k, tag_v in (tags_json or {}).items():
                            merged_tags[str(tag_k)] += int(tag_v)

                    conn.execute(
                        """
                        INSERT INTO augmented.mp_merged_profiles (
                            instructor_id, source_mp_ids, source_slugs, source_urls,
                            global_score, recommendation_percentage, difficulty_level,
                            tags, total_ratings, reviews_count, merged_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now())
                        ON CONFLICT (instructor_id) DO UPDATE SET
                            source_mp_ids = EXCLUDED.source_mp_ids,
                            source_slugs = EXCLUDED.source_slugs,
                            source_urls = EXCLUDED.source_urls,
                            global_score = EXCLUDED.global_score,
                            recommendation_percentage = EXCLUDED.recommendation_percentage,
                            difficulty_level = EXCLUDED.difficulty_level,
                            tags = EXCLUDED.tags,
                            total_ratings = EXCLUDED.total_ratings,
                            reviews_count = EXCLUDED.reviews_count,
                            merged_at = now()
                        """,
                        (
                            inst_id,
                            mp_ids,
                            slugs,
                            urls,
                            round(w_score_num / w_score_den, 2) if w_score_den > 0 else None,
                            round(w_rec_num / w_rec_den, 2) if w_rec_den > 0 else None,
                            round(w_diff_num / w_diff_den, 2) if w_diff_den > 0 else None,
                            Jsonb(dict(merged_tags)),
                            total_ratings,
                            reviews_count,
                        ),
                    )
                    merged_count += 1
        if merged_count > 0:
            from cuadria_scoring import safe_recompute_scores

            safe_recompute_scores(self.dsn)
        return merged_count

    # =========================================================================
    # augmented & linking: SEP Cedula Profesional (Pipeline Steps 7 - 8)
    # =========================================================================

    def get_instructors_pending_cedula(
        self, limit: int | None = None
    ) -> list[tuple[int, str, str]]:
        """Return (instructor_id, full_name, name_format) not yet linked to a primary cedula."""
        lim = f"LIMIT {int(limit)}" if limit else ""
        with self.pool.connection() as conn:
            rows = conn.execute(
                f"""
                SELECT i.id, i.full_name, i.name_format
                FROM official.instructors i
                WHERE NOT EXISTS (
                    SELECT 1 FROM linking.instructor_cedulas lc
                    WHERE lc.instructor_id = i.id AND lc.is_primary = true
                )
                ORDER BY i.id
                {lim}
                """
            ).fetchall()
            return [(int(r[0]), str(r[1]), str(r[2])) for r in rows]

    def upsert_cedula_and_link(
        self,
        instructor_id: int,
        cedula: CedulaInput,
        *,
        is_primary: bool = True,
        is_ambiguous: bool = False,
        match_score: float = 1.0,
        match_method: str = "sep_exact_unam_earliest",
    ) -> int:
        with self.pool.connection() as conn:
            with conn.transaction():
                row = conn.execute(
                    """
                    INSERT INTO augmented.sep_cedulas (
                        cedula_number, institution, raw_profession, degree_level, profession,
                        is_undergraduate, year_issued, first_name, primer_apellido,
                        segundo_apellido, gender, tipo, raw_payload
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (cedula_number) DO UPDATE SET
                        institution = COALESCE(EXCLUDED.institution, augmented.sep_cedulas.institution),
                        raw_profession = COALESCE(EXCLUDED.raw_profession, augmented.sep_cedulas.raw_profession),
                        degree_level = EXCLUDED.degree_level,
                        profession = EXCLUDED.profession,
                        is_undergraduate = EXCLUDED.is_undergraduate,
                        year_issued = COALESCE(EXCLUDED.year_issued, augmented.sep_cedulas.year_issued),
                        raw_payload = EXCLUDED.raw_payload,
                        fetched_at = now()
                    RETURNING id
                    """,
                    (
                        cedula.cedula_number,
                        cedula.institution,
                        cedula.raw_profession,
                        cedula.degree_level,
                        cedula.profession,
                        cedula.is_undergraduate,
                        cedula.year_issued,
                        cedula.first_name,
                        cedula.primer_apellido,
                        cedula.segundo_apellido,
                        cedula.gender,
                        cedula.tipo,
                        Jsonb(cedula.raw_payload),
                    ),
                ).fetchone()
                assert row is not None
                cedula_id = int(row[0])

                if is_primary:
                    conn.execute(
                        """
                        UPDATE linking.instructor_cedulas
                        SET is_primary = false
                        WHERE instructor_id = %s AND cedula_id <> %s AND is_primary = true
                        """,
                        (instructor_id, cedula_id),
                    )

                conn.execute(
                    """
                    INSERT INTO linking.instructor_cedulas (
                        instructor_id, cedula_id, is_primary, is_ambiguous, match_score, match_method
                    )
                    VALUES (%s, %s, %s, %s, %s, %s)
                    ON CONFLICT (instructor_id, cedula_id) DO UPDATE SET
                        is_primary = EXCLUDED.is_primary,
                        is_ambiguous = EXCLUDED.is_ambiguous,
                        match_score = EXCLUDED.match_score,
                        match_method = EXCLUDED.match_method,
                        linked_at = now()
                    """,
                    (instructor_id, cedula_id, is_primary, is_ambiguous, round(match_score, 3), match_method),
                )
                return cedula_id
