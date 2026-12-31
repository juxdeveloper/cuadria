"""Single-letter CLI command parser for `aidata` (mirrors `cdata`)."""

from __future__ import annotations

import argparse
import os
import sys
import time

from rich.console import Console
from rich.live import Live

from aidata.bifrost_admin import BifrostAdmin
from aidata.daemon import _pid_alive, start_daemon_background
from aidata.ipc import IPCError, send_request
from aidata.paths import SOCKET_PATH
from aidata.store import AIDataStore
from aidata.ui import (
    build_dashboard_renderable,
    render_help,
    render_job_detail,
    render_overview,
    render_providers_table,
)
from cuadria_ai.config import AISettings


def _load_router_safe(store: AIDataStore) -> tuple[dict | None, str | None]:
    try:
        return BifrostAdmin().get_status(store=store), None
    except Exception as exc:
        return None, str(exc)


def _cmd_u(console: Console) -> int:
    res = start_daemon_background()
    if not res.get("ok"):
        console.print(f"[red]Failed to start aidata daemon:[/red] {res.get('error')}")
        return 1
    if res.get("already_running"):
        console.print(f"[yellow]aidata daemon already running[/yellow] (pid={res['pid']})")
    else:
        console.print(f"[green]aidata daemon started[/green] (pid={res['pid']})")
    return 0


def _cmd_d(console: Console, argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="aidata d", add_help=False)
    p.add_argument("--drain-queue", action="store_true")
    args = p.parse_args(argv)
    try:
        resp = send_request(SOCKET_PATH, {"cmd": "shutdown", "drain_queue": args.drain_queue})
    except IPCError as exc:
        console.print(f"[red]{exc}[/red]")
        return 1
    if not resp.get("ok"):
        console.print(f"[red]{resp.get('error')}[/red]")
        return 1
    mode = "draining queue" if args.drain_queue else "stopping after active job"
    console.print(f"[yellow]aidata daemon {mode}.[/yellow]")
    return 0


def _cmd_f(console: Console, argv: list[str]) -> int:
    job_ref = argv[0] if argv else None
    try:
        if job_ref is None:
            resp = send_request(SOCKET_PATH, {"cmd": "force_shutdown"})
        else:
            resp = send_request(SOCKET_PATH, {"cmd": "force_stop_job", "job_ref": job_ref})
    except IPCError as exc:
        console.print(f"[red]{exc}[/red]")
        return 1
    if not resp.get("ok"):
        console.print(f"[red]{resp.get('error')}[/red]")
        return 1
    console.print(f"[green]Stopped.[/green] {resp}")
    return 0


def _cmd_s(console: Console, store: AIDataStore, argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="aidata s", add_help=False)
    p.add_argument("job_ref", nargs="?", default=None)
    p.add_argument("-w", "--watch", action="store_true")
    args = p.parse_args(argv)

    if args.job_ref and not args.watch:
        job = store.resolve_job(args.job_ref)
        if not job:
            console.print(f"[red]Job '{args.job_ref}' not found.[/red]")
            return 1
        render_job_detail(console, job)
        return 0

    def _frame():
        d_state = store.get_daemon_state()
        alive = _pid_alive(d_state.get("pid")) and SOCKET_PATH.exists()
        jobs = store.list_jobs(limit=10)
        rs, rerr = _load_router_safe(store)
        return build_dashboard_renderable(
            daemon_state=d_state,
            daemon_alive=alive,
            jobs=jobs,
            router_status=rs,
            router_error=rerr,
            term_width=console.size.width,
            provider_total_tokens=store.get_provider_total_tokens(),
        )

    if not args.watch:
        console.print(_frame())
        return 0

    try:
        with Live(_frame(), console=console, refresh_per_second=1) as live:
            while True:
                time.sleep(2.0)
                live.update(_frame())
    except KeyboardInterrupt:
        return 0


