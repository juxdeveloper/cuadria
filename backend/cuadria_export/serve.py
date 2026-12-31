"""Localhost-only dev server for testing public + AES-256-GCM encrypted exports.

Usage:
    .venv/bin/python -m cuadria_export.serve [--port 8787]

Routes:
    GET  /*                Static files from frontend/
    POST /api/dev/unlock   LOCALHOST-ONLY dev stand-in for Google Login key release
                           (returns CUADRIA_DATA_KEY for in-browser Web Crypto decrypt)
"""

from __future__ import annotations

import argparse
import base64
from functools import partial
import hmac
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import time
from typing import Any
from urllib.parse import quote
from urllib.request import urlopen

from dotenv import load_dotenv

from cuadria_export.crypto import key_id_for, load_or_create_data_key

PROJECT_ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = PROJECT_ROOT / "frontend"
PROFILES_STORE_PATH = PROJECT_ROOT / ".cdata" / "profiles.json"
SEM4_BUNDLE_PATH = PROJECT_ROOT / ".cdata" / "restricted" / "fi_comp_2023_sem4.enc"
SEM4_KEY_PATH = PROJECT_ROOT / ".cdata" / "sem4_key"
MAX_PROFILE_BLOB_LEN = 32_768
ALLOWED_HOSTS = {"127.0.0.1", "localhost"}
DEFAULT_SEM4_WHITELIST = {"juxdeveloper@gmail.com"}


