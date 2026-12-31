"""Unit and PostgreSQL integration tests for `chronos_ai`."""

from __future__ import annotations

import asyncio
from datetime import date, timedelta
import json
import os
from typing import Any

from dotenv import load_dotenv
import httpx
import psycopg
import pytest

from chronos_ai.bifrost_client import BifrostAuthError, BifrostClient, extract_json_object
from chronos_ai.db import AIDatabase, compute_source_hash
from chronos_ai.prompt import (
    PROMPT_VERSION,
    SYSTEM_PROMPT_ES,
    build_messages,
    format_review_line,
    select_reviews,
)
from chronos_ai.schemas import (
    ProfessorAnalysisOutput,
    ProfessorInputBundle,
    ReviewRecord,
    build_openai_response_format,
)


def _sample_valid_payload() -> dict[str, Any]:
    return {
        "explanation_clarity_reason": "Explica con claridad y usa buenos ejemplos en pizarrón.",
        "explanation_clarity_score": 8.5,
        "evaluation_fairness_reason": "Respeta los criterios acordados desde el primer día de clase.",
        "evaluation_fairness_score": 8.0,
        "student_support_reason": "Resuelve dudas al final de clase y brinda asesorías antes de parciales.",
        "student_support_score": 7.5,
        "kindness_env_reason": "Trato respetuoso y cordial; fomenta preguntas en clase.",
        "kindness_env_score": 9.0,
        "exams_reason": "Los exámenes están alineados con los ejercicios de clase pero son algo largos.",
        "exams_score": 7.0,
        "homework_projects_reason": "Deja tareas semanales moderadas que sirven para estudiar.",
        "homework_projects_score": 6.5,
        "classwork_reason": "Las reseñas casi no mencionan entregas obligatorias en clase; puntaje neutral.",
        "classwork_score": 7.5,
        "mandatory_attendance_reason": "El 80% indica asistencia obligatoria con pase de lista diario.",
        "mandatory_attendance_score": 2.0,
        "expected_evaluation": {
            "components": [
                {
                    "name": "Exámenes parciales",
                    "pct": 50,
                    "detail": "Parciales alineados a ejercicios vistos en clase.",
                },
                {
                    "name": "Tareas semanales",
                    "pct": 50,
                    "detail": "Series semanales con peso similar al examen.",
                },
            ],
            "summary": "Combina parciales y tareas continuas con peso equivalente durante el semestre.",
        },
        "advantages": [
            "- Explica los temas con gran claridad y orden",
            "2. Evalúa de forma justa conforme a lo acordado",
            "Resuelve dudas con paciencia",
            "Explica los temas con gran claridad y orden",  # duplicate -> stripped
            "Ofrece asesorías previas a cada examen parcial",
            "Material didáctico bien organizado para estudiar",
            "Ambiente respetuoso que fomenta hacer preguntas",
            "Permite reposiciones en evaluaciones bajas",
            "Publica fechas de entrega desde el inicio del curso",
            "Da retroalimentación útil en tareas calificadas",
            "Cumple el temario oficial sin apresurar temas",
        ],
        "disadvantages": [
            "Asistencia estrictamente obligatoria",
            "Exámenes un poco largos para el tiempo disponible",
            "Tareas semanales extensas en semanas de parciales",
            "Poca flexibilidad ante entregas fuera de horario",
            "Avanza rápido si se falta a una sesión clave",
            "Exige demostrar todo el procedimiento escrito",
            "Califica con rigor detalles de notación formal",
            "Escaso uso de software o prácticas computacionales",
            "Pocas oportunidades de crédito extra individual",
            "Ritmo demandante al combinar con otras materias",
        ],
    }


def _make_review(
    idx: int,
    *,
    days_ago: int = 0,
    subject: str = "Cálculo I",
    score: float | None = 8.0,
    easiness: float | None = 3.0,
    text: str = "Explica muy claro los temas y sus exámenes son justos si haces las tareas.",
) -> ReviewRecord:
    return ReviewRecord(
        review_id=idx,
        addition_date=date(2026, 12, 1) - timedelta(days=days_ago),
        subject=subject,
        score=score,
        easiness=easiness,
        text_review=text,
        mandatory_attendance=(idx % 2 == 0),
        given_grade=8.5,
        content_hash=f"{idx:064x}",
    )


