#!/usr/bin/env python3
"""Single-letter CLI manager (`cdata`) for Cuadria background scraping daemon.

Commands:
  cdata h                   Help
  cdata u                   Up (start background daemon)
  cdata d [--drain-queue]   Down (graceful drain stop)
  cdata f [task]            Force down (stop daemon or halt one task)
  cdata s [task] [-w]       Status (Rich dashboard, detail view, live watch)
  cdata n <tasks...>        New (start parallel, --seq / a+b+c chain, or --after)
  cdata p <task>            Pause (cooperative clean pause)
  cdata r <task> [--fresh]  Reboot (resume by default, or --fresh restart)
  cdata t                   Tasks (list all ordered tasks & descriptions)
"""

from __future__ import annotations

import os
import subprocess
import sys
import time
from typing import Any

from rich.console import Console
from rich.live import Live

from .ipc import IPCError, send_request
from .paths import DAEMON_LOG, PID_FILE, PROJECT_ROOT, SOCKET_PATH, ensure_runtime_dirs
from .store import TaskStore
from .tasks import FULL_PIPELINE_KEYS, resolve_task
from .ui import (
    build_status_renderable,
    render_db_info,
    render_help,
    render_task_catalog,
    render_task_detail,
)

PYTHON_BIN = str(PROJECT_ROOT / ".venv" / "bin" / "python")


def _ping_daemon() -> dict[str, Any] | None:
    try:
        return send_request(SOCKET_PATH, {"cmd": "ping"}, timeout=2.0)
    except IPCError:
        return None


def _cmd_up(console: Console) -> int:
    ensure_runtime_dirs()
    ping = _ping_daemon()
    if ping and ping.get("ok"):
        console.print(
            f"[green]cdata daemon is already running[/green] "
            f"(pid={ping['pid']}, status={ping['status']}, active={ping['active_workers']})"
        )
        return 0

    # Clean stale socket/PID files before starting
    for path in (SOCKET_PATH, PID_FILE):
        if path.exists():
            try:
                path.unlink()
            except OSError:
                pass

    env = dict(os.environ)
    env["PYTHONPATH"] = str(PROJECT_ROOT)
    log_f = open(DAEMON_LOG, "ab", buffering=0)
    subprocess.Popen(
        [PYTHON_BIN, "-m", "cdata.daemon"],
        cwd=str(PROJECT_ROOT),
        env=env,
        stdout=log_f,
        stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
        start_new_session=True,
    )
    log_f.close()

    for _ in range(30):
        time.sleep(0.15)
        ping = _ping_daemon()
        if ping and ping.get("ok"):
            console.print(
                f"[bold bright_green]● cdata daemon started[/bold bright_green] "
                f"(pid={ping['pid']}, socket={SOCKET_PATH})"
            )
            return 0

    console.print(f"[bold red]✖ Failed to start daemon.[/bold red] Check log: {DAEMON_LOG}")
    return 1


def _cmd_down(console: Console, args: list[str]) -> int:
    drain_queue = "--drain-queue" in args
    no_wait = "--no-wait" in args
    try:
        resp = send_request(SOCKET_PATH, {"cmd": "down", "drain_queue": drain_queue})
    except IPCError as exc:
        console.print(f"[yellow]{exc}[/yellow]")
        return 0

    if not resp.get("ok"):
        console.print(f"[red]{resp.get('error', 'Failed to stop daemon')}[/red]")
        return 1

    active = resp.get("active_workers", 0)
    paused_q = resp.get("queued_paused", 0)
    console.print(
        f"[yellow]◐ Daemon entering graceful drain[/yellow] "
        f"(active={active}, queued_paused={paused_q})"
    )
    if no_wait or active == 0:
        for _ in range(15):
            if not _ping_daemon():
                console.print("[bold green]✔ cdata daemon stopped cleanly.[/bold green]")
                return 0
            time.sleep(0.15)
        return 0

    console.print("[dim]Waiting for active downloads to finish... (Ctrl+C stops waiting; 'cdata f' forces stop)[/dim]")
    try:
        while True:
            ping = _ping_daemon()
            if not ping:
                console.print("[bold green]✔ cdata daemon stopped cleanly.[/bold green]")
                return 0
            time.sleep(0.5)
    except KeyboardInterrupt:
        console.print("\n[dim]Detached from drain wait. Daemon continues draining in background.[/dim]")
        return 0


