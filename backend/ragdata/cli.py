"""CLI for `ragdata` — start/stop/status/sync the Gemini Embedding 2 indexing daemon."""

from __future__ import annotations

import argparse
from datetime import datetime
import json
import os
import signal
import subprocess
import sys
import time

from dotenv import load_dotenv
import psycopg

from ragdata.paths import LOG_PATH, PID_PATH, PROJECT_ROOT, STATE_PATH, STOP_FLAG_PATH, ensure_dirs
from ragdata.worker import run_worker, sync_queue


def _is_running() -> int | None:
    if not PID_PATH.exists():
        return None
    try:
        pid = int(PID_PATH.read_text(encoding="utf-8").strip())
        os.kill(pid, 0)
        return pid
    except Exception:
        return None


def _progress_bar(done: int, total: int, width: int = 24) -> str:
    if total <= 0:
        return "░" * width
    filled = int(round((done / total) * width))
    filled = max(0, min(width, filled))
    return "█" * filled + "░" * (width - filled)


def _render_status() -> tuple[str, bool]:
    load_dotenv(PROJECT_ROOT / ".env")
    pid = _is_running()
    state = {}
    if STATE_PATH.exists():
        try:
            state = json.loads(STATE_PATH.read_text(encoding="utf-8"))
        except Exception:
            pass

    badge = f"RUNNING (pid={pid})" if pid else "STOPPED"
    lines: list[str] = [
        f"ragdata status | Daemon: {badge} | Model: {state.get('model', '@cf/qwen/qwen3-embedding-0.6b')}",
        "─" * 70,
    ]
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT source_type,
                       count(*) FILTER (WHERE status = 'done') AS done,
                       count(*) FILTER (WHERE status != 'done') AS remaining,
                       count(*) AS total
                FROM ops.ragdata_jobs
                GROUP BY source_type
                ORDER BY source_type
            """)
            rows = cur.fetchall()
            cur.execute("SELECT count(*) FROM ai.rag_documents")
            vec_count = cur.fetchone()[0]

    tot_done = sum(r[1] for r in rows)
    tot_rem = sum(r[2] for r in rows)
    tot_all = sum(r[3] for r in rows)
    pct = (100.0 * tot_done / tot_all) if tot_all else 0.0

    for stype, done, remaining, total in rows:
        p = (100.0 * done / total) if total else 0.0
        bar = _progress_bar(done, total, 14)
        lines.append(f"  {stype:<19} {bar} {done:>5}/{total:<5} ({p:5.1f}%) | pend={remaining}")

    lines.append("─" * 70)
    total_bar = _progress_bar(tot_done, tot_all, 22)
    lines.append(f"  TOTAL {total_bar} {tot_done}/{tot_all} ({pct:.1f}%) | vectors={vec_count}")
    if state:
        lines.append(
            f"  QUOTA: reqs={state.get('daily_reqs', 0)}/{state.get('rpd_limit', 50000)} "
            f"| tok={state.get('daily_tokens', 0):,} "
            f"| rpm={state.get('rpm_current', 0)}/{state.get('rpm_limit', 1000)} "
            f"| tpm={state.get('tpm_current', 0):,}/{state.get('tpm_limit', 1000000):,}"
        )
        rate = state.get("docs_per_sec") or 0
        if rate > 0 and tot_rem > 0:
            eta_min = (tot_rem / rate) / 60.0
            lines.append(f"  SPEED: {rate:.2f} docs/s | ETA: ~{eta_min:.1f} min")
    is_done = tot_all > 0 and tot_rem == 0
    return "\n".join(lines), is_done


def _cmd_status(watch: bool = False, interval: float = 2.0) -> int:
    if not watch:
        text, _ = _render_status()
        print(text)
        return 0
    try:
        while True:
            text, is_done = _render_status()
            now_str = datetime.now().strftime("%H:%M:%S")
            sys.stdout.write("\033[2J\033[H")
            sys.stdout.write(f"{text}\n  [Live cada {interval:.0f}s · actualizado {now_str} · Ctrl+C para salir]\n")
            sys.stdout.flush()
            if is_done:
                print("  100% completado.")
                return 0
            time.sleep(max(0.5, interval))
    except KeyboardInterrupt:
        return 0


def _cmd_start() -> int:
    ensure_dirs()
    existing = _is_running()
    if existing:
        print(f"ragdata daemon already running (pid={existing})")
        return _cmd_status()
    STOP_FLAG_PATH.unlink(missing_ok=True)
    log_f = LOG_PATH.open("a", encoding="utf-8")
    proc = subprocess.Popen(
        [sys.executable, "-m", "ragdata", "run"],
        cwd=str(PROJECT_ROOT),
        stdout=log_f,
        stderr=log_f,
        start_new_session=True,
    )
    PID_PATH.write_text(str(proc.pid), encoding="utf-8")
    print(f"Started ragdata daemon (pid={proc.pid}). Logs: {LOG_PATH}")
    return 0


def _cmd_stop() -> int:
    ensure_dirs()
    STOP_FLAG_PATH.write_text("stop", encoding="utf-8")
    pid = _is_running()
    if pid:
        try:
            os.kill(pid, signal.SIGTERM)
        except Exception:
            pass
        PID_PATH.unlink(missing_ok=True)
        print(f"Sent stop signal to ragdata daemon (pid={pid}).")
    else:
        print("ragdata daemon is not running.")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="ragdata", description="Manage Cuadrix pgvector RAG indexing daemon.")
    sub = parser.add_subparsers(dest="cmd")
    for name in ("s", "status"):
        p_s = sub.add_parser(name, help="Show ragdata progress & quota status")
        p_s.add_argument("-w", "--watch", action="store_true", help="Watch live status")
        p_s.add_argument("--interval", type=float, default=2.0, help="Refresh interval in seconds")
    sub.add_parser("sync", help="Enqueue new/changed RAG documents without starting worker")
    sub.add_parser("start", help="Start background ragdata daemon")
    sub.add_parser("stop", help="Stop background ragdata daemon")
    sub.add_parser("run", help="Run ragdata worker in foreground")
    args = parser.parse_args(argv)
    cmd = args.cmd or "status"

    if cmd in ("s", "status"):
        return _cmd_status(watch=bool(getattr(args, "watch", False)), interval=float(getattr(args, "interval", 2.0)))
    if cmd == "sync":
        load_dotenv(PROJECT_ROOT / ".env")
        print("Synced:", sync_queue(os.environ["DATABASE_URL"]))
        return _cmd_status()
    if cmd == "start":
        return _cmd_start()
    if cmd == "stop":
        return _cmd_stop()
    if cmd == "run":
        return run_worker()
    return _cmd_status()


if __name__ == "__main__":
    raise SystemExit(main())