def test_schema_reason_before_score_and_cleaning() -> None:
    keys = list(ProfessorAnalysisOutput.model_fields.keys())
    assert keys.index("explanation_clarity_reason") < keys.index("explanation_clarity_score")
    assert keys.index("mandatory_attendance_reason") < keys.index("mandatory_attendance_score")
    assert keys.index("mandatory_attendance_score") < keys.index("advantages")

    parsed = ProfessorAnalysisOutput.model_validate(_sample_valid_payload())
    assert len(parsed.advantages) == 10
    assert len(parsed.disadvantages) == 10
    assert parsed.advantages[:3] == [
        "Explica los temas con gran claridad y orden",
        "Evalúa de forma justa conforme a lo acordado",
        "Resuelve dudas con paciencia",
    ]
    assert parsed.explanation_clarity_score == 8.5
    assert parsed.expected_evaluation.components[0].pct == 50
    assert parsed.expected_evaluation.components[1].pct == 50
    assert sum(c.pct for c in parsed.expected_evaluation.components) == 100
    assert parsed.to_db_params()["expected_evaluation"].startswith('{"components":[')

    # Rejects string without JSON object
    bad_eval = _sample_valid_payload()
    bad_eval["expected_evaluation"] = "Evalúa con exámenes y tareas, sin porcentajes claros."
    with pytest.raises(Exception):
        ProfessorAnalysisOutput.model_validate(bad_eval)

    # Rejects sum far from 100
    bad_sum = _sample_valid_payload()
    bad_sum["expected_evaluation"] = {
        "components": [
            {"name": "Exámenes", "pct": 40, "detail": "Parciales alineados a clase."},
            {"name": "Tareas", "pct": 40, "detail": "Entregas semanales obligatorias."},
        ],
        "summary": "Falta veinte por ciento del total del curso.",
    }
    with pytest.raises(Exception):
        ProfessorAnalysisOutput.model_validate(bad_sum)

    # Auto-normalizes tiny ±1-3% rounding slip on largest component
    near_100 = _sample_valid_payload()
    near_100["expected_evaluation"] = {
        "components": [
            {"name": "Exámenes", "pct": 59, "detail": "Parciales alineados a clase."},
            {"name": "Tareas", "pct": 40, "detail": "Entregas semanales obligatorias."},
        ],
        "summary": "Evalúa principalmente con parciales y tareas semanales.",
    }
    assert sum(c.pct for c in ProfessorAnalysisOutput.model_validate(near_100).expected_evaluation.components) == 100

    # Rejects refusal phrases in *_reason fields and expected_evaluation
    no_ev = _sample_valid_payload()
    no_ev["expected_evaluation"] = {
        "components": [{"name": "Exámenes", "pct": 100, "detail": "No especificada en reseñas."}],
        "summary": "No se puede determinar con certeza el resto.",
    }
    with pytest.raises(Exception):
        ProfessorAnalysisOutput.model_validate(no_ev)

    bad_reason = _sample_valid_payload()
    bad_reason["classwork_reason"] = "No se puede determinar con las reseñas disponibles."
    with pytest.raises(Exception):
        ProfessorAnalysisOutput.model_validate(bad_reason)

    # Rejects < 10 bullets and near-duplicate bullets via Jaccard overlap
    too_few = _sample_valid_payload()
    too_few["advantages"] = [
        "Explica todos los temas con gran claridad",
        "Explica todos los temas con claridad excelente",
        "Resuelve dudas con paciencia",
    ]
    with pytest.raises(Exception):
        ProfessorAnalysisOutput.model_validate(too_few)

    rf = build_openai_response_format()
    assert rf["type"] == "json_schema"
    assert rf["json_schema"]["strict"] is True
    assert rf["json_schema"]["schema"]["additionalProperties"] is False
    # Ensure redundant title/description bloat is stripped from wire schema
    rf_json = json.dumps(rf, ensure_ascii=False)
    assert '"description"' not in rf_json
    assert '"title"' not in rf_json
    assert len(rf["json_schema"]["schema"]["required"]) == 19
    # Ensure $defs sub-objects also enforce additionalProperties=False
    for sub in rf["json_schema"]["schema"].get("$defs", {}).values():
        assert sub["additionalProperties"] is False
    # Ensure system prompt stays compact while preserving core rules
    assert len(SYSTEM_PROMPT_ES) < 2500
    assert "explanation_clarity" in SYSTEM_PROMPT_ES
    assert "mandatory_attendance" in SYSTEM_PROMPT_ES
    assert "10=más fácil" in SYSTEM_PROMPT_ES
    assert "expected_evaluation" in SYSTEM_PROMPT_ES


