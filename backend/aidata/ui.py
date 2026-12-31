"""Rich terminal UI renderers for `aidata`."""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from rich import box
from rich.console import Console, Group
from rich.panel import Panel
from rich.table import Table
from rich.text import Text


def _fmt_duration(seconds: float | None) -> str:
    if seconds is None or seconds < 0:
        return "—"
    s = int(seconds)
    if s < 60:
        return f"{s}s"
    if s < 3600:
        return f"{s // 60}m {s % 60:02d}s"
    h = s // 3600
    m = (s % 3600) // 60
    return f"{h}h {m:02d}m"


def _fmt_duration_compact(seconds: float | None) -> str:
    if seconds is None or seconds < 0:
        return "—"
    s = int(seconds)
    if s < 60:
        return f"{s}s"
    if s < 3600:
        return f"{s // 60}m"
    if s >= 86400 * 2:
        d = s // 86400
        return f"{d}d"
    h = s // 3600
    m = (s % 3600) // 60
    return f"{h}h{m:02d}m" if m else f"{h}h"


def _parse_iso_dt(raw: Any) -> datetime | None:
    if isinstance(raw, datetime):
        return raw if raw.tzinfo else raw.replace(tzinfo=timezone.utc)
    if not isinstance(raw, str) or not raw.strip():
        return None
    s = raw.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _run_elapsed_and_providers(job: dict[str, Any] | None) -> tuple[float, dict[str, dict[str, Any]]]:
    """Return `(run_elapsed_seconds, provider_stats_by_name)` for the active run of `job`."""
    if not job:
        return 0.0, {}
    meta = job.get("metadata") if isinstance(job.get("metadata"), dict) else {}
    now_utc = datetime.now(timezone.utc)
    run_started = _parse_iso_dt(meta.get("run_started_at"))
    started = run_started or _parse_iso_dt(job.get("started_at"))
    if started is None:
        return 0.0, {}
    end = _parse_iso_dt(job.get("finished_at")) or _parse_iso_dt(job.get("paused_at")) or now_utc
    if job.get("status") == "running":
        end = now_utc
    elapsed = max(0.0, (end - started).total_seconds())
    plist = meta.get("run_providers") if isinstance(meta.get("run_providers"), list) and meta.get("run_providers") else meta.get("providers")
    by_prov: dict[str, dict[str, Any]] = {}
    if isinstance(plist, list):
        for item in plist:
            if isinstance(item, dict) and item.get("provider"):
                by_prov[str(item["provider"])] = item
    return elapsed, by_prov


