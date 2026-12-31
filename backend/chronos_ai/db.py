"""PostgreSQL 18 repository for Chronos AI batch professor analysis."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import hashlib
import json
from typing import Any

from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from chronos_ai.prompt import is_useful_review_text
from chronos_ai.schemas import (
    ProfessorAnalysisOutput,
    ProfessorInputBundle,
    ReviewRecord,
)

# SQL pre-filter matching core placeholder rules (exact noise check also runs in Python)
SQL_USEFUL_REVIEW_FILTER = """
    length(trim(coalesce(r.text_review, ''))) >= 3
    AND lower(trim(r.text_review)) NOT IN (
        '[comentario esperando revisión]',
        '[comentario esperando revision]',
        'comentario esperando revisión',
        'comentario esperando revision',
        '[comentario bloqueado]',
        'comentario bloqueado',
        '[comentario eliminado]',
        'comentario eliminado',
        '[comentario borrado]',
        'comentario borrado',
        '[comentario moderado]',
        'comentario moderado',
        'sin comentario',
        'sin comentarios',
        'ninguno',
        'ninguna',
        'n/a',
        'na',
        'none',
        'null'
    )
    AND trim(r.text_review) !~* '^\\[[^\\]]*comentario[^\\]]*\\]$'
    AND length(regexp_replace(lower(public.immutable_unaccent(r.text_review)), '[^a-z]', '', 'g')) >= 3