def _cmd_force(console: Console, args: list[str]) -> int:
    # `cdata f <task>` halts one task; `cdata f` force-stops the daemon safely
    if args:
        task_name = args[0]
        try:
            resp = send_request(SOCKET_PATH, {"cmd": "stop_task", "task": task_name}, timeout=10.0)
        except IPCError as exc:
            console.print(f"[red]{exc}[/red]")
            return 1
        if not resp.get("ok"):
            console.print(f"[red]{resp.get('error')}[/red]")
            return 1
        console.print(f"[bold red]■ Halted task[/bold red] [bold]{resp['task']}[/bold] (#{resp['id']})")
        return 0

    ping = _ping_daemon()
    if not ping:
        console.print("[dim]cdata daemon is not running.[/dim]")
        return 0

    try:
        resp = send_request(SOCKET_PATH, {"cmd": "force_down"}, timeout=15.0)
    except IPCError as exc:
        console.print(f"[yellow]{exc}[/yellow]")
        return 1

    console.print(
        f"[bold red]■ cdata daemon force-stopped safely[/bold red] "
        f"(workers_stopped={resp.get('workers_stopped', 0)}, queued_paused={resp.get('queued_paused', 0)})"
    )
    return 0


def _cmd_status(console: Console, args: list[str]) -> int:
    watch = False
    target: str | None = None
    for a in args:
        if a in ("-w", "--watch"):
            watch = True
        elif not a.startswith("-"):
            target = a

    store = TaskStore()
    if target:
        try:
            spec = resolve_task(target)
        except KeyError as exc:
            console.print(f"[red]{exc}[/red]")
            return 1
        if watch:
            try:
                with Live(console=console, refresh_per_second=1, screen=False):
                    while True:
                        console.clear()
                        render_task_detail(console, spec, store.get_latest_task_for_key(spec.key))
                        time.sleep(1.0)
            except KeyboardInterrupt:
                return 0
        render_task_detail(console, spec, store.get_latest_task_for_key(spec.key))
        return 0

    if watch:
        try:
            with Live(
                build_status_renderable(
                    store.get_daemon_state(),
                    _ping_daemon(),
                    store.get_active_tasks(),
                    store.get_recent_tasks_by_key(),
                ),
                console=console,
                refresh_per_second=2,
            ) as live:
                while True:
                    time.sleep(1.0)
                    live.update(
                        build_status_renderable(
                            store.get_daemon_state(),
                            _ping_daemon(),
                            store.get_active_tasks(),
                            store.get_recent_tasks_by_key(),
                        )
                    )
        except KeyboardInterrupt:
            return 0

    renderable = build_status_renderable(
        store.get_daemon_state(),
        _ping_daemon(),
        store.get_active_tasks(),
        store.get_recent_tasks_by_key(),
    )
    console.print(renderable)
    return 0


def _parse_new_args(args: list[str]) -> tuple[list[str], bool, str | None, bool, int | None]:
    tasks: list[str] = []
    seq = False
    after: str | None = None
    fresh = False
    limit: int | None = None

    i = 0
    while i < len(args):
        tok = args[i]
        if tok in ("--seq", "-q"):
            seq = True
        elif tok == "--fresh":
            fresh = True
        elif tok == "--after" and i + 1 < len(args):
            after = args[i + 1]
            i += 1
        elif tok == "--limit" and i + 1 < len(args):
            limit = int(args[i + 1])
            i += 1
        elif tok.startswith("--limit="):
            limit = int(tok.split("=", 1)[1])
        elif tok.startswith("--after="):
            after = tok.split("=", 1)[1]
        elif "+" in tok and not tok.startswith("-"):
            seq = True
            tasks.extend(p.strip() for p in tok.split("+") if p.strip())
        elif not tok.startswith("-"):
            tasks.append(tok)
        else:
            raise ValueError(f"Unknown option: {tok}")
        i += 1

    return tasks, seq, after, fresh, limit