def compute_provider_depletion_eta(
    provider_info: dict[str, Any],
    *,
    run_elapsed_s: float = 0.0,
    prov_run_stats: dict[str, Any] | None = None,
) -> tuple[str, str]:
    """Estimate `(label, rich_style)` for how long until this provider exhausts any quota."""
    if provider_info.get("exhausted"):
        return "EXH", "bold red"
    if not provider_info.get("enabled"):
        return "—", "dim"
    if run_elapsed_s < 5.0 or not prov_run_stats:
        return "—", "dim"

    tok_used_run = int(prov_run_stats.get("prompt_tokens") or 0) + int(prov_run_stats.get("completion_tokens") or 0)
    req_used_run = int(prov_run_stats.get("saved") or 0) + int(prov_run_stats.get("skipped") or 0)
    tok_rate = tok_used_run / run_elapsed_s if tok_used_run > 0 else 0.0
    req_rate = req_used_run / run_elapsed_s if req_used_run > 0 else 0.0
    if tok_rate <= 0 and req_rate <= 0:
        return "—", "dim"

    windows: list[tuple[str, float, float | None, bool]] = []
    # (tag, seconds_to_deplete, reset_seconds, is_daily)
    s_tok_win = provider_info.get("short_tok_window") or "1m"
    if tok_rate > 0 and provider_info.get("short_tok_max"):
        rem = max(0, int(provider_info["short_tok_max"]) - int(provider_info.get("short_tok_used") or 0))
        windows.append(("TPH" if s_tok_win == "1h" else "TPM", rem / tok_rate, provider_info.get("short_tok_reset_s"), False))
    if req_rate > 0 and provider_info.get("short_req_max"):
        rem = max(0, int(provider_info["short_req_max"]) - int(provider_info.get("short_req_used") or 0))
        windows.append(("RPM", rem / req_rate, provider_info.get("short_req_reset_s"), False))
    if tok_rate > 0 and provider_info.get("daily_tok_max"):
        rem = max(0, int(provider_info["daily_tok_max"]) - int(provider_info.get("daily_tok_used") or 0))
        windows.append(("TPD", rem / tok_rate, provider_info.get("daily_tok_reset_s"), True))
    if req_rate > 0 and provider_info.get("daily_req_max"):
        rem = max(0, int(provider_info["daily_req_max"]) - int(provider_info.get("daily_req_used") or 0))
        windows.append(("RPD", rem / req_rate, provider_info.get("daily_req_reset_s"), True))

    if not windows:
        return "—", "dim"

    # Prefer limits that will actually hit zero BEFORE their window resets
    will_hit = [(tag, t, rst) for tag, t, rst, _ in windows if rst is not None and t <= rst]
    if will_hit:
        tag, t_min, _ = min(will_hit, key=lambda x: x[1])
        style = "bold red" if t_min < 600 else "bold yellow"
        return f"{_fmt_duration_compact(t_min)}({tag})", style

    # Otherwise show soonest daily depletion ETA at current burn rate (green: survives reset)
    daily_only = [(tag, t) for tag, t, _, is_d in windows if is_d]
    if daily_only:
        tag, t_min = min(daily_only, key=lambda x: x[1])
        return f"~{_fmt_duration_compact(t_min)}", "green"
    tag, t_min, _, _ = min(windows, key=lambda x: x[1])
    return f"~{_fmt_duration_compact(t_min)}", "green"


def _fmt_num(n: int | float | None) -> str:
    if n is None:
        return "—"
    return f"{int(n):,}"


def _job_elapsed_eta(job: dict[str, Any]) -> tuple[str, str]:
    meta = job.get("metadata") if isinstance(job.get("metadata"), dict) else {}
    off = meta.get("history_offset") if isinstance(meta.get("history_offset"), dict) else {}
    started = _parse_iso_dt(job.get("started_at"))
    if started is None:
        return "—", "—"

    now_utc = datetime.now(timezone.utc)
    end = _parse_iso_dt(job.get("finished_at")) or _parse_iso_dt(job.get("paused_at")) or now_utc
    if job.get("status") == "running":
        end = now_utc

    run_started = _parse_iso_dt(meta.get("run_started_at"))
    if off and run_started is not None:
        run_elapsed = max(0.0, (end - run_started).total_seconds())
        total_elapsed = float(off.get("elapsed_seconds") or 0.0) + run_elapsed
        run_done = max(0, int(job.get("progress_done") or 0) - int(off.get("done") or 0))
    else:
        run_elapsed = max(0.0, (end - started).total_seconds())
        total_elapsed = float(off.get("elapsed_seconds") or 0.0) if off and job.get("status") != "running" else run_elapsed
        run_done = int(job.get("progress_done") or 0)

    done = int(job.get("progress_done") or 0)
    total = int(job.get("progress_total") or 0)
    if job.get("status") != "running" or total <= done:
        return _fmt_duration(total_elapsed), "—"

    rate = (run_done / run_elapsed) if (run_done > 0 and run_elapsed > 0) else ((done / total_elapsed) if (done > 0 and total_elapsed > 0) else 0.0)
    eta = (total - done) / rate if rate > 0 else None
    return _fmt_duration(total_elapsed), _fmt_duration(eta)


def _status_style(status: str) -> str:
    return {
        "running": "bold green",
        "queued": "cyan",
        "completed": "green",
        "paused": "yellow",
        "failed": "bold red",
        "stopped": "red",
        "draining": "yellow",
    }.get(status, "white")


