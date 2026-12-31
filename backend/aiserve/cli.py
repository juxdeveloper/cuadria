"""CLI wrapper `aiserve` — independent Bifrost profile & 8h benchmark daemon for Cuadrix RAG."""

from __future__ import annotations

import argparse
import os
import sys
import time

from dotenv import load_dotenv
import httpx

from aiserve.benchmark import (
    is_daemon_running,
    load_bench_report,
    run_benchmark,
    run_daemon_loop,
    start_daemon,
    stop_daemon,
)
from aiserve.config import (
    DAEMON_LOG_PATH,
    PROJECT_ROOT,
    AIServeConfig,
    get_provider_model,
    load_config,
    normalize_provider,
    save_config,
)
from aiserve.rag import call_bifrost_rag


def _check_bifrost_reachable() -> bool:
    load_dotenv(PROJECT_ROOT / ".env")
    base_url = (os.getenv("BIFROST_BASE_URL") or "http://127.0.0.1:8080").rstrip("/")
    try:
        r = httpx.get(f"{base_url}/v1/models", timeout=2.0)
        return r.status_code < 500
    except Exception:
        return False


def _print_status(cfg: AIServeConfig) -> int:
    enabled = set(cfg.enabled_providers)
    bifrost_ok = _check_bifrost_reachable()
    bench = load_bench_report()
    bench_map = {r["provider"]: r for r in bench.get("results", []) if isinstance(r, dict)}
    daemon_pid = is_daemon_running()

    status_badge = "OK" if bifrost_ok else "OFFLINE"
    daemon_badge = f"RUN({daemon_pid})" if daemon_pid else "STOP"
    fastest = bench.get("fastest") or "—"
    print(
        f"aiserve status | Bifrost: {status_badge} | {len(enabled)} ON | "
        f"Daemon(8h): {daemon_badge} | Fastest: {fastest}"
    )
    if bench.get("updated_at"):
        print(f"Last bench: {bench['updated_at']}")
    print("─" * 78)
    print(f"{'P':>2}  {'St':<4} {'Provider':<14} {'Model':<32} {'Latency':<10} {'Bench'}")
    print("─" * 78)

    prio = 1
    for p in cfg.priority_order:
        is_on = p in enabled
        p_label = str(prio) if is_on else "·"
        if is_on:
            prio += 1
        st_label = "ON" if is_on else "OFF"
        model = get_provider_model(p).split("/", 1)[-1]
        br = bench_map.get(p)
        if br is None:
            lat = "—"
            bflag = "—"
        elif br.get("ok"):
            lat = f"{br['latency_ms']}ms"
            bflag = "OK"
        else:
            lat = f"{br.get('latency_ms', 0)}ms"
            bflag = f"ERR({br.get('status', '?')})"
        print(f"{p_label:>2}  {st_label:<4} {p:<14} {model[:32]:<32} {lat:<10} {bflag}")
    print("─" * 78)
    return 0


def _print_bench_report(report: dict) -> None:
    print(f"Benchmark done | Fastest: {report.get('fastest') or '—'}")
    for r in report.get("results", []):
        if r.get("ok"):
            print(f"  OK   {r['provider']:<14} {r['latency_ms']:>5}ms  ({r['model']})")
        else:
            print(f"  ERR  {r['provider']:<14} {r['latency_ms']:>5}ms  status={r.get('status')} {str(r.get('error') or '')[:60]}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="aiserve",
        description="Manage independent aiserve profile & 8h benchmark daemon for live Cuadrix RAG.",
    )
    sub = parser.add_subparsers(dest="cmd")

    sub.add_parser("s", help="Show provider status")
    sub.add_parser("status", help="Show provider status")

    p_on = sub.add_parser("on", help="Enable provider(s) in aiserve profile")
    p_on.add_argument("providers", nargs="+")

    p_off = sub.add_parser("off", help="Disable provider(s) in aiserve profile")
    p_off.add_argument("providers", nargs="+")

    p_prio = sub.add_parser("priority", help="Set provider priority order in aiserve profile")
    p_prio.add_argument("providers", nargs="+")

    sub.add_parser("bench", help="Benchmark enabled providers now & reorder fastest-first")

    p_daemon = sub.add_parser("daemon", help="Manage 8-hour latency benchmark daemon")
    p_daemon.add_argument("action", choices=["start", "stop", "status", "run"])

    sub.add_parser("test", help="Send a minimal live RAG ping through Bifrost")

    args = parser.parse_args(argv)
    cfg = load_config()
    cmd = args.cmd or "status"

    if cmd in ("s", "status"):
        return _print_status(cfg)

    if cmd == "on":
        targets = [normalize_provider(p) for p in args.providers]
        for t in targets:
            if t not in cfg.enabled_providers:
                cfg.enabled_providers.append(t)
            if t not in cfg.priority_order:
                cfg.priority_order.append(t)
        save_config(cfg)
        print(f"ON (aiserve): {', '.join(targets)}")
        return _print_status(cfg)

    if cmd == "off":
        targets = {normalize_provider(p) for p in args.providers}
        cfg.enabled_providers = [p for p in cfg.enabled_providers if p not in targets]
        save_config(cfg)
        print(f"OFF (aiserve): {', '.join(sorted(targets))}")
        return _print_status(cfg)

    if cmd == "priority":
        ordered = [normalize_provider(p) for p in args.providers]
        for p in cfg.priority_order:
            if p not in ordered:
                ordered.append(p)
        cfg.priority_order = ordered
        save_config(cfg)
        print(f"Priority (aiserve): {', '.join(ordered)}")
        return _print_status(cfg)

    if cmd == "bench":
        report = run_benchmark(update_priority=True)
        _print_bench_report(report)
        return _print_status(load_config())

    if cmd == "daemon":
        action = args.action
        if action == "start":
            pid = start_daemon()
            print(f"aiserve 8h daemon running (pid={pid}). Log: {DAEMON_LOG_PATH}")
            return 0
        if action == "stop":
            stopped = stop_daemon()
            print("aiserve daemon stopped." if stopped else "aiserve daemon was not running.")
            return 0
        if action == "status":
            pid = is_daemon_running()
            print(f"aiserve daemon: {'RUNNING (pid=' + str(pid) + ')' if pid else 'STOPPED'}")
            return 0
        if action == "run":
            return run_daemon_loop()

    if cmd == "test":
        t0 = time.perf_counter()
        res = call_bifrost_rag(
            message="Responde solo con: OK Cuadrix activo.",
            context={"schoolSlug": "fingenieria"},
        )
        ms = (time.perf_counter() - t0) * 1000
        print(f"[{res['provider']} / {res['model']}] ({ms:.0f}ms)")
        print(res["reply"])
        return 0

    return _print_status(cfg)


if __name__ == "__main__":
    raise SystemExit(main())
