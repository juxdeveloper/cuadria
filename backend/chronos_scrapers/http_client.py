"""Resilient HTTP client with rate limiting, retries, TLS control, and cookie jar."""

from __future__ import annotations

import gzip
import http.cookiejar
import json
import logging
import random
import ssl
import threading
import time
from typing import Any
import urllib.error
import urllib.parse
import urllib.request

LOGGER = logging.getLogger(__name__)

DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


class HttpClientError(RuntimeError):
    """Raised when an HTTP request fails after all retries."""

    def __init__(self, message: str, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class ResilientHttpClient:
    """Minimal, dependency-free HTTP client built on Python's stdlib.

    Features:
    - Rate limiting (requests/sec + optional jitter)
    - Exponential backoff retries on transient 429/5xx/network errors
    - Optional cookie persistence (`use_cookies=True`)
    - Optional TLS verification bypass for UNAM portals with broken cert chains
    - Automatic gzip decompression and NUL-byte stripping
    - Immediate abort when `stop_event` is set (SIGINT/SIGTERM)
    """

    RETRYABLE_STATUSES = {408, 429, 500, 502, 503, 504}

    def __init__(
        self,
        *,
        rate_limit_rps: float = 2.0,
        min_delay: float | None = None,
        max_delay: float | None = None,
        timeout: float = 30.0,
        max_retries: int = 3,
        backoff_base: float = 1.5,
        verify_tls: bool = True,
        use_cookies: bool = False,
        default_headers: dict[str, str] | None = None,
        stop_event: threading.Event | None = None,
    ) -> None:
        self.timeout = timeout
        self.max_retries = max_retries
        self.backoff_base = backoff_base
        self.stop_event = stop_event or threading.Event()
        self._last_request_at = 0.0

        if min_delay is not None and max_delay is not None:
            self.min_delay = min_delay
            self.max_delay = max_delay
        elif rate_limit_rps > 0:
            interval = 1.0 / rate_limit_rps
            self.min_delay = interval
            self.max_delay = interval * 1.15
        else:
            self.min_delay = 0.0
            self.max_delay = 0.0

        self.default_headers: dict[str, str] = {
            "User-Agent": DEFAULT_USER_AGENT,
            "Accept-Encoding": "gzip",
        }
        if default_headers:
            self.default_headers.update(default_headers)

        handlers: list[Any] = []
        if not verify_tls:
            ctx = ssl.create_default_context()
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
            handlers.append(urllib.request.HTTPSHandler(context=ctx))
        if use_cookies:
            self.cookie_jar = http.cookiejar.CookieJar()
            handlers.append(urllib.request.HTTPCookieProcessor(self.cookie_jar))
        else:
            self.cookie_jar = None

        self._opener = urllib.request.build_opener(*handlers)

    def _sleep(self, seconds: float) -> None:
        if seconds <= 0:
            return
        if self.stop_event.wait(seconds):
            raise KeyboardInterrupt("Scraper interrupted during wait")

    def _pace(self) -> None:
        if self._last_request_at > 0 and self.max_delay > 0:
            delay = random.uniform(self.min_delay, self.max_delay)
            remaining = delay - (time.monotonic() - self._last_request_at)
            if remaining > 0:
                self._sleep(remaining)

    def request_bytes(
        self,
        url: str,
        *,
        method: str = "GET",
        headers: dict[str, str] | None = None,
        data: bytes | None = None,
        timeout: float | None = None,
    ) -> tuple[str, bytes]:
        """Execute an HTTP request with pacing and retries. Returns (final_url, raw_bytes)."""
        req_headers = dict(self.default_headers)
        if headers:
            req_headers.update(headers)

        eff_timeout = timeout or self.timeout
        last_exc: Exception | None = None

        for attempt in range(1, self.max_retries + 1):
            if self.stop_event.is_set():
                raise KeyboardInterrupt("Scraper interrupted before request")

            self._pace()
            req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
            try:
                with self._opener.open(req, timeout=eff_timeout) as resp:
                    self._last_request_at = time.monotonic()
                    raw = resp.read()
                    if (resp.headers.get("Content-Encoding") or "").lower() == "gzip":
                        raw = gzip.decompress(raw)
                    return resp.geturl(), raw
            except urllib.error.HTTPError as exc:
                self._last_request_at = time.monotonic()
                last_exc = exc
                if exc.code not in self.RETRYABLE_STATUSES or attempt == self.max_retries:
                    err_snippet = exc.read().decode("utf-8", errors="replace")[:300]
                    raise HttpClientError(
                        f"HTTP {exc.code} for {url}: {err_snippet}",
                        status_code=exc.code,
                    ) from exc
                wait_s = self.backoff_base * (2 ** (attempt - 1)) + random.uniform(0, 0.5)
                LOGGER.warning("HTTP %d on %s (attempt %d/%d); retrying in %.1fs", exc.code, url, attempt, self.max_retries, wait_s)
                self._sleep(wait_s)
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                self._last_request_at = time.monotonic()
                last_exc = exc
                if attempt == self.max_retries:
                    raise HttpClientError(f"Network error for {url}: {exc}") from exc
                wait_s = self.backoff_base * (2 ** (attempt - 1)) + random.uniform(0, 0.5)
                LOGGER.warning("Network error on %s (%s) (attempt %d/%d); retrying in %.1fs", url, exc, attempt, self.max_retries, wait_s)
                self._sleep(wait_s)

        raise HttpClientError(f"Request failed for {url}: {last_exc}")

    def get_text(
        self,
        url: str,
        *,
        encoding: str = "utf-8",
        strip_nul: bool = False,
        headers: dict[str, str] | None = None,
        timeout: float | None = None,
    ) -> tuple[str, str]:
        """GET a URL and decode its body as text. Returns (final_url, text)."""
        final_url, raw = self.request_bytes(url, method="GET", headers=headers, timeout=timeout)
        if strip_nul:
            raw = raw.replace(b"\x00", b"")
        return final_url, raw.decode(encoding, errors="replace")

    def post_form_text(
        self,
        url: str,
        form_data: dict[str, str],
        *,
        encoding: str = "utf-8",
        headers: dict[str, str] | None = None,
        timeout: float | None = None,
    ) -> tuple[str, str]:
        """POST URL-encoded form data and return (final_url, text)."""
        encoded = urllib.parse.urlencode(form_data).encode("utf-8")
        req_headers = {"Content-Type": "application/x-www-form-urlencoded"}
        if headers:
            req_headers.update(headers)
        final_url, raw = self.request_bytes(
            url, method="POST", headers=req_headers, data=encoded, timeout=timeout
        )
        return final_url, raw.decode(encoding, errors="replace")

    def request_json(
        self,
        url: str,
        *,
        method: str = "GET",
        headers: dict[str, str] | None = None,
        body: dict[str, Any] | None = None,
        timeout: float | None = None,
    ) -> Any:
        """Execute a JSON HTTP request and parse the response."""
        req_headers = dict(headers or {})
        raw_body: bytes | None = None
        if body is not None:
            raw_body = json.dumps(body, ensure_ascii=False).encode("utf-8")
            req_headers.setdefault("Content-Type", "application/json")
        _, raw = self.request_bytes(
            url, method=method, headers=req_headers, data=raw_body, timeout=timeout
        )
        try:
            return json.loads(raw.decode("utf-8", errors="replace"))
        except json.JSONDecodeError as exc:
            raise HttpClientError(f"Invalid JSON from {url}: {exc}") from exc