def _progress_bar(done: int, total: int, width: int = 10) -> str:
    if total <= 0:
        return f"[dim]{'─' * width}[/dim]"
    frac = max(0.0, min(1.0, done / total))
    filled = int(round(frac * width))
    fill_color = "green" if done >= total else "cyan"
    return f"[{fill_color}]{'━' * filled}[/{fill_color}][dim]{'─' * (width - filled)}[/dim] {frac * 100:3.0f}%"


def render_help(console: Console) -> None:
    """Display concise Rich command cheatsheet matching `cdata h`."""
    table = Table(
        title="aidata — Cuadria AI Batch CLI Manager",
        box=box.ROUNDED,
        header_style="bold cyan",
        show_lines=False,
    )
    table.add_column("Command", style="bold white", no_wrap=True)
    table.add_column("Action", style="white")

    rows = [
        ("aidata h", "Show this help reference"),
        ("aidata u", "Start background daemon (recovers orphaned jobs)"),
        ("aidata d \\[--drain-queue]", "Gracefully stop daemon after active analysis finishes"),
        ("aidata f \\[job]", "Force stop daemon safely, OR halt one specific job"),
        ("aidata s \\[job] \\[-w]", "Dashboard of progress, ETA, tokens & quotas (-w live watch)"),
        ("aidata n all \\[--test]", "Queue all unanalyzed/stale professors (--test runs small sample)"),
        ("aidata n <ids...>", "Queue specific official.instructors.id(s)"),
        ("aidata n --failed", "Re-queue only professors that failed in prior runs"),
        ("aidata p \\[job]", "Pause cooperatively (commits in-flight rows, resumable)"),
        ("aidata r \\[job] \\[--force]", "Resume/reboot job (skips unchanged hashes; --force re-runs)"),
        ("aidata q", "Show live Bifrost RPM/TPM/RPD/TPD quotas & router priority"),
        ("aidata m", "Show provider status, priority order & quotas"),
        ("aidata m on|off <provider>", "Enable or disable a provider in Bifrost & router"),
        ("aidata m order <p1 p2 ...>", "Reorder provider priority (e.g. aidata m order groq gemini ifm)"),
        ("aidata t", "Preview eligible counts & filtered noise breakdown"),
    ]
    for cmd, desc in rows:
        table.add_row(cmd, desc)

    console.print(table)
    console.print(
        "[dim]Job Options for n / r:  --test  │  --limit N  │  --concurrency N  │  "
        "--min-reviews N  │  --max-input-tokens N  │  --model M  │  --force[/dim]"
    )
    console.print(
        "[dim]Providers (aliases):  ifm (k2)  │  nvidia-nim (nvidia, minimax)  │  "
        "axforge (ax)  │  runcrate (rc)  │  vaaya (vy)  │  groq (qwen)  │  gemini (google)[/dim]"
    )
    console.print("[dim]Exit Codes:  0 ok  │  1 error  │  2 already running / conflict[/dim]")


def _fmt_compact(n: int | float | None) -> str:
    if n is None:
        return "—"
    v = float(n)
    if v >= 1_000_000:
        return f"{v / 1_000_000:.1f}M".replace(".0M", "M")
    if v >= 1_000:
        return f"{v / 1_000:.1f}k".replace(".0k", "k")
    return str(int(v))


def _fmt_quota_cell(text: str, *, is_limit_exhausted: bool, row_exhausted: bool, row_enabled: bool) -> str:
    if is_limit_exhausted:
        return f"[bold red strike]{text}![/bold red strike]"
    if row_exhausted:
        return f"[strike dim red]{text}[/strike dim red]"
    if not row_enabled:
        return f"[dim]{text}[/dim]"
    return text


