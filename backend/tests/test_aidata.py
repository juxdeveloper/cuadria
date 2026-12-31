"""Unit and PostgreSQL integration tests for `aidata` CLI manager."""

from __future__ import annotations

from datetime import datetime, timezone
import os

from dotenv import load_dotenv
import psycopg
import pytest
from rich.console import Console

from aidata.bifrost_admin import (
    compute_reset_eta_seconds,
    parse_duration_seconds,
    parse_iso_utc,
    resolve_provider_alias,
)
from aidata.store import AIDataStore, JobConflictError, merge_provider_stats
from aidata.ui import compute_provider_depletion_eta, render_providers_table
from aidata.worker import ProviderSlot, build_provider_slots
from cuadria_ai.prompt import classify_review_noise, is_useful_review_text


def test_noise_classifier_cases() -> None:
    assert classify_review_noise("") == "blank"
    assert classify_review_noise("   \n\t ") == "blank"
    assert classify_review_noise("[Comentario esperando revisión]") == "placeholder"
    assert classify_review_noise("[Comentario bloqueado]") == "placeholder"
    assert classify_review_noise("[Comentario eliminado por moderación]") == "placeholder"
    assert classify_review_noise("sin comentarios") == "placeholder"
    assert classify_review_noise("n/a") == "placeholder"
    assert classify_review_noise(".") == "no_text"
    assert classify_review_noise(":)") == "no_text"
    assert classify_review_noise("12345") == "no_text"
    assert classify_review_noise("aaaa") == "garbage"
    assert classify_review_noise("ok") == "no_text"
    assert classify_review_noise("Bueno.") == "trivial"
    assert is_useful_review_text("Excelente profesor, explica muy claro.") is True
    assert is_useful_review_text("Pesimo") is True  # real strong sentiment word kept


def test_provider_alias_resolution() -> None:
    assert resolve_provider_alias("ifm") == "ifm"
    assert resolve_provider_alias("k2") == "ifm"
    assert resolve_provider_alias("nvidia") == "nvidia-nim"
    assert resolve_provider_alias("minimax") == "nvidia-nim"
    assert resolve_provider_alias("qwen") == "groq"
    assert resolve_provider_alias("google") == "gemini"
    assert resolve_provider_alias("ai-studio") == "gemini"
    assert resolve_provider_alias("vaaya") == "vaaya"
    assert resolve_provider_alias("vy") == "vaaya"
    with pytest.raises(ValueError, match="Unknown provider"):
        resolve_provider_alias("nonexistent-provider")


def test_aidata_store_conflict_and_overview() -> None:
    load_dotenv()
    dsn = os.getenv("DATABASE_URL")
    if not dsn:
        pytest.skip("DATABASE_URL not configured")

    with AIDataStore(dsn) as store:
        ov = store.get_dataset_overview()
        assert ov["merged_profiles"] > 0
        assert ov["total_reviews"] >= ov["useful_reviews"]
        assert ov["filtered_noise_reviews"] > 0

        key = "pytest:aidata_conflict"
        job = store.enqueue_job(job_key=key, mode="ids", instructor_ids=[17322], concurrency=1)
        jid = int(job["id"])
        try:
            with pytest.raises(JobConflictError):
                store.enqueue_job(job_key=key, mode="ids", instructor_ids=[17322], concurrency=1)
        finally:
            with psycopg.connect(dsn) as conn:
                with conn.cursor() as cur:
                    cur.execute("DELETE FROM ops.aidata_jobs WHERE id = %s", (jid,))
                conn.commit()


