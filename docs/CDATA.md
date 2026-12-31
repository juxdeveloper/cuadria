# `cdata` — Chronos Data CLI Manager Reference

> LLM-optimized architecture and operations guide for the global `cdata` utility (`/usr/local/bin/cdata`).

## 1. Overview & Architecture

`cdata` manages a detached Python background daemon communicating over a Unix domain socket (`.cdata/daemon.sock`) with task state, progress, ETAs, and dependency chains persisted in PostgreSQL (`ops.cdata_tasks` and `ops.cdata_daemon_state`).

```text
/usr/local/bin/cdata           # Global shell wrapper (invokes .venv/bin/python -m cdata)
cdata/
├── __init__.py                # Package version
├── __main__.py                # Module entrypoint (`python -m cdata`)
├── paths.py                   # Runtime paths (.cdata/daemon.pid, daemon.sock, logs/)
├── tasks.py                   # Ordered TaskSpec catalog (Steps 1, 1.1–1.8, 2–7), aliases & conflict rules
├── store.py                   # PostgreSQL repository for ops.cdata_tasks, ops.cdata_daemon_state & prerequisites
├── ipc.py                     # Newline-delimited JSON Unix socket client
├── worker.py                  # Isolated subprocess worker (`python -m cdata.worker --task-id N`)
├── daemon.py                  # Background supervisor: IPC server, multi-host scheduler, pause/drain/force-stop
├── ui.py                      # Rich terminal UI (dashboard, progress bars, ETA, detail card, task catalog, help)
└── cli.py                     # Single-letter command parser (h, u, d, f, s, n, p, r, t)
db/migrations/
└── 003_cdata_tasks.sql        # Idempotent schema for ops.cdata_tasks & ops.cdata_daemon_state
```

### Runtime Guarantees
- **Process Isolation**: Every task executes in its own subprocess (`start_new_session=True`), so pausing, rebooting, or force-stopping one task never disrupts other tasks or the daemon.
- **Multi-Host Parallelism + Single-Source Guard**: Any N tasks against **different** sources/hosts run concurrently, while PostgreSQL's partial unique index (`idx_cdata_tasks_one_active_per_key`) and `tasks_conflict()` strictly prevent duplicate active tasks or `schools` <-> individual-school collisions (returning exit code `2` and `"already started"`).
- **Crash Recovery**: On `cdata u`, stale PID/socket files are cleaned and orphaned `running` rows are reconciled to `paused` so they resume safely from `ops.scrape_checkpoints`.
- **Cooperative Pause**: `cdata p <task>` sends `SIGTERM`, letting the worker commit its current atomic transaction and checkpoint before marking the task `paused`.
- **Safe Force Stop**: `cdata f [task]` sends `SIGTERM`, waits up to 3 seconds for clean rollback, and falls back to `SIGKILL` only if hung.

---

## 2. Command Reference

| Command | Action |
| :--- | :--- |
| `cdata h` | Show concise Rich command cheatsheet |
| `cdata u` | Start background daemon (idempotent if already running) |
| `cdata d [--drain-queue]` | Gracefully stop daemon after active downloads finish (`Ctrl+C` detaches watcher without canceling drain) |
| `cdata f` | Force stop daemon safely (cancels queued tasks as `paused`, stops workers with 3s grace + `SIGKILL` fallback) |
| `cdata f <task>` | Force halt one specific active or queued task |
| `cdata s` | Rich dashboard showing daemon state, active/queued progress bars, elapsed time, ETA, upserts, and recent task states |
| `cdata s <task>` | Detailed Rich card for one task (PID, run ID, throughput, ETA, errors, last 12 log lines) |
| `cdata s [task] -w` | Live auto-refreshing Rich watch mode (`Ctrl+C` exits viewer only) |
| `cdata i` | Brief Rich summary of total DB entries by schema and per-school coverage (`MP %` & `Cédula %`) |
| `cdata n all [--test]` | Queue the entire pipeline sequentially (`schools` → `mp-universities` → `mp-link-institutions` → `mp-professors` → `mp-link-professors` → `mp-profiles` → `cedula`). `--test` samples a small fraction (`limit=2`, 2 university pages, 1 review page) to verify availability. |
| `cdata n <tasks...>` | Start task(s) in **parallel** across different hosts |
| `cdata n --seq <tasks...>` | Queue tasks **sequentially** (shorthand: `cdata n 2+3+4+5+6+7`) |
| `cdata n <task> --after <dep>` | Queue `<task>` to start only after active/queued `<dep>` finishes cleanly |
| `cdata p <task>` | Pause `<task>` cooperatively (resumable via `cdata n` or `cdata r`) |
| `cdata r <task> [--fresh]` | Reboot `<task>` (resumes from last checkpoint by default; `--fresh` wipes checkpoints) |
| `cdata t` | List all pipeline tasks in order with step numbers, prerequisites, and descriptions |

### Common Options for `n` and `r`
- `--limit N`: Cap units/pages/instructors processed (ideal for quick smoke tests).
- `--fresh`: Clear prior checkpoints for the task and scrape from scratch.

### Exit Codes
- `0`: Success
- `1`: Error (daemon offline, invalid task, failed enqueue)
- `2`: Already started / host-group conflict

---

## 3. Common Workflows

```bash
# Start daemon
cdata u

# Scrape all 8 UNAM schools in parallel (each hits a different host)
cdata n fingenieria fciencias ffilosofia fpoliticas fsocial fes_acatlan fes_aragon fes_zaragoza

# Queue the entire MisProfesores + SEP Cédula chain sequentially
cdata n --seq 2 3 4 5 6 7
# Equivalent shorthand:
cdata n 2+3+4+5+6+7

# Monitor live progress & ETA
cdata s -w

# Inspect one task + recent log lines
cdata s fciencias

# Pause & resume a task cleanly
cdata p fciencias
cdata r fciencias

# Graceful shutdown once downloads finish
cdata d
```

---

## 4. Pipeline Task Registry (Steps 1–7)

| Step | Task Key | Source Group | Requires |
| :--- | :--- | :--- | :--- |
| `1` | `schools` | `unam_schools_all` | — |
| `1.1`–`1.8` | `fingenieria` .. `fes_zaragoza` | per-school slug | — |
| `2` | `mp-universities` | `misprofesores` | — |
| `3` | `mp-link-institutions` | `db_link_mp_inst` | `mp-universities` |
| `4` | `mp-professors` | `misprofesores` | `mp-link-institutions` |
| `5` | `mp-link-professors` | `db_link_mp_prof` | `schools`, `mp-professors` |
| `6` | `mp-profiles` | `misprofesores` | `mp-link-professors` |
| `7` | `cedula` | `sep_cedula` | `schools` |

*Note:* Prerequisite table checks run when a queued worker is **dispatched** (not when enqueued), so sequential chains like `cdata n --seq 2 3 4 5 6 7` pass smoothly.

---

## 5. Testing

```bash
.venv/bin/pytest -v tests/test_cdata.py
```
Covers alias/step resolution, parallelism & conflict rules, `--seq` / `+` / `--after` argument parsing, and PostgreSQL active-task uniqueness enforcement.