def _fmt_ratio_clean(used: Any, limit: Any, *, hide_huge_limit: int | None = None) -> str:
    """Format `used/limit` cleanly, stripping ugly `—/—` and placeholder `10M` caps."""
    has_lim = limit is not None and int(limit) > 0 and (hide_huge_limit is None or int(limit) < hide_huge_limit)
    has_used = used is not None and int(used) > 0
    if has_lim:
        u_str = _fmt_compact(used) if used is not None else "0"
        return f"{u_str}/{_fmt_compact(limit)}"
    if has_used:
        return _fmt_compact(used)
    return "—"


def render_providers_table(
    router_status: dict[str, Any],
    *,
    title: str = "Providers",
    active_job: dict[str, Any] | None = None,
    wide: bool = False,
    provider_total_tokens: dict[str, int] | None = None,
) -> Group:
    """Build compact, mobile-friendly Rich table with strikeout exhausted state, total tokens, and ETAs."""
    run_elapsed_s, run_prov_map = _run_elapsed_and_providers(active_job)
    tot_map = provider_total_tokens or {}

    table = Table(
        box=box.SIMPLE_HEAD,
        header_style="bold cyan",
        padding=(0, 1),
        expand=wide,
    )
    table.add_column("#", justify="right", no_wrap=True)
    table.add_column("Provider", no_wrap=True)
    table.add_column("RPM", justify="right", no_wrap=True)
    if wide:
        table.add_column("TPM", justify="right", no_wrap=True)
        table.add_column("RPD", justify="right", no_wrap=True)
    table.add_column("Quota", justify="right", no_wrap=True)
    table.add_column("Used", justify="right", no_wrap=True)
    table.add_column("Reset", justify="right", no_wrap=True)
    table.add_column("Dep", justify="right", no_wrap=True)

    exhausted_summary: list[str] = []

    for p in router_status.get("providers") or []:
        enabled = bool(p.get("enabled"))
        reasons = list(p.get("exhausted_reasons") or [])
        is_exh = bool(p.get("exhausted"))
        label_name = f"{p['provider']}/{p['model']}" if wide else str(p["provider"])

        if is_exh:
            prio = f"[strike dim]{p['priority']}[/strike dim]" if p.get("priority") else "[dim]·[/dim]"
            name = f"[bold red]✕[/bold red] [strike red]{label_name}[/strike red]"
        elif enabled:
            prio = f"[bold green]{p['priority']}[/bold green]" if p.get("priority") else "[dim]·[/dim]"
            name = f"[bold green]●[/bold green] [bold]{label_name}[/bold]"
        else:
            prio = "[dim]·[/dim]"
            name = f"[dim]○ {label_name}[/dim]"

        s_req_raw = _fmt_ratio_clean(p.get("short_req_used"), p.get("short_req_max"))
        s_tok_raw = _fmt_ratio_clean(p.get("short_tok_used"), p.get("short_tok_max"), hide_huge_limit=10_000_000)
        d_req_raw = _fmt_ratio_clean(p.get("daily_req_used"), p.get("daily_req_max"))
        d_tok_raw = _fmt_ratio_clean(p.get("daily_tok_used"), p.get("daily_tok_max"))

        # Smart Quota cell: show token pool/TPD if present, else RPD, else short TPM
        quota_is_exh = any(r in reasons for r in ("TPD", "30d", "RPD", "TPH", "TPM"))
        if d_tok_raw != "—":
            quota_raw = d_tok_raw
        elif d_req_raw != "—":
            quota_raw = f"{d_req_raw}r"
        elif s_tok_raw != "—":
            quota_raw = s_tok_raw
        else:
            quota_raw = "—"

        s_req = _fmt_quota_cell(s_req_raw, is_limit_exhausted="RPM" in reasons, row_exhausted=is_exh, row_enabled=enabled)
        s_tok = _fmt_quota_cell(s_tok_raw, is_limit_exhausted=("TPM" in reasons or "TPH" in reasons), row_exhausted=is_exh, row_enabled=enabled)
        d_req = _fmt_quota_cell(d_req_raw, is_limit_exhausted="RPD" in reasons, row_exhausted=is_exh, row_enabled=enabled)
        quota_cell = _fmt_quota_cell(quota_raw, is_limit_exhausted=quota_is_exh, row_exhausted=is_exh, row_enabled=enabled)

        rst_s = p.get("next_reset_s")
        # Hide noisy sub-minute resets on idle uncapped providers
        if rst_s is not None and (is_exh or rst_s >= 60 or (p.get("short_req_used") or 0) > 0 or (p.get("short_tok_used") or 0) > 0):
            rst_txt = _fmt_duration_compact(rst_s)
            reset_cell = f"[bold red]{rst_txt}[/bold red]" if is_exh else (rst_txt if enabled else f"[dim]{rst_txt}[/dim]")
        else:
            reset_cell = "[dim]—[/dim]"

        dep_txt, dep_style = compute_provider_depletion_eta(
            p,
            run_elapsed_s=run_elapsed_s,
            prov_run_stats=run_prov_map.get(str(p["provider"])),
        )
        # Compact depletion label on mobile
        if not wide and dep_txt.endswith(")") and "(" in dep_txt:
            dep_txt = dep_txt.split("(", 1)[0]
        dep_cell = f"[{dep_style}]{dep_txt}[/{dep_style}]"

        if is_exh:
            r_str = "/".join(reasons) if reasons else "QUOTA"
            eta_str = _fmt_duration_compact(rst_s) if rst_s is not None else "?"
            tag = "" if enabled else " OFF"
            exhausted_summary.append(f"[bold red]{p['provider']}[/bold red]{tag} [yellow]{r_str} ({eta_str})[/yellow]")

        prov_tot = tot_map.get(str(p["provider"]), 0)
        used_raw = _fmt_compact(prov_tot) if prov_tot > 0 else "—"
        if is_exh:
            used_cell = f"[strike dim red]{used_raw}[/strike dim red]"
        elif enabled and prov_tot > 0:
            used_cell = f"[bold white]{used_raw}[/bold white]"
        else:
            used_cell = f"[dim]{used_raw}[/dim]"

        if wide:
            table.add_row(prio, name, s_req, s_tok, d_req, quota_cell, used_cell, reset_cell, dep_cell)
        else:
            table.add_row(prio, name, s_req, quota_cell, used_cell, reset_cell, dep_cell)

    parts: list[Any] = [Text.from_markup(f" [bold]{title}[/bold]"), table]
    if exhausted_summary:
        parts.append(Text.from_markup("  [bold red]EXH:[/bold red] " + "  ·  ".join(exhausted_summary)))
    return Group(*parts)