def test_parallel_provider_slots_and_cooldown() -> None:
    router_status = {
        "providers": [
            {
                "provider": "nvidia-nim",
                "model": "minimaxai/minimax-m3.1-flash",
                "bifrost_model": "nvidia-nim/minimaxai/minimax-m3.1-flash",
                "enabled": True,
                "priority": 1,
                "short_req_max": 35,
                "daily_req_used": 0,
                "daily_req_max": 1000,
                "daily_tok_used": 0,
                "daily_tok_max": 2_000_000,
            },
            {
                "provider": "groq",
                "model": "qwen/qwen3.8-27b",
                "bifrost_model": "groq/qwen/qwen3.8-27b",
                "enabled": True,
                "priority": 2,
                "short_req_max": 10,
                "daily_req_used": 4,
                "daily_req_max": 95,
                "daily_tok_used": 500,
                "daily_tok_max": 190_000,
            },
            {
                "provider": "ifm",
                "model": "IFM/K2-Horizon-375B-A23B",
                "bifrost_model": "ifm/IFM/K2-Horizon-375B-A23B",
                "enabled": True,
                "priority": 3,
                "short_req_max": 60,
                "daily_req_used": 10_000,
                "daily_req_max": 10_000,  # exhausted!
                "daily_tok_used": 5_000_000,
                "daily_tok_max": 10_000_000,
            },
            {
                "provider": "gemini",
                "model": "gemini-3.1-flash-lite",
                "bifrost_model": "gemini/gemini-3.1-flash-lite",
                "enabled": False,
                "priority": None,
                "short_req_max": 14,
                "daily_req_used": 0,
                "daily_req_max": 480,
                "daily_tok_used": 0,
                "daily_tok_max": 3_000_000,
            },
        ]
    }
    slots = build_provider_slots(router_status, requested_concurrency=4, global_max_input_tokens=6000)
    # Disabled gemini is excluded; exhausted ifm stays in pool flagged exhausted for auto-recovery
    assert [s.provider for s in slots] == ["nvidia-nim", "groq", "ifm"]
    assert slots[2].exhausted is True
    assert slots[2].is_available() is False
    groq_slot = slots[1]
    assert groq_slot.worker_concurrency == 1
    assert groq_slot.max_input_tokens == 5600  # auto-clamped below Groq 7k ITPM
    assert groq_slot.min_interval_s >= 6.0

    # Cooldown backs off exponentially and resets on success
    d1 = groq_slot.register_error("HTTP 429 rate limit", now=100.0)
    d2 = groq_slot.register_error("HTTP 429 rate limit", now=100.0)
    assert d2 == d1 * 2
    assert groq_slot.is_available(now=101.0) is False
    groq_slot.register_success(prompt_tok=1000, comp_tok=200)
    assert groq_slot.is_available(now=101.0) is True
    assert groq_slot.consecutive_errors == 0

    # In-provider model rotation cycles round-robin
    nim_slot = slots[0]
    nim_slot.models = ("m1", "m2", "m3")
    assert nim_slot.next_model() == ("m1", "nvidia-nim/m1")
    assert nim_slot.next_model() == ("m2", "nvidia-nim/m2")
    assert nim_slot.next_model() == ("m3", "nvidia-nim/m3")
    assert nim_slot.next_model() == ("m1", "nvidia-nim/m1")


