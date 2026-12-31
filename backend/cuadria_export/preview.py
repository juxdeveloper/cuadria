"""Export a strict 2-professor E2E preview split into hot, warm, and cold tiers."""

from __future__ import annotations

import argparse
import json
from datetime import date, datetime, time
from decimal import Decimal
from pathlib import Path
from typing import Any

import psycopg
from psycopg.rows import dict_row

from cuadria_scrapers.config import Settings

DEFAULT_SCHOOL_SLUG = "fingenieria"
PREVIEW_LIMIT = 2
DATA_DIR = Path(__file__).resolve().parent.parent / "frontend" / "data"


def _json_default(value: Any) -> Any:
    if isinstance(value, (datetime, date, time)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    raise TypeError(f"Type {type(value)} not JSON serializable")


def _write_json(path: Path, payload: dict[str, Any]) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":"), default=_json_default),
        encoding="utf-8",
    )
    return path.stat().st_size


def build_tiered_preview(
    cur: psycopg.Cursor[dict[str, Any]],
    school_slug: str,
    limit: int = PREVIEW_LIMIT,
) -> tuple[dict[str, Any] | None, dict[str, Any], dict[str, Any]]:
    cur.execute(
        """
        SELECT id, slug, name, quota_realtime_supported
        FROM official.institutions
        WHERE slug = %s
        """,
        (school_slug,),
    )
    school = cur.fetchone()
    if not school:
        raise ValueError(f"Unknown school slug: {school_slug}")

    has_live_quota = bool(school["quota_realtime_supported"])

    cur.execute(
        """
        SELECT i.id AS instructor_id, i.full_name, i.title_prefix,
               count(DISTINCT oi.offering_id) AS offerings_count,
               mmp.reviews_count
        FROM official.instructors i
        JOIN official.offering_instructors oi ON oi.instructor_id = i.id
        JOIN augmented.mp_merged_profiles mmp ON mmp.instructor_id = i.id
        JOIN augmented.sep_cedulas c ON c.normalized_name = i.normalized_name
        JOIN ai.professor_insights ai ON ai.instructor_id = i.id AND ai.is_latest = true
        WHERE i.institution_id = %s
        GROUP BY i.id, i.full_name, i.title_prefix, mmp.reviews_count
        ORDER BY mmp.reviews_count DESC, count(DISTINCT oi.offering_id) DESC, i.id ASC
        LIMIT %s
        """,
        (school["id"], limit),
    )
    selected = cur.fetchall()

    hot_quotas: dict[str, Any] = {}
    warm_professors: list[dict[str, Any]] = []
    cold_ai: dict[str, Any] = {}

    for row in selected:
        inst_id = row["instructor_id"]

        # Official offerings (NO quota fields in warm tier)
        cur.execute(
            """
            SELECT o.id AS offering_id,
                   t.term_code,
                   s.subject_code, s.name AS subject_name, s.is_lab,
                   o.group_code, o.section_code, o.offering_type, o.modality,
                   o.shift, o.semester_number,
                   oi.role, oi.raw_role_label
            FROM official.offering_instructors oi
            JOIN official.course_offerings o ON o.id = oi.offering_id
            JOIN official.academic_terms t ON t.id = o.term_id
            JOIN official.subjects s ON s.id = o.subject_id
            WHERE oi.instructor_id = %s
            ORDER BY t.term_code DESC, s.subject_code, o.group_code
            """,
            (inst_id,),
        )
        offerings = cur.fetchall()

        for off in offerings:
            off_id = off["offering_id"]
            cur.execute(
                """
                SELECT day_mask, start_minute, end_minute, classroom, block_type
                FROM official.schedule_blocks
                WHERE offering_id = %s AND (instructor_id = %s OR instructor_id IS NULL)
                ORDER BY day_mask, start_minute
                """,
                (off_id, inst_id),
            )
            off["schedule_blocks"] = cur.fetchall()

            # HOT tier: live quota only for institutions that support real-time quota
            if has_live_quota:
                cur.execute(
                    """
                    SELECT total_seats, enrolled_seats, seats_left,
                           quota_is_live, quota_updated_at
                    FROM official.course_offerings
                    WHERE id = %s
                    """,
                    (off_id,),
                )
                q = cur.fetchone()
                if q:
                    hot_quotas[str(off_id)] = q

        # WARM tier: MisProfesores merged profile (ratings + tags)
        cur.execute(
            """
            SELECT source_mp_ids, source_slugs, source_urls,
                   global_score, recommendation_percentage, difficulty_level,
                   tags, total_ratings, reviews_count, merged_at
            FROM augmented.mp_merged_profiles
            WHERE instructor_id = %s
            """,
            (inst_id,),
        )
        mp_profile = cur.fetchone()

        # WARM tier: SEP Cédulas (exclude raw_payload)
        cur.execute(
            """
            SELECT c.cedula_number, c.institution, c.raw_profession,
                   c.degree_level, c.profession, c.is_undergraduate,
                   c.year_issued, c.tipo
            FROM augmented.sep_cedulas c
            JOIN official.instructors i ON i.normalized_name = c.normalized_name
            WHERE i.id = %s
            ORDER BY c.year_issued DESC NULLS LAST, c.cedula_number
            """,
            (inst_id,),
        )
        cedulas = cur.fetchall()

        warm_professors.append(
            {
                "instructor_id": inst_id,
                "full_name": row["full_name"],
                "title_prefix": row["title_prefix"],
                "official_offerings": offerings,
                "ratings_profile": mp_profile,
                "cedulas": cedulas,
            }
        )

        # COLD tier: AI analyzed professor insights (latest)
        cur.execute(
            """
            SELECT model_name, prompt_version, source_reviews_count,
                   advantages, disadvantages,
                   explanation_clarity_score, explanation_clarity_reason,
                   evaluation_fairness_score, evaluation_fairness_reason,
                   student_support_score, student_support_reason,
                   kindness_env_score, kindness_env_reason,
                   exams_score, exams_reason,
                   homework_projects_score, homework_projects_reason,
                   classwork_score, classwork_reason,
                   mandatory_attendance_score, mandatory_attendance_reason,
                   professor_score, difficulty_score, global_score,
                   generated_at
            FROM ai.professor_insights
            WHERE instructor_id = %s AND is_latest = true
            LIMIT 1
            """,
            (inst_id,),
        )
        ai_row = cur.fetchone()
        if ai_row:
            cold_ai[str(inst_id)] = ai_row

    school_meta = {
        "slug": school["slug"],
        "name": school["name"],
        "quota_realtime_supported": has_live_quota,
    }

    hot_payload = (
        {
            "tier": "hot",
            "schema_version": 2,
            "preview_only": True,
            "school": school_meta,
            "quota_by_offering_id": hot_quotas,
        }
        if has_live_quota
        else None
    )
    warm_payload = {
        "tier": "warm",
        "schema_version": 2,
        "preview_only": True,
        "school": school_meta,
        "professor_count": len(warm_professors),
        "professors": warm_professors,
    }
    cold_payload = {
        "tier": "cold",
        "schema_version": 2,
        "preview_only": True,
        "school": school_meta,
        "ai_by_instructor_id": cold_ai,
    }
    return hot_payload, warm_payload, cold_payload


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--school", default=DEFAULT_SCHOOL_SLUG)
    parser.add_argument("--limit", type=int, default=PREVIEW_LIMIT)
    args = parser.parse_args()

    settings = Settings.load()
    with psycopg.connect(settings.database_url, row_factory=dict_row) as conn:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
                hot, warm, cold = build_tiered_preview(cur, args.school, args.limit)

    old_file = DATA_DIR / "preview.json"
    if old_file.exists():
        old_file.unlink()

    warm_path = DATA_DIR / "warm" / "data.json"
    cold_path = DATA_DIR / "cold" / "ai.json"
    hot_path = DATA_DIR / "hot" / "quota.json"

    warm_sz = _write_json(warm_path, warm)
    cold_sz = _write_json(cold_path, cold)
    print(f"Wrote {warm_path} ({warm_sz} bytes, {warm['professor_count']} professors)")
    print(f"Wrote {cold_path} ({cold_sz} bytes, {len(cold['ai_by_instructor_id'])} AI insights)")

    if hot is not None:
        hot_sz = _write_json(hot_path, hot)
        print(f"Wrote {hot_path} ({hot_sz} bytes, {len(hot['quota_by_offering_id'])} offerings)")
    elif hot_path.exists():
        hot_path.unlink()
        print(f"Skipped hot quota (quota_realtime_supported=false for {args.school})")


if __name__ == "__main__":
    main()
