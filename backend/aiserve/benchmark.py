"""Independent latency benchmark daemon for aiserve (every 8 hours).

Uses Bifrost `BIFROST_RAG_VIRTUAL_KEY` (profile separate from `aidata`) so
analytics, spending, and provider priority ordering stay completely isolated
while sharing global provider API keys in Bifrost.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import logging
import os
import signal
import subprocess
import sys
import time
from typing import Any

from dotenv import load_dotenv
import httpx

from aiserve.config import (
    AISERVE_DIR,
    BENCH_PATH,
    DAEMON_LOG_PATH,
    DAEMON_PID_PATH,
    DAEMON_STOP_PATH,
    PROJECT_ROOT,
    get_provider_model,
    load_config,
    save_config,
)

logger = logging.getLogger("aiserve.benchmark")

BENCH_INTERVAL_SECONDS = 8 * 3600  # 8 hours
_PROBE_TIMEOUT_SECONDS = 8.0
_LOWEST_THINKING_EFFORT: dict[str, str] = {
    "ifm": "minimal",
    "nvidia-nim": "none",
    "gemini": "none",
    "orcarouter": "minimal",
    "tokenrouter": "minimal",
    "groq": "low",
    "vaaya": "none",
    "radeon": "minimal",
    "gonkabroker": "minimal",
}


def load_bench_report() -> dict[str, Any]:
    if not BENCH_PATH.exists():
        return {}
    try:
        data = json.loads(BENCH_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_bench_report(report: dict[str, Any]) -> None:
    AISERVE_DIR.mkdir(parents=True, exist_ok=True)
    BENCH_PATH.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


def _probe_provider(
    client: httpx.Client,
    base_url: str,
    headers: dict[str, str],
    provider: str,
) -> dict[str, Any]:
    model = get_provider_model(provider)
    payload: dict[str, Any] = {
        "model": model,
        "messages": [
            {"role": "user", "content": "Responde solo: OK"},
        ],
        "temperature": 0,
        "max_tokens": 12,
    }
    effort = _LOWEST_THINKING_EFFORT.get(provider)
    if effort:
        payload["reasoning_effort"] = effort
    t0 = time.perf_counter()
    try:
        resp = client.post(
            f"{base_url}/v1/chat/completions",
            headers=headers,
            json=payload,
            timeout=_PROBE_TIMEOUT_SECONDS,
        )
        ms = round((time.perf_counter() - t0) * 1000)
        if resp.status_code == 200:
            data = resp.json()
            text = (
                ((data.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
            ).strip()
            return {
                "provider": provider,
                "model": model,
                "ok": bool(text),
                "latency_ms": ms,
                "status": 200,
                "error": None if text else "empty_reply",
            }
        return {
            "provider": provider,
            "model": model,
            "ok": False,
            "latency_ms": ms,
            "status": resp.status_code,
            "error": resp.text[:140],
        }
    except Exception as exc:
        ms = round((time.perf_counter() - t0) * 1000)
        return {
            "provider": provider,
            "model": model,
            "ok": False,
            "latency_ms": ms,
            "status": 0,
            "error": str(exc)[:140],
        }


def run_benchmark(update_priority: bool = True) -> dict[str, Any]:
    """Benchmark all enabled aiserve providers via `BIFROST_RAG_VIRTUAL_KEY` and sort fastest-first."""
    load_dotenv(PROJECT_ROOT / ".env")
    cfg = load_config()
    base_url = (os.getenv("BIFROST_BASE_URL") or "http://127.0.0.1:8080").rstrip("/")
    vk = os.getenv("BIFROST_RAG_VIRTUAL_KEY") or os.getenv("BIFROST_VIRTUAL_KEY") or ""
    api_key = os.getenv("BIFROST_API_KEY") or ""

    headers: dict[str, str] = {"Content-Type": "application/json"}
    if vk:
        headers["x-bf-vk"] = vk
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    results: list[dict[str, Any]] = []
    with httpx.Client(timeout=_PROBE_TIMEOUT_SECONDS) as client:
        for provider in cfg.enabled_providers:
            res = _probe_provider(client, base_url, headers, provider)
            results.append(res)

    ok_sorted = sorted(
        [r for r in results if r["ok"]],
        key=lambda r: r["latency_ms"],
    )
    fail_sorted = [r for r in results if not r["ok"]]
    ordered = ok_sorted + fail_sorted

    fastest = ok_sorted[0]["provider"] if ok_sorted else None
    if update_priority and ok_sorted:
        new_order = [r["provider"] for r in ok_sorted]
        for p in cfg.priority_order:
            if p not in new_order:
                new_order.append(p)
        cfg.priority_order = new_order
        save_config(cfg)

    report = {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "interval_seconds": BENCH_INTERVAL_SECONDS,
        "fastest": fastest,
        "results": ordered,
    }
    save_bench_report(report)
    return report


def is_daemon_running() -> int | None:
    if not DAEMON_PID_PATH.exists():
        return None
    try:
        pid = int(DAEMON_PID_PATH.read_text(encoding="utf-8").strip())
        os.kill(pid, 0)
        return pid
    except Exception:
        return None


def start_daemon() -> int | None:
    AISERVE_DIR.mkdir(parents=True, exist_ok=True)
    existing = is_daemon_running()
    if existing:
        return existing
    DAEMON_STOP_PATH.unlink(missing_ok=True)
    log_f = DAEMON_LOG_PATH.open("a", encoding="utf-8")
    proc = subprocess.Popen(
        [sys.executable, "-m", "aiserve", "daemon", "run"],
        cwd=str(PROJECT_ROOT),
        stdout=log_f,
        stderr=log_f,
        start_new_session=True,
    )
    DAEMON_PID_PATH.write_text(str(proc.pid), encoding="utf-8")
    return proc.pid


def stop_daemon() -> bool:
    AISERVE_DIR.mkdir(parents=True, exist_ok=True)
    DAEMON_STOP_PATH.write_text("stop", encoding="utf-8")
    pid = is_daemon_running()
    if pid:
        try:
            os.kill(pid, signal.SIGTERM)
        except Exception:
            pass
        DAEMON_PID_PATH.unlink(missing_ok=True)
        return True
    DAEMON_PID_PATH.unlink(missing_ok=True)
    return False


def run_daemon_loop() -> int:
    AISERVE_DIR.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
        handlers=[logging.FileHandler(DAEMON_LOG_PATH, encoding="utf-8")],
    )
    DAEMON_STOP_PATH.unlink(missing_ok=True)
    logger.info("aiserve 8h benchmark daemon started (interval=%ds)", BENCH_INTERVAL_SECONDS)

    while not DAEMON_STOP_PATH.exists():
        try:
            report = run_benchmark(update_priority=True)
            summary = ", ".join(
                f"{r['provider']}:{r['latency_ms']}ms" if r["ok"] else f"{r['provider']}:ERR({r['status']})"
                for r in report.get("results", [])
            )
            logger.info("Benchmark complete | fastest=%s | %s", report.get("fastest"), summary)
        except Exception as exc:
            logger.warning("Benchmark error: %s", exc)

        # Sleep in small chunks so stop signal responds quickly
        slept = 0
        while slept < BENCH_INTERVAL_SECONDS and not DAEMON_STOP_PATH.exists():
            time.sleep(min(15, BENCH_INTERVAL_SECONDS - slept))
            slept += 15

    logger.info("aiserve benchmark daemon stopped cleanly.")
    return 0
