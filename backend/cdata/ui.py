"""Stunning Rich terminal UI for `cdata` status, task catalog, and help."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from rich import box
from rich.console import Console, Group
from rich.panel import Panel
from rich.table import Table
from rich.text import Text

from .tasks import TASK_CATALOG, TASKS_BY_KEY, TaskSpec

STATUS_STYLE: dict[str, tuple[str, str]] = {
    "running": ("● RUNNING", "bold bright_green"),
    "queued": ("◔ QUEUED", "bold cyan"),
    "paused": ("⏸ PAUSED", "bold yellow"),
    "completed": ("✔ DONE", "bold green"),
    "failed": ("✖ FAILED", "bold red"),
    "stopped": ("■ STOPPED", "dim red"),
}


def format_duration(seconds: float | None) -> str:
    if seconds is None or seconds < 0:
        return "--:--"
    secs = int(seconds)
    h, rem = divmod(secs, 3600)
    m, s = divmod(rem, 60)
    if h:
        return f"{h:02d}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _compute_timing(row: dict[str, Any]) -> tuple[float | None, float | None, float | None]:
    """Return (elapsed_seconds, eta_seconds, rate_per_sec) for a task row."""
    started = row.get("started_at")
    if not started:
        return None, None, None
    if started.tzinfo is None:
        started = started.replace(tzinfo=timezone.utc)

    end_ref = row.get("finished_at") or row.get("paused_at") or _now_utc()
    if end_ref.tzinfo is None:
        end_ref = end_ref.replace(tzinfo=timezone.utc)

    elapsed = max(0.0, (end_ref - started).total_seconds())
    done = int(row.get("progress_done") or 0)
    total = int(row.get("progress_total") or 0)

    rate = (done / elapsed) if (done > 0 and elapsed > 0.2) else None
    eta: float | None = None
    if row.get("status") == "running" and total > 0 and done > 0 and done < total and rate:
        eta = (total - done) / rate
    elif row.get("status") == "completed":
        eta = 0.0
    return elapsed, eta, rate


def _progress_bar(done: int, total: int, status: str, width: int = 18) -> Text:
    txt = Text()
    if total <= 0:
        if status == "running":
            txt.append("━" * width, style="dim cyan")
            txt.append(f" {done}/?", style="cyan")
        elif status == "completed":
            txt.append("━" * width, style="green")
            txt.append(" 100%", style="bold green")
        else:
            txt.append("─" * width, style="dim")
            txt.append("  -- ", style="dim")
        return txt

    ratio = max(0.0, min(1.0, done / total))
    filled = int(round(width * ratio))
    empty = width - filled
    bar_color = "bright_green" if status == "completed" else (
        "bright_cyan" if status == "running" else (
            "yellow" if status == "paused" else "red" if status == "failed" else "dim"
        )
    )
    txt.append("━" * filled, style=bar_color)
    txt.append("─" * empty, style="grey27")
    txt.append(f" {ratio * 100:5.1f}%", style=f"bold {bar_color}")
    txt.append(f" ({done}/{total})", style="dim")
    return txt


def _daemon_header(daemon_state: dict[str, Any], live_ping: dict[str, Any] | None, rows: list[dict[str, Any]]) -> Panel:
    if live_ping and live_ping.get("ok"):
        st = live_ping.get("status", "running")
        pid = live_ping.get("pid")
        if st == "draining":
            badge = Text("◐ DRAINING", style="bold yellow")
        else:
            badge = Text("● ONLINE", style="bold bright_green")
    else:
        badge = Text("○ OFFLINE", style="bold red")
        pid = None

    started = daemon_state.get("started_at")
    uptime_str = "--:--"
    if live_ping and started:
        if started.tzinfo is None:
            started = started.replace(tzinfo=timezone.utc)
        uptime_str = format_duration((_now_utc() - started).total_seconds())

    counts = {"running": 0, "queued": 0, "paused": 0, "completed": 0, "failed": 0}
    for r in rows:
        s = r.get("status", "")
        if s in counts:
            counts[s] += 1

    header = Text()
    header.append("Chronos Data Manager  ", style="bold white")
    header.append_text(badge)
    if pid:
        header.append(f"  pid={pid}", style="dim")
        header.append(f"  uptime={uptime_str}", style="dim")
    header.append("    │  ", style="grey37")
    header.append(f"running:{counts['running']}  ", style="bright_green")
    header.append(f"queued:{counts['queued']}  ", style="cyan")
    header.append(f"paused:{counts['paused']}  ", style="yellow")
    header.append(f"done:{counts['completed']}  ", style="green")
    header.append(f"failed:{counts['failed']}", style="red")

    return Panel(header, box=box.ROUNDED, border_style="bright_blue", padding=(0, 1))


def build_status_renderable(
    daemon_state: dict[str, Any],
    live_ping: dict[str, Any] | None,
    active_rows: list[dict[str, Any]],
    recent_rows: list[dict[str, Any]],
) -> Group:
    """Build the Rich dashboard renderable for `cdata s` and `cdata s -w`."""
    header = _daemon_header(daemon_state, live_ping, recent_rows)

    # Active & Queued table
    active_tbl = Table(
        title="[bold]Active & Queued Tasks[/bold]",
        title_justify="left",
        box=box.SIMPLE_HEAVY,
        header_style="bold bright_white",
        pad_edge=False,
        padding=(0, 1),
    )
    active_tbl.add_column("ID", style="dim", justify="right", no_wrap=True)
    active_tbl.add_column("Step", style="cyan", no_wrap=True)
    active_tbl.add_column("Task", style="bold white", no_wrap=True)
    active_tbl.add_column("Status", no_wrap=True)
    active_tbl.add_column("Progress", no_wrap=True)
    active_tbl.add_column("Time", justify="right", no_wrap=True)
    active_tbl.add_column("ETA", justify="right", no_wrap=True)
    active_tbl.add_column("Upserts", justify="right", no_wrap=True)
    active_tbl.add_column("Activity", style="dim", overflow="ellipsis", max_width=24)

    if not active_rows:
        active_tbl.add_row(
            "-", "-", "[dim]None active[/dim]", "-", "-", "-", "-", "-",
            "[dim]cdata n <task>[/dim]",
        )
    else:
        for row in active_rows:
            spec = TASKS_BY_KEY.get(row["task_key"])
            step = spec.step if spec else "?"
            label, style = STATUS_STYLE.get(row["status"], (row["status"].upper(), "white"))
            elapsed, eta, _ = _compute_timing(row)
            activity = row.get("current_item") or ""
            if row["status"] == "queued" and row.get("depends_on_key"):
                activity = f"after #{row['depends_on_id']} ({row['depends_on_key']})"
            elif row["status"] == "queued":
                activity = f"waiting ({row['host_group']})"

            active_tbl.add_row(
                str(row["id"]),
                step,
                row["task_key"],
                Text(label, style=style),
                _progress_bar(int(row.get("progress_done") or 0), int(row.get("progress_total") or 0), row["status"], width=12),
                format_duration(elapsed),
                format_duration(eta),
                f"{int(row.get('items_upserted') or 0):,}",
                activity,
            )

    # Recent history (excluding rows already displayed in Active table)
    active_keys = {r["task_key"] for r in active_rows}
    history_rows = [r for r in recent_rows if r["task_key"] not in active_keys][:10]

    parts: list[Any] = [header, active_tbl]

    if history_rows:
        hist_tbl = Table(
            title="[bold]Recent Task States[/bold]",
            title_justify="left",
            box=box.SIMPLE,
            header_style="bold dim",
            pad_edge=False,
            padding=(0, 1),
        )
        hist_tbl.add_column("ID", style="dim", justify="right", no_wrap=True)
        hist_tbl.add_column("Step", style="dim cyan", no_wrap=True)
        hist_tbl.add_column("Task", style="white", no_wrap=True)
        hist_tbl.add_column("Status", no_wrap=True)
        hist_tbl.add_column("Progress", no_wrap=True)
        hist_tbl.add_column("Time", justify="right", no_wrap=True)
        hist_tbl.add_column("Upserts", justify="right", no_wrap=True)
        hist_tbl.add_column("Err", justify="right", no_wrap=True)
        hist_tbl.add_column("Note", style="dim", overflow="ellipsis", max_width=24)

        for row in history_rows:
            spec = TASKS_BY_KEY.get(row["task_key"])
            step = spec.step if spec else "?"
            label, style = STATUS_STYLE.get(row["status"], (row["status"].upper(), "white"))
            elapsed, _, _ = _compute_timing(row)
            errs = int(row.get("errors_count") or 0)
            note = row.get("last_error") or row.get("current_item") or ""
            hist_tbl.add_row(
                str(row["id"]),
                step,
                row["task_key"],
                Text(label, style=style),
                _progress_bar(int(row.get("progress_done") or 0), int(row.get("progress_total") or 0), row["status"], width=12),
                format_duration(elapsed),
                f"{int(row.get('items_upserted') or 0):,}",
                Text(str(errs), style="red" if errs > 0 else "dim"),
                note,
            )
        parts.append(hist_tbl)

    return Group(*parts)


def render_task_detail(console: Console, spec: TaskSpec, row: dict[str, Any] | None) -> None:
    """Render a detailed status card + log tail for one specific task."""
    if not row:
        console.print(
            Panel(
                f"[bold]{spec.key}[/bold] (Step {spec.step}) has never been run yet.\n"
                f"[dim]{spec.short_desc}[/dim]\n\n"
                f"Start it with: [cyan]cdata n {spec.key}[/cyan]",
                title=f"Task Detail — {spec.key}",
                border_style="yellow",
                box=box.ROUNDED,
            )
        )
        return

    label, style = STATUS_STYLE.get(row["status"], (row["status"].upper(), "white"))
    elapsed, eta, rate = _compute_timing(row)
    rate_str = f"{rate:.2f} units/s" if rate else "--"

    grid = Table.grid(padding=(0, 2))
    grid.add_column(style="bold cyan", justify="right")
    grid.add_column(style="white")

    grid.add_row("Task / Step", f"{spec.key}  (Step {spec.step})")
    grid.add_row("Status", Text(label, style=style))
    grid.add_row("Task ID", f"#{row['id']}" + (f"  (scrape_run_id={row['scrape_run_id']})" if row.get("scrape_run_id") else ""))
    grid.add_row("Source Group", spec.host_group)
    grid.add_row("Worker PID", str(row["worker_pid"]) if row.get("worker_pid") else "-")
    if row.get("depends_on_id"):
        grid.add_row("Depends On", f"#{row['depends_on_id']} ({row.get('depends_on_key')}: {row.get('depends_on_status')})")
    grid.add_row("Progress", _progress_bar(int(row.get("progress_done") or 0), int(row.get("progress_total") or 0), row["status"], width=28))
    grid.add_row("Elapsed / ETA", f"{format_duration(elapsed)} elapsed  │  {format_duration(eta)} remaining  │  {rate_str}")
    grid.add_row("Upserts / Errors", f"{int(row.get('items_upserted') or 0):,} upserts  │  {int(row.get('errors_count') or 0)} error(s)")
    grid.add_row("Current Item", row.get("current_item") or "-")
    if row.get("last_error"):
        grid.add_row("Last Error", Text(str(row["last_error"]), style="red"))
    if row.get("log_path"):
        grid.add_row("Log File", str(row["log_path"]))

    elements: list[Any] = [
        Panel(grid, title=f"[bold]Task Detail — {spec.key}[/bold]", border_style="bright_blue", box=box.ROUNDED)
    ]

    log_path_str = row.get("log_path")
    if log_path_str:
        lp = Path(log_path_str)
        if lp.exists():
            lines = lp.read_text(encoding="utf-8", errors="replace").splitlines()[-12:]
            if lines:
                elements.append(
                    Panel(
                        Text("\n".join(lines), style="dim white"),
                        title="[dim]Recent Log Tail[/dim]",
                        border_style="grey37",
                        box=box.ROUNDED,
                    )
                )

    console.print(Group(*elements))


def render_task_catalog(console: Console) -> None:
    """Render `cdata t` — all tasks in pipeline order."""
    tbl = Table(
        title="[bold bright_white]Chronos Data Pipeline Tasks (Steps 1–7)[/bold bright_white]",
        box=box.ROUNDED,
        header_style="bold bright_cyan",
        padding=(0, 1),
    )
    tbl.add_column("Step", style="bold cyan", no_wrap=True)
    tbl.add_column("Task Key", style="bold white", no_wrap=True)
    tbl.add_column("Requires", style="yellow", no_wrap=True)
    tbl.add_column("Description", style="white")

    for spec in TASK_CATALOG:
        req = ", ".join(spec.requires) if spec.requires else "-"
        tbl.add_row(spec.step, spec.key, req, spec.short_desc)

    console.print(tbl)
    console.print(
        "[dim]Examples:  [/dim]"
        "[cyan]cdata n schools[/cyan]   │   "
        "[cyan]cdata n fingenieria fciencias[/cyan] [dim](parallel)[/dim]   │   "
        "[cyan]cdata n --seq 2 3 4 5 6 7[/cyan] [dim](queued chain)[/dim]"
    )


def render_help(console: Console) -> None:
    """Render `cdata h` — concise command cheatsheet."""
    tbl = Table(
        title="[bold bright_white]cdata — Chronos Data CLI Manager[/bold bright_white]",
        box=box.ROUNDED,
        header_style="bold bright_cyan",
        show_lines=False,
    )
    tbl.add_column("Command", style="bold bright_green", min_width=26)
    tbl.add_column("Action", style="white")

    tbl.add_row("cdata h", "Show this help reference")
    tbl.add_row("cdata u", "Start background daemon (recovers orphaned tasks)")
    tbl.add_row("cdata d \\[--drain-queue]", "Gracefully stop daemon after active downloads finish")
    tbl.add_row("cdata f \\[task]", "Force stop daemon safely, OR halt one specific task")
    tbl.add_row("cdata s \\[task] \\[-w]", "Dashboard of active/recent tasks, ETA & bars (-w live watch)")
    tbl.add_row("cdata i", "Show DB summary counts (totals by schema & per-school coverage)")
    tbl.add_row("cdata n all \\[--test]", "Run full pipeline sequentially (Steps 1→7); --test samples a small fraction")
    tbl.add_row("cdata n <tasks...>", "Start task(s) in parallel across different hosts")
    tbl.add_row("cdata n --seq <tasks...>", "Queue tasks sequentially (shorthand: cdata n 2+3+4+5+6)")
    tbl.add_row("cdata n <task> --after <dep>", "Queue a task to start after an active/queued task")
    tbl.add_row("cdata p <task>", "Pause a task cooperatively (safe checkpoint, resumable)")
    tbl.add_row("cdata r <task> \\[--fresh]", "Reboot a task (resumes by default; --fresh clears checkpoints)")
    tbl.add_row("cdata t", "List all DB tasks in pipeline order with descriptions")

    console.print(tbl)
    console.print(
        "\n[bold]Task Options for [cyan]n[/cyan] / [cyan]r[/cyan]:[/bold]  "
        "[dim]--test (quick fraction check)  │  --limit N  │  --fresh (wipe checkpoints & restart)[/dim]"
    )
    console.print(
        "[bold]Exit Codes:[/bold]  [green]0[/green] ok  │  [red]1[/red] error  │  [yellow]2[/yellow] already started / conflict\n"
    )


def _pct_text(part: int, total: int) -> Text:
    if total <= 0:
        return Text("  -- ", style="dim")
    pct = (100.0 * part) / total
    color = "bright_green" if pct >= 70 else ("yellow" if pct >= 40 else "red")
    return Text(f"{part:,} ({pct:.1f}%)", style=color)


def render_db_info(console: Console, info: dict[str, Any]) -> None:
    """Render `cdata i` — crisp Rich summary of DB totals and per-school coverage."""
    totals: dict[str, int] = info.get("totals") or {}
    schools: list[dict[str, Any]] = info.get("schools") or []

    header = Text()
    header.append("Chronos PostgreSQL Summary  ", style="bold white")
    header.append("│  ", style="grey37")
    header.append(f"offerings:{totals.get('official.course_offerings', 0):,}  ", style="bright_cyan")
    header.append(f"profs:{totals.get('official.instructors', 0):,}  ", style="bright_white")
    header.append(f"reviews:{totals.get('augmented.mp_reviews', 0):,}  ", style="bright_green")
    header.append(f"cedulas:{totals.get('linking.instructor_cedulas', 0):,}", style="yellow")
    header_panel = Panel(header, box=box.ROUNDED, border_style="bright_blue", padding=(0, 1))

    # Totals table
    tot_tbl = Table(
        title="[bold]Total Records by Schema[/bold]",
        title_justify="left",
        box=box.SIMPLE_HEAVY,
        header_style="bold bright_cyan",
        pad_edge=False,
        padding=(0, 2),
    )
    tot_tbl.add_column("Schema", style="cyan", no_wrap=True)
    tot_tbl.add_column("Table", style="white", no_wrap=True)
    tot_tbl.add_column("Count", style="bold bright_white", justify="right", no_wrap=True)

    rows_order = [
        ("official", "institutions", "official.institutions"),
        ("official", "subjects", "official.subjects"),
        ("official", "course_offerings (active)", "official.course_offerings"),
        ("official", "instructors", "official.instructors"),
        ("official", "schedule_blocks", "official.schedule_blocks"),
        ("augmented", "mp_universities", "augmented.mp_universities"),
        ("augmented", "mp_professors", "augmented.mp_professors"),
        ("augmented", "mp_reviews", "augmented.mp_reviews"),
        ("augmented", "mp_merged_profiles", "augmented.mp_merged_profiles"),
        ("augmented", "sep_cedulas", "augmented.sep_cedulas"),
        ("linking", "institution_mp_universities", "linking.institution_mp_universities"),
        ("linking", "instructor_mp_profiles", "linking.instructor_mp_profiles"),
        ("linking", "instructor_cedulas (primary)", "linking.instructor_cedulas"),
        ("ai", "professor_insights", "ai.professor_insights"),
        ("ai", "rag_documents", "ai.rag_documents"),
    ]
    for schema, label, key in rows_order:
        tot_tbl.add_row(schema, label, f"{totals.get(key, 0):,}")

    # Per-school coverage table
    sch_tbl = Table(
        title="[bold]Per-School Data & Coverage[/bold]",
        title_justify="left",
        box=box.ROUNDED,
        header_style="bold bright_cyan",
        padding=(0, 1),
    )
    sch_tbl.add_column("School", style="bold white", no_wrap=True)
    sch_tbl.add_column("Subj", justify="right", no_wrap=True)
    sch_tbl.add_column("Offerings", justify="right", no_wrap=True)
    sch_tbl.add_column("Blocks", justify="right", no_wrap=True)
    sch_tbl.add_column("Profs", justify="right", no_wrap=True)
    sch_tbl.add_column("MP Linked", justify="right", no_wrap=True)
    sch_tbl.add_column("Cédulas", justify="right", no_wrap=True)

    for r in schools:
        profs = int(r["instructors"])
        sch_tbl.add_row(
            r["slug"],
            f"{int(r['subjects']):,}",
            f"{int(r['offerings']):,}",
            f"{int(r['schedule_blocks']):,}",
            f"{profs:,}",
            _pct_text(int(r["mp_linked"]), profs),
            _pct_text(int(r["cedulas_linked"]), profs),
        )

    console.print(Group(header_panel, tot_tbl, sch_tbl))
