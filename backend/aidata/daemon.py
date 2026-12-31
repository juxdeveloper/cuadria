"""Background daemon supervisor for `aidata` (Unix socket IPC + subprocess manager)."""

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

from aidata.paths import (
    DAEMON_LOG,
    PID_FILE,
    PROJECT_ROOT,
    SOCKET_PATH,
    ensure_runtime_dirs,
    job_log_path,
)
from aidata.store import AIDataStore, JobConflictError
from chronos_ai.config import AISettings

logger = logging.getLogger("aidata.daemon")


def _pid_alive(pid: int | None) -> bool:
    if not pid or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _stop_pid(pid: int, *, grace_seconds: float = 3.0) -> None:
    if not _pid_alive(pid):
        return
    try:
        os.killpg(pid, signal.SIGTERM)
    except OSError:
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            return
    deadline = time.monotonic() + grace_seconds
    while time.monotonic() < deadline:
        if not _pid_alive(pid):
            return
        time.sleep(0.1)
    try:
        os.killpg(pid, signal.SIGKILL)
    except OSError:
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass


def start_daemon_background() -> dict[str, Any]:
    """Start the detached `aidata` daemon if not already running."""
    ensure_runtime_dirs()

    if PID_FILE.exists():
        try:
            existing_pid = int(PID_FILE.read_text(encoding="utf-8").strip())
        except ValueError:
            existing_pid = None
        if _pid_alive(existing_pid) and SOCKET_PATH.exists():
            return {"ok": True, "already_running": True, "pid": existing_pid}
        PID_FILE.unlink(missing_ok=True)

    if SOCKET_PATH.exists():
        SOCKET_PATH.unlink(missing_ok=True)

    env = os.environ.copy()
    env["PYTHONPATH"] = f"{PROJECT_ROOT}:{env['PYTHONPATH']}" if env.get("PYTHONPATH") else str(PROJECT_ROOT)

    log_fh = open(DAEMON_LOG, "ab", buffering=0)
    proc = subprocess.Popen(
        [sys.executable, "-m", "aidata.daemon"],
        cwd=str(PROJECT_ROOT),
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=log_fh,
        stderr=log_fh,
        start_new_session=True,
    )
    log_fh.close()

    deadline = time.monotonic() + 8.0
    while time.monotonic() < deadline:
        if SOCKET_PATH.exists() and _pid_alive(proc.pid):
            return {"ok": True, "already_running": False, "pid": proc.pid}
        if proc.poll() is not None:
            return {"ok": False, "error": f"Daemon exited immediately (code {proc.returncode}). Check {DAEMON_LOG}"}
        time.sleep(0.1)

    return {"ok": False, "error": f"Daemon did not open socket within 8s. Check {DAEMON_LOG}"}