def build_dashboard_renderable(
    *,
    daemon_state: dict[str, Any],
    daemon_alive: bool,
    jobs: list[dict[str, Any]],
    router_status: dict[str, Any] | None = None,
    router_error: str | None = None,
    term_width: int = 80,
    provider_total_tokens: dict[str, int] | None = None,
) -> Group:
    """Build sleek, compact, mobile-first Rich dashboard for `aidata s` and `aidata s -w`."""
    wide = term_width >= 130
    d_status = daemon_state.get("status", "stopped")
    if d_status in ("running", "draining") and not daemon_alive:
        d_status = "stopped"

    enabled_cnt = sum(1 for p in ((router_status or {}).get("providers") or []) if p.get("enabled"))
    exh_cnt = sum(1 for p in ((router_status or {}).get("providers") or []) if p.get("enabled") and p.get("exhausted"))
    total_tok_all = sum((provider_total_tokens or {}).values())

    header_txt = Text()
    dot = "●" if d_status == "running" else "○"
    header_txt.append(f"{dot} ", style=_status_style(d_status))
    header_txt.append("aidata ", style="bold white")
    header_txt.append(d_status.upper(), style=_status_style(d_status))
    if router_status is not None:
        prov_summary = f"{enabled_cnt - exh_cnt} on"
        if exh_cnt:
            prov_summary += f"/{exh_cnt} exh"
        header_txt.append(f"  ·  {prov_summary}", style="dim")
    if total_tok_all > 0:
        header_txt.append(f"  ·  {_fmt_compact(total_tok_all)} tok", style="cyan")
    header_panel = Panel(header_txt, box=box.ROUNDED, padding=(0, 1))

    jt = Table(
        box=box.SIMPLE_HEAD,
        header_style="bold cyan",
        padding=(0, 0 if not wide else 1),
        expand=wide,
    )
    jt.add_column("ID", justify="right", no_wrap=True)
    jt.add_column("School", no_wrap=True)
    jt.add_column("Progress", no_wrap=True)
    jt.add_column("Done", justify="right", no_wrap=True)
    jt.add_column("In", justify="right", no_wrap=True)
    jt.add_column("Out", justify="right", no_wrap=True)
    jt.add_column("Tot", justify="right", no_wrap=True)
    jt.add_column("Time", justify="right", no_wrap=True)

    if not jobs:
        jt.add_row("—", "[dim]none[/dim]", "—", "—", "—", "—", "—", "—")
    else:
        bar_w = 10 if wide else 6
        sum_done = 0
        sum_total = 0
        sum_failed = 0
        sum_in = 0
        sum_out = 0
        sum_elapsed_s = 0.0
        for j in jobs:
            done = int(j.get("progress_done") or 0)
            total = int(j.get("progress_total") or 0)
            failed = int(j.get("failed_count") or 0)
            tok_in = int(j.get("prompt_tokens") or 0)
            tok_out = int(j.get("completion_tokens") or 0)
            tok_total = tok_in + tok_out
            elapsed, eta = _job_elapsed_eta(j)
            st = str(j.get("status"))
            key_str = str(j["job_key"])
            if key_str.startswith("school:"):
                key_str = key_str[7:]

            sum_done += done
            sum_total += total
            sum_failed += failed
            sum_in += tok_in
            sum_out += tok_out
            meta = j.get("metadata") if isinstance(j.get("metadata"), dict) else {}
            off = meta.get("history_offset") if isinstance(meta.get("history_offset"), dict) else {}
            started = _parse_iso_dt(j.get("started_at"))
            if started is not None:
                now_utc = datetime.now(timezone.utc)
                end = _parse_iso_dt(j.get("finished_at")) or _parse_iso_dt(j.get("paused_at")) or now_utc
                if st == "running":
                    end = now_utc
                run_started = _parse_iso_dt(meta.get("run_started_at"))
                if off and run_started is not None:
                    sum_elapsed_s += float(off.get("elapsed_seconds") or 0.0) + max(0.0, (end - run_started).total_seconds())
                elif off and st != "running":
                    sum_elapsed_s += float(off.get("elapsed_seconds") or 0.0)
                else:
                    sum_elapsed_s += max(0.0, (end - started).total_seconds())

            icon = {
                "running": "[bold green]▸[/bold green]",
                "completed": "[green]✓[/green]",
                "paused": "[yellow]❚❚[/yellow]",
                "queued": "[cyan]·[/cyan]",
                "failed": "[bold red]✕[/bold red]",
                "stopped": "[red]■[/red]",
            }.get(st, " ")
            school_cell = f"{icon} [bold]{key_str}[/bold]" if st == "running" else f"{icon} {key_str}"
            done_cell = f"{done}/{total}"
            if failed > 0:
                done_cell += f" [red]{failed}![/red]"
            eta_cell = f"[cyan]{eta.replace(' ', '')}[/cyan]" if (st == "running" and eta != "—") else f"[dim]{elapsed.replace(' ', '') if (wide and elapsed != '—') else (elapsed.split(' ', 1)[0] if elapsed != '—' else '—')}[/dim]"

            jt.add_row(
                f"[dim]{j['id']}[/dim]",
                school_cell,
                _progress_bar(done, total, width=bar_w),
                done_cell,
                _fmt_compact(tok_in) if tok_in > 0 else "0",
                _fmt_compact(tok_out) if tok_out > 0 else "0",
                _fmt_compact(tok_total) if tok_total > 0 else "0",
                eta_cell,
            )

        jt.add_section()
        tot_done_cell = f"[bold]{sum_done}/{sum_total}[/bold]"
        if sum_failed > 0:
            tot_done_cell += f" [red]{sum_failed}![/red]"
        jt.add_row(
            "",
            "[bold]Total[/bold]",
            _progress_bar(sum_done, sum_total, width=bar_w),
            tot_done_cell,
            f"[bold]{_fmt_compact(sum_in)}[/bold]",
            f"[bold]{_fmt_compact(sum_out)}[/bold]",
            f"[bold cyan]{_fmt_compact(sum_in + sum_out)}[/bold cyan]",
            f"[bold]{_fmt_duration_compact(sum_elapsed_s)}[/bold]",
        )

    parts: list[Any] = [header_panel, Text.from_markup(" [bold]Jobs[/bold]"), jt]
    if router_status is not None:
        active_job = next((j for j in jobs if j.get("status") == "running"), None)
        parts.append(
            render_providers_table(
                router_status,
                active_job=active_job,
                wide=wide,
                provider_total_tokens=provider_total_tokens,
            )
        )
    elif router_error:
        parts.append(Text.from_markup(f"[yellow]Bifrost unreachable: {router_error}[/yellow]"))

    return Group(*parts)


