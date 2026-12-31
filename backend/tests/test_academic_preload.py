"""Comprehensive tests for per-(career, plan, semester) academic preloading.

Validates exported `frontend/data/*/warm/official.json` across ALL active UNAM
faculties against DGAE-SIAE ground truth (`.cdata/dgae_siae_cache.json`) and
replicates `vault.worker.ts`'s `getSubjectsByAcademicSelection` matching logic.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "frontend" / "data"
CACHE_PATH = ROOT / ".cdata" / "dgae_siae_cache.json"

ACTIVE_SLUGS = [
    "fciencias",
    "fes_acatlan",
    "fes_aragon",
    "ffilosofia",
    "fingenieria",
    "fpoliticas",
    "fsocial",
]


def _norm_code(code: str) -> str:
    c = code.strip().upper()
    return (c.lstrip("0") or "0") if c.isdigit() else c


def _load_official(slug: str) -> dict:
    return json.loads((DATA_DIR / slug / "warm" / "official.json").read_text(encoding="utf-8"))


def _get_subjects_by_selection(
    official: dict,
    career_id: int | None = None,
    plan_id: int | None = None,
    semester: int | None = None,
) -> list[dict]:
    """Mirrors `vault.worker.ts:getSubjectsByAcademicSelection` exactly."""
    subj_by_id = {s["id"]: s for s in official["subjects"]}
    matched_ids: set[int] = set()
    for off in official["offerings"]:
        plans = off.get("plans") or []
        has_per_plan_sem = any(pl.get("semester_number") is not None for pl in plans)

        matched = False
        for pl in plans:
            if career_id is not None and pl.get("career_id") != career_id:
                continue
            if plan_id is not None and pl.get("plan_id") != plan_id:
                continue
            if semester is not None:
                eff_sem = (
                    pl.get("semester_number")
                    if pl.get("semester_number") is not None
                    else (None if has_per_plan_sem else off.get("semester_number"))
                )
                if eff_sem != semester:
                    continue
            matched = True
            break

        if matched:
            matched_ids.add(off["subject_id"])

    return sorted((subj_by_id[sid] for sid in matched_ids), key=lambda s: s["name"])


@pytest.mark.parametrize("slug", ACTIVE_SLUGS)
def test_faculty_metadata_integrity(slug: str) -> None:
    d = _load_official(slug)
    careers = d["careers"]
    plans = d["study_plans"]
    offerings = d["offerings"]

    assert len(careers) >= 1, f"{slug} has no careers"
    assert len(plans) >= 1, f"{slug} has no study_plans"
    assert len(offerings) >= 1, f"{slug} has no offerings"

    for p in plans:
        assert (p.get("name") or "").strip(), f"{slug} plan {p['plan_code']} has blank name"
        assert p.get("career_id") is not None, f"{slug} plan {p['plan_code']} has null career_id"

    with_per_plan_sem = sum(
        1
        for o in offerings
        for pl in (o.get("plans") or [])
        if pl.get("semester_number") is not None
    )
    assert with_per_plan_sem > 0, f"{slug} has zero per-plan semester_number entries"


def test_fingenieria_computacion_2023_sem3_exact() -> None:
    """Exact regression test for FI Ingeniería en Computación plan 2023 (2223), sem 3."""
    d = _load_official("fingenieria")
    p2223 = next(p for p in d["study_plans"] if p["plan_code"] == "2223")
    subjects = _get_subjects_by_selection(
        d,
        career_id=p2223["career_id"],
        plan_id=p2223["id"],
        semester=3,
    )
    codes = {s["subject_code"] for s in subjects}

    # Must NOT leak semester 4 (1414, 1424, 1433, 1473) or semester 8 (1789..1796, 1055)
    for leaked in ("1414", "6414", "1424", "1433", "1473", "6473", "1789", "1790", "1796", "1055"):
        assert leaked not in codes, f"Leaked wrong-semester subject {leaked} into Computación 2023 sem 3: {codes}"

    # Must match the official DGAE-SIAE semester 3 subject count reasonably (4–7 courses, no dump of 17+)
    assert 3 <= len(subjects) <= 8, f"Expected realistic sem-3 count, got {len(subjects)}: {codes}"


@pytest.mark.parametrize("slug", ACTIVE_SLUGS)
def test_exact_match_against_dgae_siae_cache(slug: str) -> None:
    """For every faculty, sampling plans against DGAE-SIAE confirms zero wrong-semester leaks."""
    if not CACHE_PATH.exists():
        pytest.skip("DGAE-SIAE cache not available")

    cache = json.loads(CACHE_PATH.read_text(encoding="utf-8"))
    d = _load_official(slug)
    plan_by_code = {p["plan_code"]: p for p in d["study_plans"]}
    subj_by_id = {s["id"]: s for s in d["subjects"]}
    linked_theory = {s["id"]: s.get("linked_theory_subject_id") for s in d["subjects"]}

    checked_pairs = 0
    for c in cache.get(slug, []):
        for p in c["plans"]:
            db_plan = plan_by_code.get(p["plan_code"])
            if not db_plan:
                continue
            # Build ground-truth code -> earliest semester for this specific plan
            expected_sem_by_code: dict[str, int] = {}
            for sub in p["subjects"]:
                sem = sub.get("semester_number")
                if not (isinstance(sem, int) and 1 <= sem <= 14):
                    continue
                nc = _norm_code(sub["subject_code"])
                if nc not in expected_sem_by_code or sem < expected_sem_by_code[nc]:
                    expected_sem_by_code[nc] = sem

            for sem in range(1, 11):
                got = _get_subjects_by_selection(
                    d,
                    career_id=db_plan["career_id"],
                    plan_id=db_plan["id"],
                    semester=sem,
                )
                if not got:
                    continue
                checked_pairs += 1
                for s in got:
                    nc = _norm_code(s["subject_code"])
                    if nc in expected_sem_by_code:
                        assert expected_sem_by_code[nc] == sem, (
                            f"[{slug}] plan {p['plan_code']} sem {sem}: "
                            f"subject {s['subject_code']} ({s['name']}) belongs to sem {expected_sem_by_code[nc]}"
                        )
                    elif linked_theory.get(s["id"]):
                        th = subj_by_id.get(linked_theory[s["id"]])
                        if th:
                            tnc = _norm_code(th["subject_code"])
                            if tnc in expected_sem_by_code:
                                assert expected_sem_by_code[tnc] == sem, (
                                    f"[{slug}] plan {p['plan_code']} sem {sem}: "
                                    f"lab {s['subject_code']} ({s['name']}) belongs to theory sem {expected_sem_by_code[tnc]}"
                                )

    assert checked_pairs > 0, f"{slug} had zero testable (plan, semester) pairs"
