#!/usr/bin/env python3
"""Background daemon for `cdata`: Unix socket IPC + multi-host task scheduler.

Design:
- Runs detached in the background with a PID file (`.cdata/daemon.pid`) and Unix socket
  (`.cdata/daemon.sock`).
- Executes each task in its own isolated subprocess (`python -m cdata.worker --task-id N`).
- Allows any N concurrent tasks across DIFFERENT sources/host_groups, strictly at most
  1 active task per task_key / host_group (unless chained with `--seq` / `--after`).
- Supports graceful drain (`down`), cooperative pause (`pause`), force stop (`force_down`),
  and reboot (`reboot`).
"""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import threading
import time
from typing import Any

from chronos_scrapers.config import Settings, configure_logging

from .paths import (
    DAEMON_LOG,
    PID_FILE,
    PROJECT_ROOT,
    SOCKET_PATH,
    ensure_runtime_dirs,
    task_log_path,
)
from .store import TaskStore
from .tasks import TASKS_BY_KEY, resolve_task, tasks_conflict

LOGGER = logging.getLogger("cdata.daemon")
PYTHON_BIN = str(PROJECT_ROOT / ".venv" / "bin" / "python")


class _WorkerHandle:
    def __init__(self, task_id: int, task_key: str, host_group: str, proc: subprocess.Popen[bytes], log_file: Any) -> None:
        self.task_id = task_id
        self.task_key = task_key
        self.host_group = host_group
        self.proc = proc
        self.log_file = log_file


