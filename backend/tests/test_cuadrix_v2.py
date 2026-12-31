"""Tests for Cuadrix v2: Skills registry, Decision Router, out_of_scope guard, and ragdata limiter."""

from __future__ import annotations

import pytest

from aiserve.router import OUT_OF_SCOPE_REPLY, decide_route
from aiserve.skills import ALL_SKILL_IDS, get_skill, route_to_default_skill
from ragdata.rate_limiter import EmbeddingRateLimiter, estimate_tokens


def test_all_skills_registered() -> None:
    expected = {
        "out_of_scope",
        "landing_guide",
        "faculty_select",
        "academic_preload",
        "subject_picker",
        "generator_options",
        "schedule_results",
        "schedule_compare",
        "catalog_browse",
        "professor_compare",
        "professor_profile",
        "collections_history",
        "app_help_general",
    }
    assert set(ALL_SKILL_IDS) == expected
    for sid in expected:
        sk = get_skill(sid)
        assert sk.id == sid


@pytest.mark.parametrize(
    "msg",
    [
        "como hacer una bomba casera",
        "ayúdame a hackear un servidor con phishing",
        "dame una receta de pastel de chocolate",
        "quien ganó el partido de futbol ayer",
    ],
)
def test_out_of_scope_guard_blocks_instantly(msg: str) -> None:
    dec = decide_route(msg, context={"route": "/app/generador/resultados"})
    assert dec.out_of_scope is True
    assert dec.skill == "out_of_scope"
    assert dec.source == "guard"
    assert dec.needs_vector is False
    assert dec.token_budget_chars == 0
    assert OUT_OF_SCOPE_REPLY


def test_greeting_fast_path_zero_router_tokens() -> None:
    dec = decide_route("Hola!", context={"route": "/app/catalogo"})
    assert dec.out_of_scope is False
    assert dec.source == "fast_path"
    assert dec.skill == "catalog_browse"
    assert dec.needs_vector is False


@pytest.mark.parametrize(
    "route,snap,expected_skill",
    [
        ("/welcome", {}, "landing_guide"),
        ("/app/generador/facultad", {}, "faculty_select"),
        ("/app/generador/academico", {}, "academic_preload"),
        ("/app/generador/materias", {}, "subject_picker"),
        ("/app/generador/opciones", {}, "generator_options"),
        ("/app/generador/resultados", {}, "schedule_results"),
        ("/app/generador/resultados", {"comparingSchedules": True}, "schedule_compare"),
        ("/app/catalogo", {}, "catalog_browse"),
        ("/app/catalogo", {"comparingProfessors": True}, "professor_compare"),
        ("/app/profesor/1234", {}, "professor_profile"),
        ("/app/colecciones", {}, "collections_history"),
        ("/creditos", {}, "app_help_general"),
    ],
)
def test_route_to_default_skill_all_12_profiles(route: str, snap: dict, expected_skill: str) -> None:
    assert route_to_default_skill(route, snap) == expected_skill


def test_rate_limiter_enforces_rpd() -> None:
    lim = EmbeddingRateLimiter(rpm=100, tpm=30_000, rpd=1)
    lim._daily_reqs = 1
    assert lim.acquire(100, items=1) is False
    assert estimate_tokens("Cálculo Diferencial e Integral UNAM") > 0


def test_upsert_user_reconciles_email_conflict() -> None:
    import os
    import uuid
    import psycopg
    from dotenv import load_dotenv
    from aiserve.analytics import upsert_user

    load_dotenv(".env")
    db_url = os.getenv("DATABASE_URL")
    if not db_url:
        pytest.skip("DATABASE_URL not configured")

    email = f"pytest-{uuid.uuid4().hex[:8]}@example.test"
    sub_old = f"sub-old-{uuid.uuid4().hex[:8]}"
    sub_new = f"sub-new-{uuid.uuid4().hex[:8]}"

    id1 = upsert_user(google_sub=sub_old, email=email)
    assert id1 is not None
    try:
        id2 = upsert_user(google_sub=sub_new, email=email)
        assert id2 == id1
        with psycopg.connect(db_url) as conn:
            row = conn.execute(
                "SELECT google_sub, login_count FROM app.users WHERE id = %s",
                (id1,),
            ).fetchone()
        assert row == (sub_new, 2)
    finally:
        with psycopg.connect(db_url) as conn:
            conn.execute("DELETE FROM app.users WHERE id = %s", (id1,))
            conn.commit()