def test_select_reviews_dedup_stratified_and_subject_balance() -> None:
    reviews: list[ReviewRecord] = []
    # Add 250 unique reviews across 3 subjects + blanks + duplicates + score extremes
    for i in range(1, 251):
        subj = "Cálculo I" if i <= 200 else ("Álgebra" if i <= 225 else "Análisis")
        score = 2.0 if i % 37 == 0 else (10.0 if i % 29 == 0 else 7.5)
        text = (
            f"Reseña #{i}: Explica bien los temas de {subj}, deja tareas semanales "
            f"y sus exámenes parciales corresponden a la guía de estudio."
        )
        reviews.append(_make_review(i, days_ago=i * 3, subject=subj, score=score, text=text))

    # Add blank and duplicate
    reviews.append(_make_review(9991, text="   "))
    reviews.append(_make_review(9992, days_ago=0, text=reviews[0].text_review))

    selected = select_reviews(reviews, max_reviews=60)
    assert len(selected) == 60
    # Must be ordered newest -> oldest
    dates = [r.addition_date for r in selected]
    assert dates == sorted(dates, reverse=True)
    # Subject cap: Cálculo I should be <= 50% (30) when other subjects can fill the rest
    calc_count = sum(1 for r in selected if r.subject == "Cálculo I")
    assert calc_count <= 30
    # Must include some extreme low scores
    assert any(r.score == 2.0 for r in selected)


def test_prompt_rendering_in_spanish() -> None:
    revs = [
        _make_review(1, days_ago=10),
        _make_review(
            2,
            days_ago=20,
            score=5.0,
            easiness=4.0,
            text="Deja demasiada tarea y los exámenes son más largos que lo visto en clase.",
        ),
        _make_review(3, days_ago=25, text="[Comentario esperando revisión]"),
        _make_review(4, days_ago=26, text="[Comentario bloqueado]"),
        _make_review(5, days_ago=27, text="[Comentario eliminado por moderación]"),
        _make_review(6, days_ago=28, text=":) ... !!!"),
        _make_review(7, days_ago=29, text="ok"),
        _make_review(8, days_ago=30, text="aaaa"),
    ]
    bundle = ProfessorInputBundle(
        instructor_id=123,
        full_name="PEREZ LOPEZ JUAN",
        mp_global_score=7.8,
        mp_recommendation_pct=82.0,
        mp_difficulty_level=4.2,
        mp_tags={"Brinda apoyo": 12, "Exámenes difíciles": 9},
        total_ratings=20,
        total_reviews=2,
        non_empty_reviews=2,
        mandatory_attendance_pct=50.0,
        attendance_sample_size=2,
        avg_given_grade=8.5,
        reviews=revs,
        source_reviews_hash=compute_source_hash(
            instructor_id=123,
            mp_global_score=7.8,
            mp_recommendation_pct=82.0,
            mp_difficulty_level=4.2,
            mp_tags={"Brinda apoyo": 12},
            reviews=revs,
        ),
    )
    line = format_review_line(revs[0])
    assert line.startswith("[2026-11|Cálculo I|8|3|N|8.5]")
    messages, count = build_messages(bundle, max_reviews=180)
    assert count == 2
    assert messages[0]["content"] == SYSTEM_PROMPT_ES
    # Normalized Fac.MP = 10 - 4.2 = 5.8 (unified polarity!), no professor name, no cedula
    assert "Fac.MP:5.8" in messages[1]["content"]
    assert "Asist.oblig:50%(n=2)" in messages[1]["content"]
    assert "brinda apoyo:12" in messages[1]["content"]
    assert "PEREZ LOPEZ JUAN" not in messages[1]["content"]
    assert "cédula" not in messages[1]["content"].lower()
    assert "cedula" not in messages[1]["content"].lower()


def test_extract_json_handles_markdown_fences() -> None:
    raw = "```json\n" + json.dumps(_sample_valid_payload()) + "\n```"
    parsed = extract_json_object(raw)
    assert parsed["exams_score"] == 7.0


def test_compute_source_hash_handles_mixed_none_and_float() -> None:
    r1 = _make_review(1, days_ago=5, score=8.0, easiness=3.0)
    r2 = ReviewRecord(
        review_id=2,
        addition_date=r1.addition_date,
        subject=r1.subject,
        score=None,
        easiness=None,
        text_review=r1.text_review,
        mandatory_attendance=None,
        given_grade=None,
        content_hash=r1.content_hash,
    )
    h1 = compute_source_hash(
        instructor_id=1,
        mp_global_score=8.0,
        mp_recommendation_pct=80.0,
        mp_difficulty_level=3.0,
        mp_tags={},
        reviews=[r1, r2],
    )
    h2 = compute_source_hash(
        instructor_id=1,
        mp_global_score=8.0,
        mp_recommendation_pct=80.0,
        mp_difficulty_level=3.0,
        mp_tags={},
        reviews=[r2, r1],
    )
    assert h1 == h2