def _cmd_n(console: Console, store: AIDataStore, settings: AISettings, argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="aidata n", add_help=False)
    p.add_argument("targets", nargs="*")
    p.add_argument("--test", action="store_true")
    p.add_argument("--failed", action="store_true")
    p.add_argument("--limit", type=int, default=None)
    p.add_argument("--concurrency", type=int, default=2)
    p.add_argument("--min-reviews", type=int, default=1)
    p.add_argument("--max-reviews", type=int, default=settings.max_reviews)
    p.add_argument("--max-input-tokens", type=int, default=settings.max_input_tokens)
    p.add_argument("--school", default=None, help="Filter to a single UNAM institution slug (e.g. fingenieria).")
    p.add_argument("--model", default=None)
    p.add_argument("--force", action="store_true")
    args = p.parse_args(argv)

    limit = args.limit
    if args.test and limit is None:
        limit = 3

    if args.failed:
        failed_ids = store.list_failed_instructor_ids(limit=limit)
        if not failed_ids:
            console.print("[yellow]No failed professors pending retry.[/yellow]")
            return 0
        payload = {
            "cmd": "enqueue",
            "job_key": "failed",
            "mode": "failed",
            "instructor_ids": failed_ids,
            "min_reviews": 1,
            "limit_count": limit,
            "concurrency": args.concurrency,
            "max_reviews": args.max_reviews,
            "max_input_tokens": args.max_input_tokens,
            "model_override": args.model,
            "force": True,
        }
    elif not args.targets:
        console.print("[red]Usage: aidata n all [--test]  |  aidata n <ids...>  |  aidata n --failed[/red]")
        return 1
    elif len(args.targets) == 1 and args.targets[0].lower() == "all":
        school_slug = args.school.strip().lower() if args.school else None
        payload = {
            "cmd": "enqueue",
            "job_key": f"school:{school_slug}" if school_slug else "batch",
            "mode": "all",
            "min_reviews": args.min_reviews,
            "limit_count": limit,
            "concurrency": args.concurrency,
            "max_reviews": args.max_reviews,
            "max_input_tokens": args.max_input_tokens,
            "model_override": args.model,
            "force": args.force,
            "metadata": {"school": school_slug} if school_slug else {},
        }
    else:
        try:
            ids = [int(t) for t in args.targets]
        except ValueError:
            console.print("[red]Targets must be 'all' or numeric official.instructors.id values.[/red]")
            return 1
        job_key = f"id:{ids[0]}" if len(ids) == 1 else f"ids:{len(ids)}:{ids[0]}"
        payload = {
            "cmd": "enqueue",
            "job_key": job_key,
            "mode": "ids",
            "instructor_ids": ids,
            "min_reviews": 1,
            "limit_count": None,
            "concurrency": args.concurrency,
            "max_reviews": args.max_reviews,
            "max_input_tokens": args.max_input_tokens,
            "model_override": args.model,
            "force": args.force,
        }

    try:
        resp = send_request(SOCKET_PATH, payload)
    except IPCError as exc:
        console.print(f"[red]{exc}[/red]")
        return 1

    if not resp.get("ok"):
        console.print(f"[yellow]{resp.get('error')}[/yellow]")
        return 2 if resp.get("conflict") else 1

    job = resp["job"]
    console.print(
        f"[green]Queued job #{job['id']}[/green] key=[bold]{job['job_key']}[/bold] "
        f"mode={job['mode']} concurrency={job['concurrency']} limit={job['limit_count'] or 'all'}"
    )
    return 0


def _cmd_p(console: Console, argv: list[str]) -> int:
    job_ref = argv[0] if argv else None
    try:
        resp = send_request(SOCKET_PATH, {"cmd": "pause", "job_ref": job_ref})
    except IPCError as exc:
        console.print(f"[red]{exc}[/red]")
        return 1
    if not resp.get("ok"):
        console.print(f"[red]{resp.get('error')}[/red]")
        return 1
    console.print(f"[yellow]Job #{resp['job_id']} -> {resp['status']}.[/yellow]")
    return 0


def _cmd_r(console: Console, store: AIDataStore, settings: AISettings, argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="aidata r", add_help=False)
    p.add_argument("job_ref", nargs="?", default=None)
    p.add_argument("--force", action="store_true")
    p.add_argument("--concurrency", type=int, default=None)
    p.add_argument("--limit", type=int, default=None)
    p.add_argument("--min-reviews", type=int, default=None)
    p.add_argument("--max-input-tokens", type=int, default=None)
    p.add_argument("--model", default=None)
    args = p.parse_args(argv)

    prev = store.resolve_job(args.job_ref)
    if not prev:
        console.print("[red]No previous job found to resume.[/red]")
        return 1

    payload = {
        "cmd": "resume",
        "job_id": int(prev["id"]),
        "min_reviews": args.min_reviews,
        "limit_count": args.limit,
        "concurrency": args.concurrency,
        "max_input_tokens": args.max_input_tokens,
        "model_override": args.model,
        "force": True if args.force else None,
    }
    try:
        resp = send_request(SOCKET_PATH, payload)
    except IPCError as exc:
        console.print(f"[red]{exc}[/red]")
        return 1
    if not resp.get("ok"):
        console.print(f"[yellow]{resp.get('error')}[/yellow]")
        return 2 if resp.get("conflict") else 1

    job = resp["job"]
    console.print(f"[green]Resumed as job #{job['id']}[/green] key=[bold]{job['job_key']}[/bold]")
    return 0


