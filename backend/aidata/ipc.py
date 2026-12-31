"""Minimal newline-delimited JSON IPC over a Unix domain socket for aidata."""

from __future__ import annotations

import json
from pathlib import Path
import socket
from typing import Any


class IPCError(RuntimeError):
    """Raised when communicating with the aidata daemon fails."""


def send_request(
    socket_path: Path, payload: dict[str, Any], *, timeout: float = 15.0
) -> dict[str, Any]:
    """Send one JSON command to the daemon socket and return its JSON response."""
    if not socket_path.exists():
        raise IPCError("aidata daemon is not running. Start it with: aidata u")

    encoded = (json.dumps(payload) + "\n").encode("utf-8")
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(timeout)
            sock.connect(str(socket_path))
            sock.sendall(encoded)
            chunks: list[bytes] = []
            while True:
                buf = sock.recv(65536)
                if not buf:
                    break
                chunks.append(buf)
                if b"\n" in buf:
                    break
    except (OSError, TimeoutError) as exc:
        raise IPCError(f"Could not reach aidata daemon ({exc}).") from exc

    raw = b"".join(chunks).decode("utf-8", errors="replace").strip()
    if not raw:
        raise IPCError("Empty response from aidata daemon.")
    return json.loads(raw.splitlines()[0])