def test_bifrost_client_fallback_and_auth_error() -> None:
    calls: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        calls.append({"headers": dict(request.headers), "body": body})
        # First call with json_schema returns 400 -> client should fall back to json_object
        if body.get("response_format", {}).get("type") == "json_schema":
            return httpx.Response(
                400,
                json={"error": {"message": "json_schema response_format is not supported by this model"}},
            )
        return httpx.Response(
            200,
            headers={
                "x-bifrost-provider": "groq",
                "x-bifrost-resolved-model": "llama-3.3-70b-versatile",
                "x-bifrost-latency-ms": "412",
            },
            json={
                "model": "llama-3.3-70b-versatile",
                "choices": [{"message": {"content": json.dumps(_sample_valid_payload())}}],
                "usage": {"prompt_tokens": 500, "completion_tokens": 250, "total_tokens": 750},
            },
        )

    async def _run_ok() -> None:
        transport = httpx.MockTransport(handler)
        async with BifrostClient(
            base_url="http://127.0.0.1:8080",
            virtual_key="vk-test-123",
            transport=transport,
        ) as client:
            res = await client.analyze_professor(
                model="groq/llama-3.3-70b-versatile",
                messages=[{"role": "user", "content": "hola"}],
            )
            assert res.provider == "groq"
            assert res.resolved_model == "llama-3.3-70b-versatile"
            assert res.total_tokens == 750
            assert res.analysis.explanation_clarity_score == 8.5

    asyncio.run(_run_ok())
    assert len(calls) == 2
    assert calls[0]["headers"]["x-bf-vk"] == "vk-test-123"

    # Test 401 virtual_key_required fails fast with BifrostAuthError
    auth_calls = 0

    def auth_handler(_: httpx.Request) -> httpx.Response:
        nonlocal auth_calls
        auth_calls += 1
        return httpx.Response(
            401,
            json={"error": {"message": "virtual key is required. Provide a virtual key via the x-bf-vk header."}},
        )

    async def _run_auth() -> None:
        async with BifrostClient(
            base_url="http://127.0.0.1:8080",
            transport=httpx.MockTransport(auth_handler),
        ) as client:
            with pytest.raises(BifrostAuthError, match="virtual key is required"):
                await client.analyze_professor(
                    model="groq/llama-3.3-70b-versatile",
                    messages=[{"role": "user", "content": "hola"}],
                )

    asyncio.run(_run_auth())
    assert auth_calls == 1


def test_db_fetch_real_professor_and_save_roundtrip() -> None:
    load_dotenv()
    dsn = os.getenv("DATABASE_URL")
    if not dsn:
        pytest.skip("DATABASE_URL not configured")

    with AIDatabase(dsn) as db:
        candidates = db.list_candidate_instructor_ids(min_reviews=51, limit=1)
        assert len(candidates) == 1
        iid = candidates[0]

        bundle = db.fetch_professor_bundle(iid)
        assert bundle is not None
        assert bundle.non_empty_reviews > 50

        messages, selected_count = build_messages(bundle, max_reviews=180)
        assert 50 < selected_count <= 180
        assert len(messages) == 2

        # Test save_insight + GENERATED ALWAYS columns, then clean up test row & restore prior is_latest
        prev_latest = db.get_latest_insight_meta(iid)
        prev_latest_id = int(prev_latest["id"]) if prev_latest else None
        analysis = ProfessorAnalysisOutput.model_validate(_sample_valid_payload())
        saved_id: int | None = None
        try:
            rec = db.save_insight(
                instructor_id=iid,
                model_name="pytest/mock-model",
                prompt_version=f"{PROMPT_VERSION}-test",
                source_reviews_count=bundle.total_reviews,
                source_reviews_hash=bundle.source_reviews_hash,
                analysis=analysis,
            )
            saved_id = rec.insight_id
            # Professor avg: (8.5 + 8.0 + 7.5 + 9.0) / 4 = 8.25
            # Difficulty avg: (7.0 + 6.5 + 7.5) / 3 = 7.00 (mandatory_attendance 2.0 excluded!)
            # Global score (50/50 per migration 003_global_score_50_50.sql): (8.25 + 7.00) / 2 = 7.625 -> 7.63
            assert rec.professor_score == 8.25
            assert rec.difficulty_score == 7.00
            assert rec.global_score == 7.63
        finally:
            if saved_id is not None:
                with psycopg.connect(dsn) as conn:
                    with conn.cursor() as cur:
                        cur.execute("DELETE FROM ai.professor_insights WHERE id = %s", (saved_id,))
                        if prev_latest_id is not None:
                            cur.execute(
                                "UPDATE ai.professor_insights SET is_latest = true WHERE id = %s",
                                (prev_latest_id,),
                            )
                    conn.commit()