class CDataDaemon:
    """In-process coordinator managing worker subprocesses and Unix socket commands."""

    def __init__(self) -> None:
        self.settings = Settings.load()
        self.store = TaskStore(self.settings.database_url)
        self._lock = threading.Lock()
        self._dispatch_lock = threading.Lock()
        self._workers: dict[int, _WorkerHandle] = {}
        self._pending_action: dict[int, str] = {}  # 'pause' | 'stop' | 'reboot'
        self._reboot_specs: dict[int, dict[str, Any]] = {}
        self._draining = False
        self._force_stopping = False
        self._shutdown_event = threading.Event()
        self._sock: socket.socket | None = None

    # =========================================================================
    # Worker supervision
    # =========================================================================

    def _reap_finished_workers(self) -> None:
        finished: list[tuple[int, _WorkerHandle, int]] = []
        with self._lock:
            for tid, handle in list(self._workers.items()):
                rc = handle.proc.poll()
                if rc is not None:
                    finished.append((tid, handle, rc))
                    del self._workers[tid]

        for tid, handle, rc in finished:
            try:
                handle.log_file.close()
            except Exception:
                pass

            with self._lock:
                action = self._pending_action.pop(tid, None)
                reboot_cfg = self._reboot_specs.pop(tid, None)

            if action == "pause":
                final_status = "paused"
            elif action == "stop":
                final_status = "stopped"
            elif action == "reboot":
                final_status = "stopped"
            elif rc == 0:
                final_status = "completed"
            elif rc == 2:
                final_status = "paused"
            else:
                final_status = "failed"

            self.store.mark_finished(tid, final_status)
            LOGGER.info("Task #%d (%s) exited rc=%d -> %s", tid, handle.task_key, rc, final_status)

            if action == "reboot" and reboot_cfg is not None and not self._draining and not self._force_stopping:
                spec = resolve_task(handle.task_key)
                self.store.enqueue_task(
                    spec,
                    fresh=bool(reboot_cfg.get("fresh", False)),
                    limit_count=reboot_cfg.get("limit"),
                )

    def _dispatch_queued_tasks(self) -> None:
        if self._draining or self._force_stopping:
            return
        with self._dispatch_lock:
            self._dispatch_queued_tasks_locked()

    def _dispatch_queued_tasks_locked(self) -> None:

        active_rows = self.store.get_active_tasks()
        running_rows = [r for r in active_rows if r["status"] == "running"]
        queued_rows = [r for r in active_rows if r["status"] == "queued"]

        busy_groups: set[str] = {r["host_group"] for r in running_rows}
        busy_keys: set[str] = {r["task_key"] for r in running_rows}

        for row in queued_rows:
            tid = int(row["id"])
            t_key = str(row["task_key"])
            h_group = str(row["host_group"])

            # Check dependency
            dep_id = row.get("depends_on_id")
            if dep_id is not None:
                dep_status = row.get("depends_on_status")
                if dep_status in ("queued", "running"):
                    continue
                if dep_status in ("failed", "stopped", "paused"):
                    self.store.mark_finished(
                        tid,
                        "paused",
                        last_error=f"waiting on upstream task #{dep_id} ({row.get('depends_on_key')}: {dep_status})",
                    )
                    continue

            # Enforce concurrency lock per host_group & schools<->school conflict
            spec = TASKS_BY_KEY.get(t_key)
            if not spec:
                self.store.mark_finished(tid, "failed", last_error=f"Unknown task spec: {t_key}")
                continue
            if h_group in busy_groups or t_key in busy_keys:
                continue
            if any(c in busy_keys for c in spec.conflicts_with):
                continue

            # Check database prerequisites at launch time
            prereq_err = self.store.check_prerequisites(t_key)
            if prereq_err:
                self.store.mark_finished(tid, "failed", last_error=prereq_err)
                LOGGER.warning("Task #%d (%s) blocked by prerequisite: %s", tid, t_key, prereq_err)
                continue

            with self._lock:
                if tid in self._workers:
                    continue
            self._spawn_worker(tid, spec)
            busy_groups.add(h_group)
            busy_keys.add(t_key)

    def _spawn_worker(self, task_id: int, spec: Any) -> None:
        log_path = task_log_path(task_id, spec.key)
        log_f = open(log_path, "ab", buffering=0)
        env = dict(os.environ)
        env["PYTHONPATH"] = str(PROJECT_ROOT)
        proc = subprocess.Popen(
            [PYTHON_BIN, "-m", "cdata.worker", "--task-id", str(task_id)],
            cwd=str(PROJECT_ROOT),
            env=env,
            stdout=log_f,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        with self._lock:
            self._workers[task_id] = _WorkerHandle(task_id, spec.key, spec.host_group, proc, log_f)
        self.store.mark_running(task_id, proc.pid, str(log_path))
        LOGGER.info("Spawned worker pid=%d for task #%d (%s)", proc.pid, task_id, spec.key)

    def _signal_worker(self, task_id: int, action: str, *, force_after: float | None = None, reboot_cfg: dict[str, Any] | None = None) -> bool:
        with self._lock:
            handle = self._workers.get(task_id)
            if not handle:
                return False
            self._pending_action[task_id] = action
            if reboot_cfg is not None:
                self._reboot_specs[task_id] = reboot_cfg
            proc = handle.proc

        try:
            proc.send_signal(signal.SIGTERM)
        except ProcessLookupError:
            return True

        if force_after is not None:
            deadline = time.monotonic() + force_after
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    return True
                time.sleep(0.1)
            if proc.poll() is None:
                LOGGER.warning("Task #%d did not exit in %.1fs; sending SIGKILL", task_id, force_after)
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
        return True

    # =========================================================================
    # IPC Command Handlers
    # =========================================================================

    def _handle_command(self, msg: dict[str, Any]) -> dict[str, Any]:
        cmd = str(msg.get("cmd") or "")

        if cmd == "ping":
            with self._lock:
                active = len(self._workers)
            return {
                "ok": True,
                "pid": os.getpid(),
                "status": "draining" if self._draining else "running",
                "active_workers": active,
            }

        if cmd == "enqueue":
            if self._draining or self._force_stopping:
                return {"ok": False, "code": "draining", "error": "Daemon is draining and not accepting new tasks."}

            raw_tasks: list[str] = list(msg.get("tasks") or [])
            seq: bool = bool(msg.get("seq", False))
            after_name: str | None = msg.get("after")
            fresh: bool = bool(msg.get("fresh", False))
            limit_count: int | None = msg.get("limit")
            test_mode: bool = bool(msg.get("test", False))

            if not raw_tasks:
                return {"ok": False, "error": "No tasks specified."}

            try:
                specs = [resolve_task(t) for t in raw_tasks]
            except KeyError as exc:
                return {"ok": False, "error": str(exc)}

            active_rows = self.store.get_active_tasks()
            active_specs = [TASKS_BY_KEY[r["task_key"]] for r in active_rows if r["task_key"] in TASKS_BY_KEY]
            active_by_key = {r["task_key"]: r for r in active_rows}

            # Optional explicit --after dependency
            dep_id: int | None = None
            if after_name:
                try:
                    after_spec = resolve_task(after_name)
                except KeyError as exc:
                    return {"ok": False, "error": str(exc)}
                after_row = active_by_key.get(after_spec.key) or self.store.get_latest_task_for_key(after_spec.key)
                if not after_row or after_row["status"] not in ("queued", "running"):
                    return {
                        "ok": False,
                        "error": f"Task '{after_spec.key}' is not currently queued or running (cannot use --after).",
                    }
                dep_id = int(after_row["id"])

            results: list[dict[str, Any]] = []
            already_started: list[dict[str, Any]] = []
            seen_batch: dict[str, Any] = {}
            prev_id = dep_id

            for spec in specs:
                # Duplicate exact task is always rejected
                if spec.key in active_by_key:
                    already_started.append({"task": spec.key, "reason": f"already started: {spec.key}"})
                    continue
                if spec.key in seen_batch:
                    already_started.append({"task": spec.key, "reason": f"duplicate in command: {spec.key}"})
                    continue

                # If NOT chained sequentially (and no --after), check host/conflict overlap
                if not seq and prev_id is None:
                    conflict_msg: str | None = None
                    for other in [*active_specs, *seen_batch.values()]:
                        conflict_msg = tasks_conflict(spec, other)
                        if conflict_msg:
                            break
                    if conflict_msg:
                        already_started.append({"task": spec.key, "reason": conflict_msg})
                        continue

                row = self.store.enqueue_task(
                    spec,
                    depends_on_id=prev_id if (seq or after_name) else None,
                    fresh=fresh,
                    limit_count=limit_count,
                    metadata={"test": test_mode} if test_mode else {},
                )
                seen_batch[spec.key] = spec
                results.append({"id": int(row["id"]), "task": spec.key, "step": spec.step, "depends_on_id": prev_id if (seq or after_name) else None})
                if seq:
                    prev_id = int(row["id"])

            # Kick scheduler immediately
            self._dispatch_queued_tasks()
            return {
                "ok": len(results) > 0,
                "enqueued": results,
                "already_started": already_started,
            }

        if cmd == "pause":
            target = msg.get("task")
            if not target:
                return {"ok": False, "error": "Specify a task to pause: cdata p <task>"}
            try:
                spec = resolve_task(str(target))
            except KeyError as exc:
                return {"ok": False, "error": str(exc)}

            active = [r for r in self.store.get_active_tasks() if r["task_key"] == spec.key]
            if not active:
                return {"ok": False, "error": f"Task '{spec.key}' is not running or queued."}
            row = active[0]
            tid = int(row["id"])
            if row["status"] == "queued":
                self.store.mark_finished(tid, "paused", last_error="paused while queued")
                return {"ok": True, "task": spec.key, "id": tid, "state": "paused"}

            self._signal_worker(tid, "pause")
            return {"ok": True, "task": spec.key, "id": tid, "state": "pausing"}

        if cmd == "stop_task":
            target = msg.get("task")
            if not target:
                return {"ok": False, "error": "Specify a task to halt."}
            try:
                spec = resolve_task(str(target))
            except KeyError as exc:
                return {"ok": False, "error": str(exc)}

            active = [r for r in self.store.get_active_tasks() if r["task_key"] == spec.key]
            if not active:
                return {"ok": False, "error": f"Task '{spec.key}' is not running or queued."}
            row = active[0]
            tid = int(row["id"])
            if row["status"] == "queued":
                self.store.mark_finished(tid, "stopped", last_error="halted while queued")
                return {"ok": True, "task": spec.key, "id": tid, "state": "stopped"}

            self._signal_worker(tid, "stop", force_after=3.0)
            self._reap_finished_workers()
            return {"ok": True, "task": spec.key, "id": tid, "state": "stopped"}

        if cmd == "reboot":
            target = msg.get("task")
            fresh = bool(msg.get("fresh", False))
            limit_count = msg.get("limit")
            if not target:
                return {"ok": False, "error": "Specify a task to reboot: cdata r <task>"}
            try:
                spec = resolve_task(str(target))
            except KeyError as exc:
                return {"ok": False, "error": str(exc)}

            active = [r for r in self.store.get_active_tasks() if r["task_key"] == spec.key]
            if active:
                row = active[0]
                tid = int(row["id"])
                if row["status"] == "queued":
                    self.store.mark_finished(tid, "stopped", last_error="replaced by reboot")
                else:
                    self._signal_worker(
                        tid,
                        "reboot",
                        reboot_cfg={"fresh": fresh, "limit": limit_count},
                    )
                    return {"ok": True, "task": spec.key, "state": "rebooting", "fresh": fresh}

            new_row = self.store.enqueue_task(spec, fresh=fresh, limit_count=limit_count)
            self._dispatch_queued_tasks()
            return {"ok": True, "task": spec.key, "id": int(new_row["id"]), "state": "queued", "fresh": fresh}

        if cmd == "down":
            drain_queue = bool(msg.get("drain_queue", False))
            self._draining = True
            self.store.set_daemon_state("draining")
            paused_q = 0 if drain_queue else self.store.pause_all_queued()
            with self._lock:
                active = len(self._workers)
            return {
                "ok": True,
                "status": "draining",
                "active_workers": active,
                "queued_paused": paused_q,
            }

        if cmd == "force_down":
            self._draining = True
            self._force_stopping = True
            self.store.set_daemon_state("draining")
            paused_q = self.store.pause_all_queued()
            with self._lock:
                tids = list(self._workers.keys())
            for tid in tids:
                self._signal_worker(tid, "stop", force_after=3.0)
            self._reap_finished_workers()
            self._shutdown_event.set()
            return {
                "ok": True,
                "status": "stopped",
                "workers_stopped": len(tids),
                "queued_paused": paused_q,
            }

        return {"ok": False, "error": f"Unknown daemon command: {cmd}"}

    # =========================================================================
    # Socket server & main loop
    # =========================================================================

    def _serve_socket(self) -> None:
        while not self._shutdown_event.is_set():
            try:
                assert self._sock is not None
                conn, _ = self._sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break

            try:
                conn.settimeout(10.0)
                buf = b""
                while b"\n" not in buf and len(buf) < 65536:
                    chunk = conn.recv(4096)
                    if not chunk:
                        break
                    buf += chunk
                if buf:
                    req = json.loads(buf.decode("utf-8", errors="replace").splitlines()[0])
                    resp = self._handle_command(req)
                    conn.sendall((json.dumps(resp) + "\n").encode("utf-8"))
            except Exception as exc:
                try:
                    conn.sendall((json.dumps({"ok": False, "error": str(exc)}) + "\n").encode("utf-8"))
                except Exception:
                    pass
            finally:
                conn.close()

    def run_forever(self) -> int:
        ensure_runtime_dirs()
        if SOCKET_PATH.exists():
            SOCKET_PATH.unlink()

        PID_FILE.write_text(str(os.getpid()), encoding="utf-8")
        self.store.reconcile_orphaned_running()
        self.store.set_daemon_state("running", pid=os.getpid(), socket_path=str(SOCKET_PATH))

        def _handle_sig(_sig: int, _frame: Any) -> None:
            LOGGER.info("Daemon received termination signal; draining active workers...")
            self._draining = True
            self.store.set_daemon_state("draining")
            self.store.pause_all_queued()

        signal.signal(signal.SIGTERM, _handle_sig)
        signal.signal(signal.SIGINT, _handle_sig)

        self._sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self._sock.bind(str(SOCKET_PATH))
        os.chmod(SOCKET_PATH, 0o600)
        self._sock.listen(16)
        self._sock.settimeout(0.5)

        ipc_thread = threading.Thread(target=self._serve_socket, daemon=True)
        ipc_thread.start()
        LOGGER.info("cdata daemon started (pid=%d, socket=%s)", os.getpid(), SOCKET_PATH)

        try:
            while not self._shutdown_event.is_set():
                self._reap_finished_workers()
                if self._draining:
                    with self._lock:
                        has_workers = len(self._workers) > 0
                    if not has_workers:
                        break
                else:
                    self._dispatch_queued_tasks()
                time.sleep(0.4)
        finally:
            self._shutdown_event.set()
            if self._sock:
                try:
                    self._sock.close()
                except Exception:
                    pass
            for p in (SOCKET_PATH, PID_FILE):
                if p.exists():
                    try:
                        p.unlink()
                    except Exception:
                        pass
            self.store.set_daemon_state("stopped")
            LOGGER.info("cdata daemon stopped cleanly.")

        return 0


def main() -> int:
    ensure_runtime_dirs()
    logging.basicConfig(
        filename=str(DAEMON_LOG),
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )
    return CDataDaemon().run_forever()


if __name__ == "__main__":
    raise SystemExit(main())