def test_quota_reset_and_depletion_etas_and_strikeout() -> None:
    assert parse_duration_seconds("1m") == 60.0
    assert parse_duration_seconds("1h") == 3600.0
    assert parse_duration_seconds("24h") == 86400.0
    assert parse_duration_seconds("1h30m") == 5400.0
    assert parse_duration_seconds("") is None

    ts = parse_iso_utc("2026-12-19T18:57:50.688027799Z")
    assert ts is not None
    assert ts.tzinfo == timezone.utc
    assert parse_iso_utc("0001-01-01T00:00:00Z") is None

    now = datetime(2026, 12, 19, 19, 57, 50, tzinfo=timezone.utc)
    rst_s = compute_reset_eta_seconds("2026-12-19T18:57:50Z", "24h", now=now)
    assert rst_s == pytest.approx(23 * 3600.0)

    # Depletion before reset -> warning yellow with limit tag
    prov_hot = {
        "provider": "ifm",
        "enabled": True,
        "exhausted": False,
        "short_tok_window": "1h",
        "short_tok_used": 900_000,
        "short_tok_max": 1_200_000,
        "short_tok_reset_s": 2400.0,
        "short_req_used": 50,
        "short_req_max": 60,
        "short_req_reset_s": 30.0,
        "daily_tok_used": 900_000,
        "daily_tok_max": 10_000_000,
        "daily_tok_reset_s": 40_000.0,
        "daily_req_used": 50,
        "daily_req_max": 10_000,
        "daily_req_reset_s": 40_000.0,
    }
    lbl, style = compute_provider_depletion_eta(
        prov_hot,
        run_elapsed_s=600.0,
        prov_run_stats={"prompt_tokens": 200_000, "completion_tokens": 100_000, "saved": 30, "skipped": 0},
    )
    assert lbl == "10m(TPH)"
    assert style == "bold yellow"

    # Exhausted provider -> EXH + strikethrough + EXHAUSTED NOW summary
    exh_prov = {
        "provider": "axforge",
        "model": "glm-5.3-flash",
        "enabled": True,
        "priority": 1,
        "exhausted": True,
        "exhausted_reasons": ["TPD"],
        "short_req_used": 0,
        "short_req_max": 30,
        "short_tok_used": 0,
        "short_tok_max": 100_000,
        "short_tok_window": "1m",
        "daily_req_used": 11,
        "daily_req_max": 500,
        "daily_tok_used": 111_000,
        "daily_tok_max": 100_000,
        "next_reset_s": 3660.0,
        "next_reset_label": "TPD",
    }
    dep_exh, dep_style = compute_provider_depletion_eta(exh_prov)
    assert dep_exh == "EXH"
    assert dep_style == "bold red"

    cons = Console(width=100, force_terminal=True, record=True, color_system="truecolor")
    cons.print(render_providers_table({"providers": [exh_prov]}))
    plain_out = cons.export_text(clear=False)
    ansi_out = cons.export_text(styles=True)
    assert "\x1b[" in ansi_out and "9m" in ansi_out  # ANSI strikethrough SGR code
    assert "EXH:" in plain_out
    assert "axforge" in plain_out
    assert "TPD" in plain_out


def test_nimstats_ranking_and_healthy_filtering() -> None:
    from aidata.nimstats import NimStatsClient

    cli = NimStatsClient(ttl_seconds=600.0)
    cli._fetched_at = 1e18  # keep cached
    cli._metrics = cli._parse_metrics(
        {
            "models": [
                {"id": "unconfigured/best", "sla": {"d1": {"uptime": 100.0}, "d7": {"uptime": 100.0}}, "days": [{"uptime": 100.0}]},
                {"id": "z-ai/glm-5.3-flash", "sla": {"d1": {"uptime": 2.7}, "d7": {"uptime": 12.5}}, "days": [{"uptime": 1.6}]},
                {"id": "qwen/qwen4-35b-a3b", "sla": {"d1": {"uptime": 81.9}, "d7": {"uptime": 89.5}}, "days": [{"uptime": 77.9}]},
                {"id": "minimaxai/minimax-m3.1-flash", "sla": {"d1": {"uptime": 70.0}, "d7": {"uptime": 50.0}}, "days": [{"uptime": 72.0}]},
                {"id": "moonshotai/kimi-k3.1-pro", "sla": {"d1": {"uptime": 0.0}, "d7": {"uptime": 4.7}}, "days": [{"uptime": 0.0}]},
            ]
        }
    )
    allowed = ("z-ai/glm-5.3-flash", "qwen/qwen4-35b-a3b", "minimaxai/minimax-m3.1-flash", "moonshotai/kimi-k3.1-pro")
    ranked = cli.rank_models(allowed)
    # Never includes unconfigured models even if 100% uptime
    assert [m for m, _ in ranked] == [
        "qwen/qwen4-35b-a3b",
        "minimaxai/minimax-m3.1-flash",
        "z-ai/glm-5.3-flash",
        "moonshotai/kimi-k3.1-pro",
    ]
    # Rotates ONLY among healthy models within 20 pts of the best (excludes 2.7% & 0%)
    assert cli.healthy_candidates(allowed) == ["qwen/qwen4-35b-a3b", "minimaxai/minimax-m3.1-flash"]

    # If all models are degraded (< 40%), pick strictly the single highest-uptime model
    cli._metrics["qwen/qwen4-35b-a3b"] = (15.0, 15.0, 20.0)
    cli._metrics["minimaxai/minimax-m3.1-flash"] = (5.0, 5.0, 10.0)
    assert cli.healthy_candidates(allowed) == ["qwen/qwen4-35b-a3b"]