"""


@dataclass(frozen=True)
class SavedInsightRecord:
    """Returned metadata after inserting a row into `ai.professor_insights`."""

    insight_id: int
    instructor_id: int
    professor_score: float | None
    difficulty_score: float | None
    global_score: float | None
    generated_at: datetime


def _to_float(val: Any) -> float | None:
    if val is None:
        return None
    return float(val)


def compute_source_hash(
    *,
    instructor_id: int,
    mp_global_score: float | None,
    mp_recommendation_pct: float | None,
    mp_difficulty_level: float | None,
    mp_tags: dict[str, int],
    reviews: list[ReviewRecord],
) -> str:
    """Compute a deterministic SHA-256 fingerprint of all input evidence."""
    canonical_reviews = sorted(
        (
            str(r.content_hash),
            r.addition_date.isoformat() if r.addition_date else "",
            f"{r.score:.4f}" if r.score is not None else "",
            f"{r.easiness:.4f}" if r.easiness is not None else "",
            str(int(r.mandatory_attendance)) if r.mandatory_attendance is not None else "",
            f"{r.given_grade:.4f}" if r.given_grade is not None else "",
        )
        for r in reviews
    )
    payload = {
        "instructor_id": instructor_id,
        "mp_global_score": mp_global_score,
        "mp_recommendation_pct": mp_recommendation_pct,
        "mp_difficulty_level": mp_difficulty_level,
        "mp_tags": dict(sorted(mp_tags.items())),
        "reviews": canonical_reviews,
    }
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


class AIDatabase:
    """Pooled PostgreSQL interface for reading professor evidence and saving AI insights."""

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

    def __enter__(self) -> AIDatabase:
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def list_candidate_instructor_ids(
        self,
        *,
        min_reviews: int = 1,
        limit: int | None = None,
        only_missing_or_stale: bool = False,
        prompt_version: str | None = None,
        school_slug: str | None = None,
    ) -> list[int]:
        """Return `instructor_id`s with merged MP profiles meeting `min_reviews` real text reviews."""
        sql = f"""
            SELECT mp.instructor_id,
                   count(r.id) FILTER (WHERE {SQL_USEFUL_REVIEW_FILTER}) AS useful_cnt
            FROM augmented.mp_merged_profiles mp
            JOIN official.instructors ins
              ON ins.id = mp.instructor_id
            JOIN official.institutions inst
              ON inst.id = ins.institution_id
            JOIN augmented.mp_reviews r
              ON r.mp_professor_id = ANY(mp.source_mp_ids)
            LEFT JOIN ai.professor_insights ai_cur
              ON ai_cur.instructor_id = mp.instructor_id
             AND ai_cur.is_latest = true
            WHERE (%(only_missing)s = false
                   OR ai_cur.id IS NULL
                   OR (%(prompt_version)s::text IS NOT NULL
                       AND ai_cur.prompt_version <> %(prompt_version)s))
              AND (%(school_slug)s::text IS NULL OR inst.slug = %(school_slug)s)
            GROUP BY mp.instructor_id
            HAVING count(r.id) FILTER (WHERE {SQL_USEFUL_REVIEW_FILTER}) >= %(min_reviews)s
            ORDER BY useful_cnt DESC, mp.instructor_id ASC
        """
        params: dict[str, Any] = {
            "min_reviews": min_reviews,
            "only_missing": only_missing_or_stale,
            "prompt_version": prompt_version,
            "school_slug": school_slug,
        }
        if limit is not None:
            sql += " LIMIT %(limit)s"
            params["limit"] = limit

        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(sql, params)
                return [int(row["instructor_id"]) for row in cur.fetchall()]

    def fetch_professor_bundle(self, instructor_id: int) -> ProfessorInputBundle | None:
        """Load the complete minimal input bundle for a single `instructor_id`."""
        profile_sql = """
            SELECT i.id AS instructor_id,
                   i.full_name,
                   mp.source_mp_ids,
                   mp.global_score,
                   mp.recommendation_percentage,
                   mp.difficulty_level,
                   mp.tags,
                   mp.total_ratings
            FROM official.instructors i
            JOIN augmented.mp_merged_profiles mp
              ON mp.instructor_id = i.id
            WHERE i.id = %s
        """
        reviews_sql = """
            SELECT r.id AS review_id,
                   r.addition_date,
                   r.subject,
                   r.score,
                   r.easiness,
                   r.text_review,
                   r.mandatory_attendance,
                   r.given_grade,
                   r.content_hash
            FROM augmented.mp_reviews r
            WHERE r.mp_professor_id = ANY(%s)
            ORDER BY r.addition_date DESC NULLS LAST, r.id DESC
        """
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(profile_sql, (instructor_id,))
                prof = cur.fetchone()
                if not prof:
                    return None

                source_mp_ids = prof["source_mp_ids"] or []
                if not source_mp_ids:
                    rows: list[dict[str, Any]] = []
                else:
                    cur.execute(reviews_sql, (source_mp_ids,))
                    rows = cur.fetchall()

        reviews: list[ReviewRecord] = []
        attendance_true = 0
        attendance_total = 0
        grade_sum = 0.0
        grade_count = 0
        non_empty = 0

        for row in rows:
            text = (row["text_review"] or "").strip()
            if is_useful_review_text(text):
                non_empty += 1
            att = row["mandatory_attendance"]
            if att is not None:
                attendance_total += 1
                if att:
                    attendance_true += 1
            grade = _to_float(row["given_grade"])
            if grade is not None and 0.0 <= grade <= 10.0:
                grade_sum += grade
                grade_count += 1

            reviews.append(
                ReviewRecord(
                    review_id=int(row["review_id"]),
                    addition_date=row["addition_date"],
                    subject=row["subject"],
                    score=_to_float(row["score"]),
                    easiness=_to_float(row["easiness"]),
                    text_review=text,
                    mandatory_attendance=att,
                    given_grade=grade,
                    content_hash=row["content_hash"],
                )
            )

        raw_tags = prof["tags"] or {}
        mp_tags: dict[str, int] = {}
        if isinstance(raw_tags, dict):
            for k, v in raw_tags.items():
                try:
                    mp_tags[str(k)] = int(v)
                except (TypeError, ValueError):
                    continue

        mp_global = _to_float(prof["global_score"])
        mp_rec = _to_float(prof["recommendation_percentage"])
        mp_diff = _to_float(prof["difficulty_level"])

        source_hash = compute_source_hash(
            instructor_id=instructor_id,
            mp_global_score=mp_global,
            mp_recommendation_pct=mp_rec,
            mp_difficulty_level=mp_diff,
            mp_tags=mp_tags,
            reviews=reviews,
        )

        return ProfessorInputBundle(
            instructor_id=int(prof["instructor_id"]),
            full_name=str(prof["full_name"]),
            mp_global_score=mp_global,
            mp_recommendation_pct=mp_rec,
            mp_difficulty_level=mp_diff,
            mp_tags=mp_tags,
            total_ratings=int(prof["total_ratings"] or 0),
            total_reviews=len(reviews),
            non_empty_reviews=non_empty,
            mandatory_attendance_pct=(
                round((attendance_true / attendance_total) * 100.0, 1)
                if attendance_total > 0
                else None
            ),
            attendance_sample_size=attendance_total,
            avg_given_grade=round(grade_sum / grade_count, 2) if grade_count > 0 else None,
            reviews=reviews,
            source_reviews_hash=source_hash,
        )

    def get_latest_insight_meta(self, instructor_id: int) -> dict[str, Any] | None:
        """Fetch latest `ai.professor_insights` metadata for idempotency checks."""
        sql = """
            SELECT id, model_name, prompt_version, source_reviews_count,
                   source_reviews_hash, professor_score, difficulty_score,
                   global_score, generated_at
            FROM ai.professor_insights
            WHERE instructor_id = %s AND is_latest = true
        """
        with self._pool.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(sql, (instructor_id,))
                return cur.fetchone()

    def save_insight(
        self,
        *,
        instructor_id: int,
        model_name: str,
        prompt_version: str,
        source_reviews_count: int,
        source_reviews_hash: str,
        analysis: ProfessorAnalysisOutput,
    ) -> SavedInsightRecord:
        """Atomically mark previous latest row as non-latest and insert the new insight."""
        params = analysis.to_db_params()
        params.update(
            {
                "instructor_id": instructor_id,
                "model_name": model_name,
                "prompt_version": prompt_version,
                "source_reviews_count": source_reviews_count,
                "source_reviews_hash": source_reviews_hash,
            }
        )

        insert_sql = """
            INSERT INTO ai.professor_insights (
                instructor_id,
                model_name,
                prompt_version,
                source_reviews_count,
                source_reviews_hash,
                is_latest,
                advantages,
                disadvantages,
                explanation_clarity_score,
                explanation_clarity_reason,
                evaluation_fairness_score,
                evaluation_fairness_reason,
                student_support_score,
                student_support_reason,
                kindness_env_score,
                kindness_env_reason,
                exams_score,
                exams_reason,
                homework_projects_score,
                homework_projects_reason,
                classwork_score,
                classwork_reason,
                mandatory_attendance_score,
                mandatory_attendance_reason,
                expected_evaluation
            )
            VALUES (
                %(instructor_id)s,
                %(model_name)s,
                %(prompt_version)s,
                %(source_reviews_count)s,
                %(source_reviews_hash)s,
                true,
                %(advantages)s,
                %(disadvantages)s,
                %(explanation_clarity_score)s,
                %(explanation_clarity_reason)s,
                %(evaluation_fairness_score)s,
                %(evaluation_fairness_reason)s,
                %(student_support_score)s,
                %(student_support_reason)s,
                %(kindness_env_score)s,
                %(kindness_env_reason)s,
                %(exams_score)s,
                %(exams_reason)s,
                %(homework_projects_score)s,
                %(homework_projects_reason)s,
                %(classwork_score)s,
                %(classwork_reason)s,
                %(mandatory_attendance_score)s,
                %(mandatory_attendance_reason)s,
                %(expected_evaluation)s
            )
            RETURNING id, instructor_id, professor_score, difficulty_score, global_score, generated_at
        """

        with self._pool.connection() as conn:
            with conn.transaction():
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE ai.professor_insights SET is_latest = false "
                        "WHERE instructor_id = %s AND is_latest = true",
                        (instructor_id,),
                    )
                    cur.execute(insert_sql, params)
                    row = cur.fetchone()

        assert row is not None
        return SavedInsightRecord(
            insight_id=int(row["id"]),
            instructor_id=int(row["instructor_id"]),
            professor_score=_to_float(row["professor_score"]),
            difficulty_score=_to_float(row["difficulty_score"]),
            global_score=_to_float(row["global_score"]),
            generated_at=row["generated_at"],
        )
