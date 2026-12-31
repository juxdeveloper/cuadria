"""Filesystem paths for the aidata daemon runtime state and logs."""

from __future__ import annotations

from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
RUNTIME_DIR = PROJECT_ROOT / ".aidata"
LOGS_DIR = RUNTIME_DIR / "logs"
PID_FILE = RUNTIME_DIR / "daemon.pid"
SOCKET_PATH = RUNTIME_DIR / "daemon.sock"
DAEMON_LOG = LOGS_DIR / "daemon.log"


def ensure_runtime_dirs() -> None:
    """Create `.aidata/` and `.aidata/logs/` if missing."""
    LOGS_DIR.mkdir(parents=True, exist_ok=True)


def job_log_path(job_id: int, job_key: str) -> Path:
    """Return deterministic log file path for a job execution."""
    ensure_runtime_dirs()
    safe_key = job_key.replace("/", "_").replace(":", "_")
    return LOGS_DIR / f"job_{job_id}_{safe_key}.log"