def test_merge_provider_stats_and_consolidate_and_reopen() -> None:
    a = [{"provider": "ifm", "model": "k2", "saved": 5, "skipped": 0, "failed": 1, "prompt_tokens": 100, "completion_tokens": 50}]
    b = [
        {"provider": "ifm", "model": "k2", "saved": 3, "skipped": 1, "failed": 0, "prompt_tokens": 80, "completion_tokens": 40, "exhausted": True},
        {"provider": "vaaya", "model": "ds", "saved": 2, "skipped": 0, "failed": 0, "prompt_tokens": 60, "completion_tokens": 20},
    ]
    merged = merge_provider_stats(a, b)
    assert [m["provider"] for m in merged] == ["ifm", "vaaya"]
    assert merged[0]["saved"] == 8
    assert merged[0]["skipped"] == 1
    assert merged[0]["failed"] == 1
    assert merged[0]["prompt_tokens"] == 180
    assert merged[0]["exhausted"] is True

    load_dotenv()
    dsn = os.getenv("DATABASE_URL")
    if not dsn:
        pytest.skip("DATABASE_URL not configured")

    key = "pytest:consolidate_test"
    with AIDataStore(dsn) as store:
        ids_created: list[int] = []
        try:
            j1 = store.enqueue_job(job_key=key, mode="ids", instructor_ids=[17322], concurrency=1)
            ids_created.append(int(j1["id"]))
            store.update_job_progress(
                int(j1["id"]),
                progress_done=2, progress_total=10, saved_count=2, skipped_count=0, failed_count=0,
                prompt_tokens=100, completion_tokens=50, fallback_count=1,
            )
            store.finalize_job(int(j1["id"]), status="stopped")

            j2 = store.enqueue_job(job_key=key, mode="ids", instructor_ids=[17322], concurrency=1)
            ids_created.append(int(j2["id"]))
            store.update_job_progress(
                int(j2["id"]),
                progress_done=3, progress_total=8, saved_count=3, skipped_count=0, failed_count=0,
                prompt_tokens=150, completion_tokens=75, fallback_count=2,
            )
            store.finalize_job(int(j2["id"]), status="paused")

            survivor = store.consolidate_job_key(key)
            assert survivor is not None
            assert int(survivor["id"]) == int(j2["id"])
            assert survivor["saved_count"] == 5
            assert survivor["prompt_tokens"] == 250
            assert survivor["completion_tokens"] == 125
            assert survivor["fallback_count"] == 3

            # Reopening keeps the exact same row ID (no duplicates!)
            reopened = store.reopen_job(int(survivor["id"]), concurrency=2)
            assert int(reopened["id"]) == int(survivor["id"])
            assert reopened["status"] == "queued"
            assert reopened["concurrency"] == 2
            assert reopened["metadata"]["history_offset"]["saved"] == 5
        finally:
            with psycopg.connect(dsn) as conn:
                with conn.cursor() as cur:
                    cur.execute("DELETE FROM ops.aidata_jobs WHERE job_key = %s", (key,))
                conn.commit()