class AIDataDaemon:
    """Supervises queued/running `aidata` worker subprocesses over Unix socket IPC."""

    def __init__(self, dsn: str) -> None:
        self.store = AIDataStore(dsn)
        self.lock = threading.Lock()
        self.workers: dict[int, tuple[subprocess.Popen[bytes], Any]] = {}
        self.stop_event = threading.Event()
        self.draining = False
        self.drain_queue = False
        self.force_shutdown = False
        self.sock: socket.socket | None = None

    def run(self) -> int:
        ensure_runtime_dirs()
        if SOCKET_PATH.exists():
            SOCKET_PATH.unlink(missing_ok=True)

        PID_FILE.write_text(f"{os.getpid()}\n", encoding="utf-8")
        recovered = self.store.recover_orphaned_jobs()
        if recovered:
            logger.info("Recovered %d orphaned running job(s) to paused.", recovered)
        self.store.set_daemon_state(status="running", pid=os.getpid(), socket_path=str(SOCKET_PATH))

        def _sig_handler(_signum: int, _frame: Any) -> None:
            self.draining = True
            self.drain_queue = False

        signal.signal(signal.SIGTERM, _sig_handler)
        signal.signal(signal.SIGINT, _sig_handler)

        server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        server.bind(str(SOCKET_PATH))
        server.listen(16)
        server.settimeout(0.5)
        self.sock = server

        sched_thread = threading.Thread(target=self._scheduler_loop, daemon=True)
        sched_thread.start()

        logger.info("aidata daemon listening on %s (pid=%d)", SOCKET_PATH, os.getpid())
        try:
            while not self.stop_event.is_set():
                try:
                    conn, _ = server.accept()
                except socket.timeout:
                    continue
                except OSError:
                    break
                threading.Thread(target=self._handle_client, args=(conn,), daemon=True).start()
        finally:
            self._cleanup()
        return 0

    def _cleanup(self) -> None:
        if self.sock is not None:
            try:
                self.sock.close()
            except OSError:
                pass
        with self.lock:
            for job_id, (proc, fh) in list(self.workers.items()):
                if proc.poll() is None:
                    _stop_pid(proc.pid, grace_seconds=3.0)
                    self.store.finalize_job(job_id, status="paused")
                try:
                    fh.close()
                except OSError:
                    pass
            self.workers.clear()
        self.store.set_daemon_state(status="stopped", pid=None, socket_path=None)
        SOCKET_PATH.unlink(missing_ok=True)
        PID_FILE.unlink(missing_ok=True)
        self.store.close()
        logger.info("aidata daemon stopped cleanly.")

    def _scheduler_loop(self) -> None:
        while not self.stop_event.is_set():
            with self.lock:
                # Reap finished workers
                for job_id, (proc, fh) in list(self.workers.items()):
                    rc = proc.poll()
                    if rc is not None:
                        self.workers.pop(job_id, None)
                        try:
                            fh.close()
                        except OSError:
                            pass
                        job = self.store.get_job(job_id)
                        if job and job["status"] == "running":
                            final = "completed" if rc == 0 else "failed"
                            self.store.finalize_job(
                                job_id,
                                status=final,
                                last_error=None if rc == 0 else f"Worker exited with code {rc}",
                            )
                        logger.info("Reaped worker job %d (rc=%d)", job_id, rc)

                # Dispatch queued jobs (one active job at a time protects Bifrost quotas)
                if not self.workers and (not self.draining or self.drain_queue) and not self.force_shutdown:
                    queued = self.store.list_queued_jobs()
                    if queued:
                        self._spawn_worker(queued[0])

                # Check exit conditions when draining or force-stopping
                if self.force_shutdown:
                    for job_id, (proc, _) in list(self.workers.items()):
                        _stop_pid(proc.pid, grace_seconds=3.0)
                        self.store.finalize_job(job_id, status="paused")
                    self.stop_event.set()
                    break

                if self.draining:
                    has_queued = bool(self.store.list_queued_jobs()) if self.drain_queue else False
                    if not self.workers and not has_queued:
                        self.stop_event.set()
                        break

            time.sleep(0.5)

    def _spawn_worker(self, job: dict[str, Any]) -> None:
        job_id = int(job["id"])
        job_key = str(job["job_key"])
        lp = job_log_path(job_id, job_key)
        env = os.environ.copy()
        env["PYTHONPATH"] = f"{PROJECT_ROOT}:{env['PYTHONPATH']}" if env.get("PYTHONPATH") else str(PROJECT_ROOT)
        fh = open(lp, "ab", buffering=0)
        proc = subprocess.Popen(
            [sys.executable, "-m", "aidata.worker", "--job-id", str(job_id)],
            cwd=str(PROJECT_ROOT),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=fh,
            stderr=fh,
            start_new_session=True,
        )
        self.workers[job_id] = (proc, fh)
        self.store.mark_job_running(job_id, worker_pid=proc.pid, log_path=str(lp))
        logger.info("Spawned worker job %d (%s) pid=%d log=%s", job_id, job_key, proc.pid, lp)

    def _handle_client(self, conn: socket.socket) -> None:
        try:
            conn.settimeout(5.0)
            chunks: list[bytes] = []
            while True:
                buf = conn.recv(65536)
                if not buf:
                    break
                chunks.append(buf)
                if b"\n" in buf:
                    break
            raw = b"".join(chunks).decode("utf-8", errors="replace").strip()
            req = json.loads(raw) if raw else {}
            resp = self._dispatch(req)
        except Exception as exc:
            resp = {"ok": False, "error": str(exc)}
        try:
            conn.sendall((json.dumps(resp, default=str) + "\n").encode("utf-8"))
        except OSError:
            pass
        finally:
            conn.close()

    def _dispatch(self, req: dict[str, Any]) -> dict[str, Any]:
        cmd = req.get("cmd")

        if cmd == "ping":
            return {"ok": True, "pid": os.getpid(), "draining": self.draining}

        if cmd == "enqueue":
            if self.draining:
                return {"ok": False, "error": "Daemon is draining and not accepting new jobs."}
            try:
                job = self.store.enqueue_job(
                    job_key=str(req["job_key"]),
                    mode=str(req["mode"]),
                    instructor_ids=req.get("instructor_ids"),
                    min_reviews=int(req.get("min_reviews") or 1),
                    limit_count=req.get("limit_count"),
                    concurrency=int(req.get("concurrency") or 2),
                    max_input_tokens=req.get("max_input_tokens"),
                    max_reviews=int(req.get("max_reviews") or 180),
                    model_override=req.get("model_override"),
                    force=bool(req.get("force")),
                    metadata=req.get("metadata"),
                )
            except JobConflictError as exc:
                return {"ok": False, "conflict": True, "error": str(exc)}
            return {"ok": True, "job": job}

        if cmd == "resume":
            if self.draining:
                return {"ok": False, "error": "Daemon is draining and not accepting jobs."}
            job_id = int(req["job_id"])
            try:
                job = self.store.reopen_job(
                    job_id,
                    min_reviews=req.get("min_reviews"),
                    limit_count=req.get("limit_count"),
                    concurrency=req.get("concurrency"),
                    max_input_tokens=req.get("max_input_tokens"),
                    model_override=req.get("model_override"),
                    force=req.get("force"),
                )
            except JobConflictError as exc:
                return {"ok": False, "conflict": True, "error": str(exc)}
            except Exception as exc:
                return {"ok": False, "error": str(exc)}
            return {"ok": True, "job": job}

        if cmd == "pause":
            job_ref = req.get("job_ref")
            job = self.store.get_active_job(job_ref)
            if not job:
                return {"ok": False, "error": "No active job found to pause."}
            job_id = int(job["id"])
            if job["status"] == "queued":
                self.store.finalize_job(job_id, status="paused")
                return {"ok": True, "job_id": job_id, "status": "paused"}
            with self.lock:
                entry = self.workers.get(job_id)
            if entry:
                proc, _ = entry
                if proc.poll() is None:
                    try:
                        os.killpg(proc.pid, signal.SIGTERM)
                    except OSError:
                        try:
                            os.kill(proc.pid, signal.SIGTERM)
                        except OSError:
                            pass
                return {"ok": True, "job_id": job_id, "status": "pausing"}
            self.store.finalize_job(job_id, status="paused")
            return {"ok": True, "job_id": job_id, "status": "paused"}

        if cmd == "force_stop_job":
            job_ref = req.get("job_ref")
            job = self.store.get_active_job(job_ref)
            if not job:
                return {"ok": False, "error": "No active job found to stop."}
            job_id = int(job["id"])
            with self.lock:
                entry = self.workers.pop(job_id, None)
            if entry:
                proc, fh = entry
                _stop_pid(proc.pid, grace_seconds=3.0)
                try:
                    fh.close()
                except OSError:
                    pass
            self.store.finalize_job(job_id, status="stopped")
            return {"ok": True, "job_id": job_id, "status": "stopped"}

        if cmd == "shutdown":
            self.draining = True
            self.drain_queue = bool(req.get("drain_queue"))
            self.store.set_daemon_state(status="draining", pid=os.getpid(), socket_path=str(SOCKET_PATH))
            if not self.drain_queue:
                # Pause queued jobs so they don't linger
                for qj in self.store.list_queued_jobs():
                    self.store.finalize_job(int(qj["id"]), status="paused")
            return {"ok": True, "status": "draining", "drain_queue": self.drain_queue}

        if cmd == "force_shutdown":
            for qj in self.store.list_queued_jobs():
                self.store.finalize_job(int(qj["id"]), status="paused")
            self.force_shutdown = True
            return {"ok": True, "status": "stopping"}

        return {"ok": False, "error": f"Unknown IPC command: {cmd}"}


def main() -> int:
    ensure_runtime_dirs()
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )
    settings = AISettings.load()
    daemon = AIDataDaemon(settings.database_url)
    return daemon.run()


if __name__ == "__main__":
    raise SystemExit(main())
