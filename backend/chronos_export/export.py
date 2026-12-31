"""Full-school tiered exporter separating public vs AES-256-GCM encrypted data.

Output layout under `frontend/data/`:
  schools.json                    (PUBLIC)  Manifest of all active institutions
  {slug}/hot/quota.json           (PUBLIC)  Live seats (only if quota_realtime_supported)
  {slug}/warm/official.json       (PUBLIC)  Official schedule data (NO MP/scores/AI/email)
  {slug}/insights/b_<hash>.json.enc (ENC)   128 deterministic buckets per school (scoring, MP, cédulas, AI insights)

Never exported:
  augmented.mp_reviews, augmented.sep_cedulas.raw_payload,
  official.instructors.email, official.schedule_blocks.raw_schedule,
  ops.*, app.*, ai.rag_documents.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, time, timezone
from decimal import Decimal
import hashlib
import json
from pathlib import Path
from typing import Any

import psycopg
from psycopg.rows import dict_row

from chronos_export.crypto import encrypt_bytes, key_id_for

SCHEMA_VERSION = 3
INSIGHTS_BUCKET_COUNT = 128
DEFAULT_DATA_DIR = Path(__file__).resolve().parent.parent / "frontend" / "data"


def _fnv1a_32(text: str) -> int:
    h = 0x811C9DC5
    for b in text.encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def insight_bucket_index(instructor_id: str | int) -> int:
    return _fnv1a_32(str(instructor_id)) % INSIGHTS_BUCKET_COUNT


def insight_bucket_filename(slug: str, bucket_idx: int) -> str:
    digest = hashlib.sha256(f"cuadria:{slug}:{bucket_idx:03d}".encode("utf-8")).hexdigest()[:10]
    return f"b_{digest}.json.enc"


def _json_default(value: Any) -> Any:
    if isinstance(value, (datetime, date, time)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    raise TypeError(f"Type {type(value)} not JSON serializable")


def _dump_json_bytes(payload: dict[str, Any]) -> bytes:
    return json.dumps(
        payload,
        ensure_ascii=False,
        separators=(",", ":"),
        default=_json_default,
    ).encode("utf-8")


def _write_json(path: Path, payload: dict[str, Any]) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = _dump_json_bytes(payload)
    path.write_bytes(raw)
    return len(raw)


def _write_encrypted_json(path: Path, payload: dict[str, Any], key: bytes) -> int:
    plaintext = _dump_json_bytes(payload)
    envelope = encrypt_bytes(plaintext, key)
    return _write_json(path, envelope)


def _build_school_payloads(
    cur: psycopg.Cursor[dict[str, Any]],
    school: dict[str, Any],
    npmle_meta: dict[str, Any] | None,
    exported_at: str,
) -> tuple[dict[str, Any] | None, dict[str, Any], dict[str, Any], dict[str, Any], dict[str, Any]]:
    inst_id = school["id"]
    slug = school["slug"]
    has_live_quota = bool(school["quota_realtime_supported"])

    # Current term (if any)
    cur.execute(
        """
        SELECT id, term_code
        FROM official.academic_terms
        WHERE institution_id = %s
        ORDER BY is_current DESC, last_seen_at DESC
        LIMIT 1
        """,
        (inst_id,),
    )
    term_row = cur.fetchone()
    term_id = term_row["id"] if term_row else None
    current_term = term_row["term_code"] if term_row else None

    school_meta = {
        "slug": slug,
        "name": school["name"],
        "campus": school["campus"],
        "schedule_model": school["schedule_model"],
        "portal_status": school["portal_status"],
        "quota_realtime_supported": has_live_quota,
        "current_term": current_term,
    }

    # PUBLIC: Careers, Study Plans, Subjects
    cur.execute(
        """
        SELECT id, career_code, name
        FROM official.careers
        WHERE institution_id = %s
        ORDER BY career_code
        """,
        (inst_id,),
    )
    careers = cur.fetchall()

    cur.execute(
        """
        SELECT id, career_id, plan_code, name, modality
        FROM official.study_plans
        WHERE institution_id = %s
        ORDER BY plan_code
        """,
        (inst_id,),
    )
    study_plans = cur.fetchall()

    cur.execute(
        """
        SELECT id, subject_code, name, is_lab, linked_theory_subject_id
        FROM official.subjects
        WHERE institution_id = %s
        ORDER BY subject_code
        """,
        (inst_id,),
    )
    subjects = cur.fetchall()

    # Fetch instructors once (split cleanly into public vs private)
    cur.execute(
        """
        SELECT id, full_name, title_prefix,
               rating_count, rating_mean, real_score
        FROM official.instructors
        WHERE institution_id = %s
        ORDER BY id
        """,
        (inst_id,),
    )
    inst_rows = cur.fetchall()

    public_instructors = [
        {
            "id": r["id"],
            "full_name": r["full_name"],
            "title_prefix": r["title_prefix"],
        }
        for r in inst_rows
    ]

    # PUBLIC: Offerings, instructors mapping, plans mapping, schedule blocks
    # (NO raw_schedule; NO quota inside official.json unless static?
    #  Actually keep static quota inside official for non-realtime schools and
    #  live quota inside hot/quota.json for realtime schools — or always expose
    #  quota in hot/quota.json for realtime and static_quota in official for non-realtime!)
    offerings: list[dict[str, Any]] = []
    hot_quotas: dict[str, Any] = {}

    if term_id is not None:
        cur.execute(
            """
            SELECT o.id, o.subject_id, o.group_code, o.section_code, o.offering_type,
                   o.modality, o.shift, o.semester_number, o.is_first_semester_only,
                   o.total_seats, o.enrolled_seats, o.seats_left,
                   o.quota_is_live, o.quota_updated_at
            FROM official.course_offerings o
            WHERE o.term_id = %s AND o.is_active = true
            ORDER BY o.subject_id, o.group_code, o.section_code, o.offering_type
            """,
            (term_id,),
        )
        off_rows = cur.fetchall()
        off_ids = [r["id"] for r in off_rows]

        # Offering instructors
        off_inst_map: dict[int, list[dict[str, Any]]] = defaultdict(list)
        if off_ids:
            cur.execute(
                """
                SELECT offering_id, instructor_id, role, raw_role_label, display_order
                FROM official.offering_instructors
                WHERE offering_id = ANY(%s)
                ORDER BY offering_id, display_order, instructor_id
                """,
                (off_ids,),
            )
            for oi in cur.fetchall():
                off_inst_map[oi["offering_id"]].append(
                    {
                        "instructor_id": oi["instructor_id"],
                        "role": oi["role"],
                        "raw_role_label": oi["raw_role_label"],
                    }
                )

        # Offering plans / careers
        off_plan_map: dict[int, list[dict[str, Any]]] = defaultdict(list)
        if off_ids:
            cur.execute(
                """
                SELECT offering_id, plan_id, career_id, semester_number
                FROM official.offering_plans
                WHERE offering_id = ANY(%s)
                ORDER BY offering_id, plan_id NULLS LAST, career_id NULLS LAST
                """,
                (off_ids,),
            )
            for op in cur.fetchall():
                entry: dict[str, Any] = {
                    "plan_id": op["plan_id"],
                    "career_id": op["career_id"],
                }
                if op["semester_number"] is not None:
                    entry["semester_number"] = op["semester_number"]
                off_plan_map[op["offering_id"]].append(entry)

        # Schedule blocks (normalized day_mask + minutes; raw_schedule EXCLUDED)
        off_blocks_map: dict[int, list[dict[str, Any]]] = defaultdict(list)
        if off_ids:
            cur.execute(
                """
                SELECT offering_id, instructor_id, day_mask, start_minute, end_minute,
                       classroom, block_type
                FROM official.schedule_blocks
                WHERE offering_id = ANY(%s)
                ORDER BY offering_id, day_mask, start_minute NULLS LAST
                """,
                (off_ids,),
            )
            for sb in cur.fetchall():
                off_blocks_map[sb["offering_id"]].append(
                    {
                        "instructor_id": sb["instructor_id"],
                        "day_mask": sb["day_mask"],
                        "start_minute": sb["start_minute"],
                        "end_minute": sb["end_minute"],
                        "classroom": sb["classroom"],
                        "block_type": sb["block_type"],
                    }
                )

        for o in off_rows:
            oid = o["id"]
            if has_live_quota:
                hot_quotas[str(oid)] = {
                    "total_seats": o["total_seats"],
                    "enrolled_seats": o["enrolled_seats"],
                    "seats_left": o["seats_left"],
                    "quota_is_live": o["quota_is_live"],
                    "quota_updated_at": o["quota_updated_at"],
                }
            off_entry: dict[str, Any] = {
                "id": oid,
                "subject_id": o["subject_id"],
                "group_code": o["group_code"],
                "section_code": o["section_code"],
                "offering_type": o["offering_type"],
                "modality": o["modality"],
                "shift": o["shift"],
                "semester_number": o["semester_number"],
                "is_first_semester_only": o["is_first_semester_only"],
                "instructors": off_inst_map.get(oid, []),
                "plans": off_plan_map.get(oid, []),
                "schedule_blocks": off_blocks_map.get(oid, []),
            }
            if not has_live_quota and (o["total_seats"] is not None or o["seats_left"] is not None):
                off_entry["static_quota"] = {
                    "total_seats": o["total_seats"],
                    "enrolled_seats": o["enrolled_seats"],
                    "seats_left": o["seats_left"],
                }
            offerings.append(off_entry)

    # ENCRYPTED (warm/private.json.enc): Scoring + MP merged profiles + SEP cédulas
    cur.execute(
        """
        SELECT m.instructor_id, m.source_mp_ids, m.source_slugs, m.source_urls,
               m.global_score, m.recommendation_percentage, m.difficulty_level,
               m.tags, m.total_ratings, m.reviews_count, m.merged_at
        FROM augmented.mp_merged_profiles m
        JOIN official.instructors i ON i.id = m.instructor_id
        WHERE i.institution_id = %s
        ORDER BY m.instructor_id
        """,
        (inst_id,),
    )
    mp_by_inst = {r["instructor_id"]: {k: v for k, v in r.items() if k != "instructor_id"} for r in cur.fetchall()}

    cur.execute(
        """
        SELECT lc.instructor_id,
               c.cedula_number, c.institution, c.raw_profession,
               c.degree_level, c.profession, c.is_undergraduate,
               c.year_issued, c.tipo, lc.is_primary, lc.is_ambiguous
        FROM linking.instructor_cedulas lc
        JOIN official.instructors i ON i.id = lc.instructor_id
        JOIN augmented.sep_cedulas c ON c.id = lc.cedula_id
        WHERE i.institution_id = %s
        ORDER BY lc.instructor_id, lc.is_primary DESC, c.year_issued DESC NULLS LAST, c.cedula_number
        """,
        (inst_id,),
    )
    cedulas_by_inst: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for r in cur.fetchall():
        cedulas_by_inst[r["instructor_id"]].append({k: v for k, v in r.items() if k != "instructor_id"})

    scoring_by_inst: dict[str, Any] = {}
    rated_count = 0
    for r in inst_rows:
        cnt = int(r["rating_count"] or 0)
        is_rated = cnt > 0
        if is_rated:
            rated_count += 1
        scoring_by_inst[str(r["id"])] = {
            "real_score": float(r["real_score"]) if r["real_score"] is not None else None,
            "rating_count": cnt,
            "rating_mean": round(float(r["rating_mean"]), 4) if is_rated else None,
            "is_rated": is_rated,
        }

    # ENCRYPTED (cold/ai.json.enc): Latest AI professor insights
    cur.execute(
        """
        SELECT a.instructor_id,
               a.model_name, a.prompt_version, a.source_reviews_count,
               a.advantages, a.disadvantages,
               a.explanation_clarity_score, a.explanation_clarity_reason,
               a.evaluation_fairness_score, a.evaluation_fairness_reason,
               a.student_support_score, a.student_support_reason,
               a.kindness_env_score, a.kindness_env_reason,
               a.exams_score, a.exams_reason,
               a.homework_projects_score, a.homework_projects_reason,
               a.classwork_score, a.classwork_reason,
               a.mandatory_attendance_score, a.mandatory_attendance_reason,
               a.expected_evaluation,
               a.professor_score, a.difficulty_score, a.global_score,
               a.generated_at
        FROM ai.professor_insights a
        JOIN official.instructors i ON i.id = a.instructor_id
        WHERE i.institution_id = %s AND a.is_latest = true
        ORDER BY a.instructor_id
        """,
        (inst_id,),
    )
    ai_by_inst = {
        str(r["instructor_id"]): {k: v for k, v in r.items() if k != "instructor_id"}
        for r in cur.fetchall()
    }

    hot_payload = (
        {
            "tier": "hot",
            "encrypted": False,
            "schema_version": SCHEMA_VERSION,
            "exported_at": exported_at,
            "school": school_meta,
            "quota_by_offering_id": hot_quotas,
        }
        if has_live_quota
        else None
    )

    official_payload = {
        "tier": "warm_official",
        "encrypted": False,
        "schema_version": SCHEMA_VERSION,
        "exported_at": exported_at,
        "school": school_meta,
        "careers": careers,
        "study_plans": study_plans,
        "subjects": subjects,
        "instructors": public_instructors,
        "offerings": offerings,
    }

    all_inst_ids: set[str] = set(scoring_by_inst.keys())
    all_inst_ids.update(str(k) for k in mp_by_inst.keys())
    all_inst_ids.update(str(k) for k in cedulas_by_inst.keys())
    all_inst_ids.update(ai_by_inst.keys())

    buckets: list[dict[str, Any]] = [
        {
            "tier": "insights_bucket",
            "encrypted": True,
            "bucket": idx,
            "schema_version": SCHEMA_VERSION,
            "exported_at": exported_at,
            "scoring_by_instructor_id": {},
            "mp_by_instructor_id": {},
            "cedulas_by_instructor_id": {},
            "ai_by_instructor_id": {},
        }
        for idx in range(INSIGHTS_BUCKET_COUNT)
    ]

    mp_str = {str(k): v for k, v in mp_by_inst.items()}
    cedulas_str = {str(k): v for k, v in cedulas_by_inst.items()}
    for iid in sorted(all_inst_ids):
        b_idx = insight_bucket_index(iid)
        b = buckets[b_idx]
        if iid in scoring_by_inst:
            b["scoring_by_instructor_id"][iid] = scoring_by_inst[iid]
        if iid in mp_str:
            b["mp_by_instructor_id"][iid] = mp_str[iid]
        if iid in cedulas_str:
            b["cedulas_by_instructor_id"][iid] = cedulas_str[iid]
        if iid in ai_by_inst:
            b["ai_by_instructor_id"][iid] = ai_by_inst[iid]

    manifest_entry = {
        **school_meta,
        "counts": {
            "careers": len(careers),
            "study_plans": len(study_plans),
            "subjects": len(subjects),
            "instructors": len(public_instructors),
            "offerings": len(offerings),
            "rated_instructors": rated_count,
            "mp_profiles": len(mp_by_inst),
            "ai_insights": len(ai_by_inst),
            "insights_buckets": INSIGHTS_BUCKET_COUNT,
        },
        "paths": {
            "hot_quota": f"/data/{slug}/hot/quota.json" if has_live_quota else None,
            "warm_official": f"/data/{slug}/warm/official.json",
            "insights_dir": f"/data/{slug}/insights",
        },
    }

    return hot_payload, official_payload, buckets, manifest_entry


def export_school(
    cur: psycopg.Cursor[dict[str, Any]],
    school: dict[str, Any],
    npmle_meta: dict[str, Any] | None,
    key: bytes,
    out_dir: Path,
    exported_at: str,
) -> dict[str, Any]:
    """Export one school's public + 128 AES-256-GCM encrypted insight buckets."""
    hot, official, buckets, entry = _build_school_payloads(cur, school, npmle_meta, exported_at)
    slug = school["slug"]
    school_dir = out_dir / slug

    sizes: dict[str, int] = {}
    sizes["warm_official"] = _write_json(school_dir / "warm" / "official.json", official)

    # Remove legacy monolithic encrypted files if present
    for legacy_rel in ("warm/private.json.enc", "cold/ai.json.enc"):
        legacy_p = school_dir / legacy_rel
        if legacy_p.exists():
            legacy_p.unlink()
    cold_dir = school_dir / "cold"
    if cold_dir.exists() and not any(cold_dir.iterdir()):
        cold_dir.rmdir()

    insights_dir = school_dir / "insights"
    insights_dir.mkdir(parents=True, exist_ok=True)
    for stale in insights_dir.glob("*.enc"):
        stale.unlink()

    buckets_total_bytes = 0
    for idx, bucket_payload in enumerate(buckets):
        fname = insight_bucket_filename(slug, idx)
        buckets_total_bytes += _write_encrypted_json(insights_dir / fname, bucket_payload, key)
    sizes["insights_buckets_total"] = buckets_total_bytes

    hot_path = school_dir / "hot" / "quota.json"
    if hot is not None:
        sizes["hot_quota"] = _write_json(hot_path, hot)
    elif hot_path.exists():
        hot_path.unlink()

    entry["sizes_bytes"] = sizes
    return entry