def _cmd_m(console: Console, store: AIDataStore, argv: list[str]) -> int:
    admin = BifrostAdmin()
    try:
        if not argv or argv[0] in ("list", "ls", "show"):
            rs = admin.get_status(store=store)
            console.print(render_providers_table(rs, title="Bifrost Providers — Priority & Status", active_job=store.get_active_job(), wide=console.size.width >= 130))
            console.print(f"[dim]Active router primary: {rs.get('primary_model') or 'none'}[/dim]")
            return 0

        sub = argv[0].lower()
        rest = argv[1:]
        if sub in ("on", "enable"):
            if len(rest) != 1:
                console.print("[red]Usage: aidata m on <provider>[/red]")
                return 1
            rs = admin.set_provider_enabled(rest[0], True, store=store)
            console.print(f"[green]Enabled provider '{rest[0]}'.[/green]")
            console.print(render_providers_table(rs, title="Updated Bifrost Priority Order", active_job=store.get_active_job(), wide=console.size.width >= 130))
            return 0

        if sub in ("off", "disable"):
            if len(rest) != 1:
                console.print("[red]Usage: aidata m off <provider>[/red]")
                return 1
            rs = admin.set_provider_enabled(rest[0], False, store=store)
            console.print(f"[yellow]Disabled provider '{rest[0]}'.[/yellow]")
            console.print(render_providers_table(rs, title="Updated Bifrost Priority Order", active_job=store.get_active_job(), wide=console.size.width >= 130))
            return 0

        if sub in ("order", "priority", "prio"):
            if not rest:
                console.print("[red]Usage: aidata m order <p1> <p2> ... (e.g. groq gemini ifm nvidia-nim)[/red]")
                return 1
            rs = admin.set_priority_order(rest, store=store)
            console.print("[green]Updated router priority order (and synced BIFROST_MODEL in .env).[/green]")
            console.print(render_providers_table(rs, title="Updated Bifrost Priority Order", active_job=store.get_active_job(), wide=console.size.width >= 130))
            return 0

        console.print("[red]Usage: aidata m [on <p> | off <p> | order <p1 p2 ...>][/red]")
        return 1
    except Exception as exc:
        console.print(f"[red]Bifrost provider error:[/red] {exc}")
        return 1


def main(argv: list[str] | None = None) -> int:
    console = Console()
    args = list(sys.argv[1:] if argv is None else argv)
    if not args or args[0] in ("h", "-h", "--help", "help"):
        render_help(console)
        return 0

    cmd, rest = args[0].lower(), args[1:]
    if cmd == "u":
        return _cmd_u(console)
    if cmd == "d":
        return _cmd_d(console, rest)
    if cmd == "f":
        return _cmd_f(console, rest)
    if cmd == "p":
        return _cmd_p(console, rest)

    settings = AISettings.load()
    with AIDataStore(settings.database_url) as store:
        if cmd == "s":
            return _cmd_s(console, store, rest)
        if cmd == "n":
            return _cmd_n(console, store, settings, rest)
        if cmd == "r":
            return _cmd_r(console, store, settings, rest)
        if cmd == "q":
            rs, err = _load_router_safe(store)
            if err or rs is None:
                console.print(f"[red]Could not query Bifrost quotas:[/red] {err}")
                return 1
            active_job = store.get_active_job()
            console.print(render_providers_table(rs, active_job=active_job, wide=console.size.width >= 130, provider_total_tokens=store.get_provider_total_tokens()))
            console.print(f"[dim]Router: {rs['router_name']}  │  Primary: {rs.get('primary_model') or 'none'}[/dim]")
            return 0
        if cmd in ("m", "models", "providers"):
            return _cmd_m(console, store, rest)
        if cmd == "t":
            render_overview(console, store.get_dataset_overview())
            return 0

    console.print(f"[red]Unknown command '{cmd}'.[/red] Run [bold]aidata h[/bold] for help.")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