def render_job_detail(console: Console, job: dict[str, Any]) -> None:
    """Print detailed Rich card for one job including last 12 log lines."""
    elapsed, eta = _job_elapsed_eta(job)
    t = Table(title=f"aidata job #{job['id']} ({job['job_key']})", box=box.ROUNDED, show_header=False)
    t.add_column("Field", style="cyan", no_wrap=True)
    t.add_column("Value")

    st = str(job.get("status"))
    t.add_row("Status", f"[{_status_style(st)}]{st}[/{_status_style(st)}]")
    t.add_row("Mode", str(job.get("mode")))
    t.add_row("Worker PID", str(job.get("worker_pid") or "—"))
    t.add_row("Model Override", str(job.get("model_override") or "default (router)"))
    t.add_row("Concurrency / Max Tok", f"{job.get('concurrency')} / {job.get('max_input_tokens') or 'unlimited'}")
    t.add_row("Progress", f"{job.get('progress_done', 0)} / {job.get('progress_total', 0)}")
    t.add_row("Saved / Skipped / Failed", f"{job.get('saved_count', 0)} / {job.get('skipped_count', 0)} / {job.get('failed_count', 0)}")
    t.add_row("Tokens", f"in={_fmt_num(job.get('prompt_tokens', 0))}  out={_fmt_num(job.get('completion_tokens', 0))}")
    t.add_row("Fallbacks", str(job.get("fallback_count", 0)))
    t.add_row("Elapsed / ETA", f"{elapsed} / {eta}")
    t.add_row("Current Item", str(job.get("current_item") or "—"))
    if job.get("last_error"):
        t.add_row("Last Error", f"[red]{job['last_error']}[/red]")
    t.add_row("Log Path", str(job.get("log_path") or "—"))
    console.print(t)

    meta = job.get("metadata") or {}
    prov_stats = meta.get("providers") if isinstance(meta, dict) else None
    if isinstance(prov_stats, list) and prov_stats:
        pt = Table(title="Parallel Provider Breakdown", box=box.ROUNDED, header_style="bold cyan")
        pt.add_column("Provider / Model")
        pt.add_column("Conc", justify="right")
        pt.add_column("RPM", justify="right")
        pt.add_column("Saved/Skip/Fail", justify="right")
        pt.add_column("Tokens (in+out)", justify="right")
        for ps in prov_stats:
            tok = int(ps.get("prompt_tokens") or 0) + int(ps.get("completion_tokens") or 0)
            is_exh = bool(ps.get("exhausted"))
            p_label = f"{ps.get('provider')}/{ps.get('model')}"
            if is_exh:
                pt.add_row(
                    f"[strike red]{p_label}[/strike red] [bold white on red]EXH[/bold white on red]",
                    f"[strike dim]{ps.get('concurrency', 1)}[/strike dim]",
                    f"[strike dim]{ps.get('rpm_limit', '—')}[/strike dim]",
                    f"[strike dim]{ps.get('saved', 0)}/{ps.get('skipped', 0)}/{ps.get('failed', 0)}[/strike dim]",
                    f"[strike dim]{_fmt_num(tok)}[/strike dim]",
                )
            else:
                pt.add_row(
                    p_label,
                    str(ps.get("concurrency", 1)),
                    str(ps.get("rpm_limit", "—")),
                    f"{ps.get('saved', 0)}/{ps.get('skipped', 0)}/{ps.get('failed', 0)}",
                    _fmt_num(tok),
                )
        console.print(pt)

    lp = job.get("log_path")
    if lp and Path(lp).exists():
        lines = Path(lp).read_text(encoding="utf-8", errors="replace").splitlines()[-12:]
        if lines:
            console.print(Panel("\n".join(lines), title="Recent Log Lines", box=box.ROUNDED))