def export_all_schools(
    dsn: str,
    key: bytes,
    out_dir: Path = DEFAULT_DATA_DIR,
    school_slugs: list[str] | None = None,
) -> dict[str, Any]:
    """Export all (or selected) schools inside a REPEATABLE READ READ ONLY snapshot."""
    exported_at = datetime.now(timezone.utc).isoformat()
    kid = key_id_for(key)

    with psycopg.connect(dsn, row_factory=dict_row) as conn:
        with conn.transaction():
            with conn.cursor() as cur:
                cur.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")

                cur.execute(
                    """
                    SELECT prior_mean, global_var, rated_count, unrated_count,
                           ai_overlap_count, converged, updated_at
                    FROM ops.npmle_state
                    WHERE id = 1
                    """
                )
                npmle_meta = cur.fetchone()

                if school_slugs:
                    cur.execute(
                        """
                        SELECT id, slug, name, campus, schedule_model,
                               portal_status, quota_realtime_supported
                        FROM official.institutions
                        WHERE slug = ANY(%s)
                        ORDER BY slug
                        """,
                        (school_slugs,),
                    )
                else:
                    cur.execute(
                        """
                        SELECT id, slug, name, campus, schedule_model,
                               portal_status, quota_realtime_supported
                        FROM official.institutions
                        ORDER BY slug
                        """
                    )
                schools = cur.fetchall()
                if school_slugs and len(schools) != len(set(school_slugs)):
                    found = {s["slug"] for s in schools}
                    missing = sorted(set(school_slugs) - found)
                    raise ValueError(f"Unknown school slug(s): {', '.join(missing)}")

                manifest_entries = [
                    export_school(cur, school, npmle_meta, key, out_dir, exported_at)
                    for school in schools
                ]

    manifest = {
        "schema_version": SCHEMA_VERSION,
        "exported_at": exported_at,
        "encryption": {
            "alg": "AES-256-GCM",
            "kid": kid,
            "encrypted_tiers": ["insights_buckets"],
            "insights_buckets": INSIGHTS_BUCKET_COUNT,
            "public_tiers": ["warm_official", "hot_quota"],
        },
        "npmle_meta": npmle_meta,
        "schools": manifest_entries,
    }
    _write_json(out_dir / "schools.json", manifest)
    return manifest