def _load_profiles() -> dict[str, dict[str, Any]]:
    if not PROFILES_STORE_PATH.exists():
        return {}
    try:
        data = json.loads(PROFILES_STORE_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_profiles(data: dict[str, dict[str, Any]]) -> None:
    PROFILES_STORE_PATH.parent.mkdir(parents=True, exist_ok=True)
    PROFILES_STORE_PATH.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")


def _is_sem4_whitelisted(email: str) -> bool:
    extras = {
        e.strip().lower()
        for e in (os.getenv("SEM4_WHITELIST_EMAILS") or os.getenv("VITE_SEM4_WHITELIST_EMAILS") or "").split(",")
        if e.strip()
    }
    return email.strip().lower() in (DEFAULT_SEM4_WHITELIST | extras)


def _verify_google_id_token(id_token: str, expected_client_id: str) -> dict[str, Any] | None:
    url = f"https://oauth2.googleapis.com/tokeninfo?id_token={quote(id_token, safe='')}"
    try:
        with urlopen(url, timeout=6) as resp:
            if resp.status != 200:
                return None
            info = json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None
    if not isinstance(info, dict):
        return None
    if not info.get("sub") or not info.get("email"):
        return None
    if info.get("iss") not in {"accounts.google.com", "https://accounts.google.com"}:
        return None
    if expected_client_id and info.get("aud") != expected_client_id:
        return None
    if str(info.get("email_verified")).lower() != "true":
        return None
    try:
        exp = float(info.get("exp") or 0)
    except (TypeError, ValueError):
        return None
    if exp <= time.time():
        return None
    return info


class CuadriaDevHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args: Any, data_key: bytes, **kwargs: Any) -> None:
        self._data_key = data_key
        super().__init__(*args, **kwargs)

    def guess_type(self, path: str) -> str:
        if path.endswith(".enc"):
            return "application/json"
        return super().guess_type(path)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def _send_json(self, status: HTTPStatus, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _resolve_profile_key(self) -> str | None:
        auth_header = self.headers.get("Authorization") or ""
        if auth_header.startswith("Bearer "):
            id_token = auth_header[7:].strip()
            load_dotenv(PROJECT_ROOT / ".env")
            expected_cid = (
                os.getenv("GOOGLE_CLIENT_ID")
                or os.getenv("VITE_GOOGLE_CLIENT_ID")
                or ""
            ).strip()
            claims = _verify_google_id_token(id_token, expected_cid)
            if not claims:
                return None
            return f"u:{claims['sub']}"
        # Localhost-only fallback for dev testing without Google OAuth client ID
        return "u:dev-local"

    def _is_proxied_request(self) -> bool:
        return bool(
            self.headers.get("CF-Connecting-IP")
            or self.headers.get("CF-Ray")
            or self.headers.get("X-Forwarded-For")
            or self.headers.get("X-Cuadrix-Tunnel-Secret")
        )

    def _verify_tunnel_secret(self) -> tuple[bool, HTTPStatus, str]:
        load_dotenv(PROJECT_ROOT / ".env")
        expected = (os.getenv("CUADRIX_TUNNEL_SECRET") or "").strip()
        if not expected:
            return False, HTTPStatus.SERVICE_UNAVAILABLE, "Tunnel secret not configured"
        provided = (self.headers.get("X-Cuadrix-Tunnel-Secret") or "").strip()
        if not provided or not hmac.compare_digest(provided, expected):
            return False, HTTPStatus.FORBIDDEN, "Forbidden"
        return True, HTTPStatus.OK, ""

    def do_GET(self) -> None:
        route = self.path.split("?", 1)[0]
        if route == "/api/rag/quota":
            if self._is_proxied_request():
                ok, err_status, err_msg = self._verify_tunnel_secret()
                if not ok:
                    self._send_json(err_status, {"error": err_msg})
                    return
            from urllib.parse import parse_qs, urlparse
            qs = parse_qs(urlparse(self.path).query)
            sub = (qs.get("sub") or [None])[0]
            unlimited = (qs.get("unlimited") or ["0"])[0] == "1"
            from aiserve.quota import get_quota_status
            self._send_json(HTTPStatus.OK, get_quota_status(sub, unlimited=unlimited))
            return
        if self._is_proxied_request():
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Forbidden via tunnel"})
            return
        if route in ("/health", "/api/health"):
            self._send_json(HTTPStatus.OK, {"status": "ok"})
            return
        if route == "/api/restricted/sem4":
            auth_header = self.headers.get("Authorization") or ""
            if not auth_header.startswith("Bearer "):
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Missing Google ID token"})
                return
            id_token = auth_header[7:].strip()
            load_dotenv(PROJECT_ROOT / ".env")
            expected_cid = (
                os.getenv("GOOGLE_CLIENT_ID")
                or os.getenv("VITE_GOOGLE_CLIENT_ID")
                or ""
            ).strip()
            claims = _verify_google_id_token(id_token, expected_cid)
            if not claims:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Invalid or expired Google ID token"})
                return
            if not _is_sem4_whitelisted(str(claims["email"])):
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "Forbidden: invite-only whitelist"})
                return
            if not SEM4_BUNDLE_PATH.exists() or not SEM4_KEY_PATH.exists():
                self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "Restricted bundle not built"})
                return
            envelope = json.loads(SEM4_BUNDLE_PATH.read_text(encoding="utf-8"))
            key_b64 = SEM4_KEY_PATH.read_text(encoding="utf-8").strip()
            self._send_json(
                HTTPStatus.OK,
                {
                    "alg": envelope.get("alg", "AES-256-GCM"),
                    "kid": envelope.get("kid"),
                    "key_b64": key_b64,
                    "envelope": envelope,
                },
            )
            return
        if route == "/api/profile":
            key = self._resolve_profile_key()
            if not key:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Unauthorized"})
                return
            profiles = _load_profiles()
            rec = profiles.get(key)
            if not rec:
                self._send_json(HTTPStatus.OK, {"blob": None, "updatedAt": 0})
                return
            blob = str(rec.get("blob") or "")
            self._send_json(
                HTTPStatus.OK,
                {"blob": blob or None, "updatedAt": int(rec.get("updatedAt") or 0), "bytes": len(blob)},
            )
            return
        super().do_GET()

    def do_PUT(self) -> None:
        if self._is_proxied_request():
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Forbidden via tunnel"})
            return
        route = self.path.split("?", 1)[0]
        if route != "/api/profile":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
            return
        key = self._resolve_profile_key()
        if not key:
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Unauthorized"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
            raw = self.rfile.read(min(length, 65536)) if length > 0 else b"{}"
            body = json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON"})
            return
        blob = body.get("blob")
        if not isinstance(blob, str) or not blob.startswith("v1."):
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid compressed profile blob"})
            return
        if len(blob) > MAX_PROFILE_BLOB_LEN:
            self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "Profile payload too large"})
            return
        updated_at = int(body.get("updatedAt") or time.time() * 1000)
        profiles = _load_profiles()
        profiles[key] = {"blob": blob, "updatedAt": updated_at}
        _save_profiles(profiles)
        self._send_json(HTTPStatus.OK, {"ok": True, "updatedAt": updated_at, "bytes": len(blob)})

    def do_POST(self) -> None:
        route = self.path.split("?", 1)[0]
        tunnel_allowed = {"/api/rag/chat", "/api/rag/feedback", "/api/users/sync"}
        if route not in tunnel_allowed and self._is_proxied_request():
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Forbidden via tunnel"})
            return
        if route == "/api/session/logout":
            self._send_json(HTTPStatus.OK, {"ok": True})
            return
        if route == "/api/users/sync":
            if self._is_proxied_request():
                ok, err_status, err_msg = self._verify_tunnel_secret()
                if not ok:
                    self._send_json(err_status, {"error": err_msg})
                    return
            try:
                length = int(self.headers.get("Content-Length", "0") or "0")
                raw = self.rfile.read(min(length, 8192)) if length > 0 else b"{}"
                body = json.loads(raw.decode("utf-8") or "{}")
            except Exception:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON"})
                return
            from aiserve.analytics import upsert_user
            uid = upsert_user(
                google_sub=str(body.get("sub") or ""),
                email=body.get("email"),
            )
            self._send_json(HTTPStatus.OK, {"ok": uid is not None})
            return
        if route == "/api/rag/feedback":
            if self._is_proxied_request():
                ok, err_status, err_msg = self._verify_tunnel_secret()
                if not ok:
                    self._send_json(err_status, {"error": err_msg})
                    return
            try:
                length = int(self.headers.get("Content-Length", "0") or "0")
                raw = self.rfile.read(min(length, 8192)) if length > 0 else b"{}"
                body = json.loads(raw.decode("utf-8") or "{}")
            except Exception:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON"})
                return
            from aiserve.analytics import record_query_feedback
            fb = body.get("feedback")
            fb_val = int(fb) if fb in (-1, 1) else None
            ok = record_query_feedback(
                client_query_id=str(body.get("queryId") or ""),
                user_sub=str(body.get("userSub") or ""),
                feedback=fb_val,
            )
            self._send_json(HTTPStatus.OK, {"ok": ok})
            return
        if route == "/api/session/unlock":
            load_dotenv(PROJECT_ROOT / ".env")
            auth_header = self.headers.get("Authorization") or ""
            id_token = auth_header[7:].strip() if auth_header.startswith("Bearer ") else ""
            if not id_token:
                try:
                    length = int(self.headers.get("Content-Length", "0") or "0")
                    raw = self.rfile.read(min(length, 16384)) if length > 0 else b"{}"
                    body = json.loads(raw.decode("utf-8") or "{}")
                    id_token = str(body.get("idToken") or "").strip()
                except Exception:
                    id_token = ""
            if not id_token:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Missing Google ID token"})
                return
            expected_cid = (
                os.getenv("GOOGLE_CLIENT_ID")
                or os.getenv("VITE_GOOGLE_CLIENT_ID")
                or ""
            ).strip()
            claims = _verify_google_id_token(id_token, expected_cid)
            if not claims:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Invalid or expired Google ID token"})
                return
            email = str(claims["email"])
            name = str(claims.get("name") or email.split("@")[0])
            from aiserve.analytics import upsert_user
            upsert_user(
                google_sub=str(claims.get("sub") or ""),
                email=email,
            )
            self._send_json(
                HTTPStatus.OK,
                {
                    "mode": "google_oauth",
                    "alg": "AES-256-GCM",
                    "kid": key_id_for(self._data_key),
                    "key_b64": base64.b64encode(self._data_key).decode("ascii"),
                    "user": {
                        "email": email,
                        "name": name,
                        "picture": claims.get("picture"),
                    },
                    "whitelistedSem4": _is_sem4_whitelisted(email),
                },
            )
            return
        if route == "/api/dev/unlock":
            payload = {
                "mode": "dev_localhost_only",
                "alg": "AES-256-GCM",
                "kid": key_id_for(self._data_key),
                "key_b64": base64.b64encode(self._data_key).decode("ascii"),
            }
            self._send_json(HTTPStatus.OK, payload)
            return
        if route == "/api/rag/chat":
            if self._is_proxied_request():
                ok, err_status, err_msg = self._verify_tunnel_secret()
                if not ok:
                    self._send_json(err_status, {"error": err_msg})
                    return
            try:
                length = int(self.headers.get("Content-Length", "0") or "0")
                if length > 32768:
                    self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "Payload too large"})
                    return
                raw = self.rfile.read(length) if length > 0 else b"{}"
                body = json.loads(raw.decode("utf-8") or "{}")
                message = str(body.get("message") or "").strip()
                if not message:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Mensaje vacío"})
                    return
                history_window = body.get("historyWindow")
                context = body.get("context")
                user_scope = body.get("userScope") if isinstance(body.get("userScope"), dict) else {}
                accept = (self.headers.get("Accept") or "").lower()
                want_stream = bool(body.get("stream")) or ("text/event-stream" in accept)

                if want_stream:
                    from aiserve.rag import call_bifrost_rag_stream

                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                    self.send_header("Connection", "close")
                    self.send_header("X-Accel-Buffering", "no")
                    self.end_headers()
                    for chunk in call_bifrost_rag_stream(
                        message=message,
                        history_window=history_window if isinstance(history_window, list) else None,
                        context=context if isinstance(context, dict) else None,
                        user_scope=user_scope,
                    ):
                        try:
                            self.wfile.write(chunk)
                            self.wfile.flush()
                        except (BrokenPipeError, ConnectionResetError):
                            break
                    return

                from aiserve.rag import call_bifrost_rag

                result = call_bifrost_rag(
                    message=message,
                    history_window=history_window if isinstance(history_window, list) else None,
                    context=context if isinstance(context, dict) else None,
                    user_scope=user_scope,
                )
                status = HTTPStatus.TOO_MANY_REQUESTS if result.get("quotaExceeded") else HTTPStatus.OK
                self._send_json(status, result)
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_GATEWAY, {"error": str(exc)})
            return
        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def log_message(self, format: str, *args: Any) -> None:
        print(f"[serve] {self.address_string()} - {format % args}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Localhost-only Cuadria export test server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    args = parser.parse_args(argv)

    if args.host not in ALLOWED_HOSTS:
        raise SystemExit(
            f"Refusing to bind dev unlock server to {args.host!r}. "
            "Use 127.0.0.1 or localhost (access remotely via SSH tunnel)."
        )

    key = load_or_create_data_key(create_if_missing=False)
    handler = partial(CuadriaDevHandler, directory=str(FRONTEND_DIR), data_key=key)
    server = ThreadingHTTPServer((args.host, args.port), handler)
    print(f"Serving {FRONTEND_DIR} on http://{args.host}:{args.port} (kid={key_id_for(key)})")
    print("Dev unlock endpoint: POST /api/dev/unlock (Google Login stand-in, localhost only)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