def render_overview(console: Console, ov: dict[str, Any]) -> None:
    """Render dataset eligibility, completion, and review noise filtering stats (`aidata t`)."""
    t = Table(title=f"Cuadria AI Dataset Overview (prompt={ov['prompt_version']})", box=box.ROUNDED, header_style="bold cyan")
    t.add_column("Metric", style="white")
    t.add_column("Count", justify="right", style="bold white")
    t.add_column("Notes", style="dim")

    t.add_row("Merged MP profiles", _fmt_num(ov["merged_profiles"]), "Total in augmented.mp_merged_profiles")
    t.add_row("Skipped (0 useful reviews)", _fmt_num(ov["no_useful_reviews"]), "Blank/placeholder/noise only")
    t.add_row("Eligible (≥ 1 useful review)", _fmt_num(ov["eligible_1_plus"]), "Ready for analysis")
    t.add_row("Eligible (≥ 5 useful reviews)", _fmt_num(ov["eligible_5_plus"]), "High-confidence subset")
    t.add_row("Over 180 useful reviews", _fmt_num(ov["over_180_reviews"]), "Uses stratified sampling")
    t.add_section()
    t.add_row("Done (current prompt)", _fmt_num(ov["done_current"]), "Saved & up-to-date in ai.professor_insights")
    t.add_row("Stale (older prompt)", _fmt_num(ov["stale_prompt"]), "Will refresh on `aidata n all`")
    t.add_row("Pending (≥ 1 useful)", _fmt_num(ov["pending_1_plus"]), "Not yet analyzed")
    t.add_row("Pending (≥ 5 useful)", _fmt_num(ov["pending_5_plus"]), "Recommended first pass")
    t.add_row("Failed (retryable)", _fmt_num(ov["failed_pending"]), "Run `aidata n --failed`")
    t.add_section()
    t.add_row("Total MP reviews", _fmt_num(ov["total_reviews"]), "All downloaded reviews")
    t.add_row("Useful text reviews", _fmt_num(ov["useful_reviews"]), "Pass text quality filter")
    t.add_row("Blank reviews stripped", _fmt_num(ov["blank_reviews"]), "Stats kept in header only")
    t.add_row("Placeholder / noise stripped", _fmt_num(ov["filtered_noise_reviews"]), "Waiting/blocked/punctuation/trivial")

    console.print(t)

    by_model = ov.get("by_model") or []
    if by_model:
        mt = Table(title="Completed Profiles by Model", box=box.ROUNDED, header_style="bold cyan")
        mt.add_column("Model")
        mt.add_column("Profiles", justify="right")
        for row in by_model:
            mt.add_row(str(row["model_name"]), _fmt_num(row["cnt"]))
        console.print(mt)