def _cmd_new(console: Console, args: list[str]) -> int:
    test_mode = "--test" in args
    filtered_args = [a for a in args if a != "--test"]
    try:
        tasks, seq, after, fresh, limit = _parse_new_args(filtered_args)
    except ValueError as exc:
        console.print(f"[red]{exc}[/red]")
        return 1

    if not tasks:
        console.print("[red]Usage: cdata n [--seq] <task...|all> [--after <dep>] [--test] [--limit N] [--fresh][/red]")
        return 1

    if len(tasks) == 1 and tasks[0].lower() == "all":
        tasks = list(FULL_PIPELINE_KEYS)
        seq = True
    if test_mode and limit is None:
        limit = 2

    try:
        resp = send_request(
            SOCKET_PATH,
            {
                "cmd": "enqueue",
                "tasks": tasks,
                "seq": seq,
                "after": after,
                "fresh": fresh,
                "limit": limit,
                "test": test_mode,
            },
        )
    except IPCError as exc:
        console.print(f"[red]{exc}[/red]")
        return 1

    enqueued = resp.get("enqueued") or []
    already = resp.get("already_started") or []

    for item in enqueued:
        dep_note = f" [dim](queued after #{item['depends_on_id']})[/dim]" if item.get("depends_on_id") else ""
        console.print(
            f"[bold bright_green]✔ Started/Queued[/bold bright_green] "
            f"[cyan]Step {item['step']}[/cyan] [bold]{item['task']}[/bold] (#{item['id']}){dep_note}"
        )
    for item in already:
        console.print(f"[yellow]⚠ {item['reason']}[/yellow]")

    if not enqueued and not already:
        console.print(f"[red]{resp.get('error', 'Failed to enqueue task(s)')}[/red]")
        return 1
    if not enqueued and already:
        return 2
    return 0


def _cmd_pause(console: Console, args: list[str]) -> int:
    if not args:
        console.print("[red]Usage: cdata p <task>[/red]")
        return 1
    try:
        resp = send_request(SOCKET_PATH, {"cmd": "pause", "task": args[0]})
    except IPCError as exc:
        console.print(f"[red]{exc}[/red]")
        return 1
    if not resp.get("ok"):
        console.print(f"[red]{resp.get('error')}[/red]")
        return 1
    console.print(
        f"[bold yellow]⏸ Task {resp['state']}:[/bold yellow] [bold]{resp['task']}[/bold] (#{resp['id']})"
    )
    return 0


def _cmd_reboot(console: Console, args: list[str]) -> int:
    fresh = "--fresh" in args
    limit: int | None = None
    positional: list[str] = []
    i = 0
    while i < len(args):
        tok = args[i]
        if tok == "--fresh":
            pass
        elif tok == "--limit" and i + 1 < len(args):
            limit = int(args[i + 1])
            i += 1
        elif tok.startswith("--limit="):
            limit = int(tok.split("=", 1)[1])
        elif not tok.startswith("-"):
            positional.append(tok)
        i += 1

    if not positional:
        console.print("[red]Usage: cdata r <task> [--fresh] [--limit N][/red]")
        return 1

    try:
        resp = send_request(
            SOCKET_PATH,
            {"cmd": "reboot", "task": positional[0], "fresh": fresh, "limit": limit},
        )
    except IPCError as exc:
        console.print(f"[red]{exc}[/red]")
        return 1
    if not resp.get("ok"):
        console.print(f"[red]{resp.get('error')}[/red]")
        return 1
    mode = "fresh restart" if fresh else "resume"
    console.print(
        f"[bold cyan]↻ Rebooting[/bold cyan] [bold]{resp['task']}[/bold] "
        f"({mode}, state={resp['state']})"
    )
    return 0


def main(argv: list[str] | None = None) -> int:
    console = Console()
    args = list(sys.argv[1:] if argv is None else argv)
    if not args or args[0] in ("h", "-h", "--help", "help"):
        render_help(console)
        return 0

    cmd, rest = args[0], args[1:]

    if cmd == "u":
        return _cmd_up(console)
    if cmd == "d":
        return _cmd_down(console, rest)
    if cmd == "f":
        return _cmd_force(console, rest)
    if cmd == "s":
        return _cmd_status(console, rest)
    if cmd == "n":
        return _cmd_new(console, rest)
    if cmd == "p":
        return _cmd_pause(console, rest)
    if cmd == "r":
        return _cmd_reboot(console, rest)
    if cmd == "t":
        render_task_catalog(console)
        return 0
    if cmd == "i":
        render_db_info(console, TaskStore().get_db_info())
        return 0

    console.print(f"[red]Unknown command '{cmd}'. Run 'cdata h' for help.[/red]")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
