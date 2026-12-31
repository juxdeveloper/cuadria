"""Lightweight async HTTP client for routing LLM inference through Bifrost."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import json
import logging
import re
from typing import Any

import httpx
from pydantic import ValidationError

from cuadria_ai.schemas import ProfessorAnalysisOutput, build_openai_response_format

logger = logging.getLogger(__name__)


class BifrostError(RuntimeError):
    """Base error raised when calling the Bifrost inference gateway."""


class BifrostAuthError(BifrostError):
    """Raised when Bifrost rejects authentication (e.g., missing/invalid x-bf-vk)."""


@dataclass(frozen=True)
class InferenceResult:
    """Validated analysis result plus routing and token telemetry."""

    analysis: ProfessorAnalysisOutput
    requested_model: str
    resolved_model: str
    provider: str | None
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    latency_ms: float | None


def extract_json_object(raw_content: str) -> dict[str, Any]:
    """Extract and parse a JSON object from raw LLM content (handles Markdown fences)."""
    text = raw_content.strip()
    if not text:
        raise ValueError("LLM returned empty content")

    # Strip ```json ... ``` fences if present
    fence_match = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, flags=re.DOTALL | re.IGNORECASE)
    if fence_match:
        text = fence_match.group(1).strip()

    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        # Fallback: locate outermost {...} block
        start = text.find("{")
        end = text.rfind("}")
        if start == -1 or end == -1 or end <= start:
            raise
        parsed = json.loads(text[start : end + 1])

    if not isinstance(parsed, dict):
        raise ValueError(f"Expected JSON object, got {type(parsed).__name__}")
    return parsed


class BifrostClient:
    """Async OpenAI-compatible client targeting a running Bifrost daemon."""

    def __init__(
        self,
        *,
        base_url: str = "http://127.0.0.1:8080",
        virtual_key: str | None = None,
        api_key: str | None = None,
        timeout_seconds: float = 120.0,
        max_retries: int = 3,
        temperature: float = 0.1,
        reasoning_effort: str | None = "high",
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.virtual_key = virtual_key
        self.api_key = api_key
        self.timeout_seconds = timeout_seconds
        self.max_retries = max_retries
        self.temperature = temperature
        self.reasoning_effort = reasoning_effort
        self._transport = transport
        self._client: httpx.AsyncClient | None = None

    def _build_headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.virtual_key:
            headers["x-bf-vk"] = self.virtual_key
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return headers

    async def __aenter__(self) -> BifrostClient:
        self._client = httpx.AsyncClient(
            base_url=self.base_url,
            headers=self._build_headers(),
            timeout=httpx.Timeout(self.timeout_seconds, connect=10.0),
            transport=self._transport,
        )
        return self

    async def __aexit__(self, *_: Any) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def check_health(self) -> dict[str, Any]:
        """Verify the Bifrost daemon is reachable via `/health`."""
        assert self._client is not None, "Use BifrostClient inside `async with`"
        resp = await self._client.get("/health")
        resp.raise_for_status()
        return resp.json()

    async def analyze_professor(
        self,
        *,
        model: str,
        messages: list[dict[str, str]],
        use_strict_schema: bool = True,
    ) -> InferenceResult:
        """Send chat completion request to Bifrost and return validated analysis."""
        assert self._client is not None, "Use BifrostClient inside `async with`"

        response_formats: list[dict[str, Any] | None] = (
            [build_openai_response_format(), {"type": "json_object"}, None]
            if use_strict_schema
            else [{"type": "json_object"}, None]
        )

        last_error: Exception | None = None
        effort_to_send = self.reasoning_effort

        for fmt_idx, resp_format in enumerate(response_formats):
            payload: dict[str, Any] = {
                "model": model,
                "messages": messages,
                "temperature": self.temperature,
            }
            if effort_to_send is not None:
                payload["reasoning_effort"] = effort_to_send
            if resp_format is not None:
                payload["response_format"] = resp_format

            try:
                data, headers = await self._post_with_retries("/v1/chat/completions", payload)
            except BifrostAuthError:
                raise
            except BifrostError as exc:
                err_str = str(exc)
                # If upstream rejects reasoning_effort (e.g. xhigh/max or unsupported), retry gracefully
                if effort_to_send is not None and _is_reasoning_effort_rejection(err_str):
                    fallback_effort = "high" if effort_to_send in ("xhigh", "max") else None
                    logger.warning(
                        "Model %s rejected reasoning_effort=%r; retrying with %r (%s)",
                        model,
                        effort_to_send,
                        fallback_effort,
                        err_str,
                    )
                    effort_to_send = fallback_effort
                    if effort_to_send is not None:
                        payload["reasoning_effort"] = effort_to_send
                    else:
                        payload.pop("reasoning_effort", None)
                    try:
                        data, headers = await self._post_with_retries("/v1/chat/completions", payload)
                    except BifrostError as exc2:
                        if fmt_idx < len(response_formats) - 1 and _is_format_rejection(str(exc2)):
                            last_error = exc2
                            continue
                        raise
                # If upstream rejects json_schema/json_object (400/422), try next format
                elif fmt_idx < len(response_formats) - 1 and _is_format_rejection(err_str):
                    logger.warning(
                        "Model %s rejected response_format=%s; falling back (%s)",
                        model,
                        resp_format.get("type") if resp_format else None,
                        err_str,
                    )
                    last_error = exc
                    continue
                else:
                    raise

            choices = data.get("choices") or []
            if not choices:
                raise BifrostError(f"Bifrost returned no choices: {json.dumps(data)[:300]}")

            message = choices[0].get("message") or {}
            content = message.get("content") or ""
            if isinstance(content, list):
                content = "".join(
                    part.get("text", "") for part in content if isinstance(part, dict)
                )

            try:
                parsed_json = extract_json_object(content)
                analysis = ProfessorAnalysisOutput.model_validate(parsed_json)
            except (json.JSONDecodeError, ValueError, ValidationError) as exc:
                last_error = exc
                logger.warning(
                    "Invalid JSON/schema from model %s (format=%s): %s",
                    model,
                    resp_format.get("type") if resp_format else None,
                    exc,
                )
                if fmt_idx < len(response_formats) - 1:
                    continue
                raise BifrostError(f"Failed to validate LLM output: {exc}") from exc

            usage = data.get("usage") or {}
            resolved_model = (
                headers.get("x-bifrost-resolved-model")
                or data.get("model")
                or model
            )
            provider = headers.get("x-bifrost-provider")
            latency_raw = headers.get("x-bifrost-latency-ms") or headers.get(
                "x-bifrost-upstream-latency-ms"
            )
            latency_ms = float(latency_raw) if latency_raw and _is_float(latency_raw) else None

            return InferenceResult(
                analysis=analysis,
                requested_model=model,
                resolved_model=resolved_model,
                provider=provider,
                prompt_tokens=int(usage.get("prompt_tokens") or 0),
                completion_tokens=int(usage.get("completion_tokens") or 0),
                total_tokens=int(usage.get("total_tokens") or 0),
                latency_ms=latency_ms,
            )

        raise BifrostError(f"All response_format attempts failed: {last_error}")

    async def _post_with_retries(
        self,
        path: str,
        payload: dict[str, Any],
    ) -> tuple[dict[str, Any], httpx.Headers]:
        assert self._client is not None
        backoff = 1.5

        for attempt in range(1, self.max_retries + 1):
            try:
                resp = await self._client.post(path, json=payload)
            except (httpx.TimeoutException, httpx.ConnectError, httpx.RemoteProtocolError) as exc:
                if attempt >= self.max_retries:
                    raise BifrostError(f"Network error talking to Bifrost at {self.base_url}: {exc}") from exc
                logger.warning("Transient network error (attempt %d/%d): %s", attempt, self.max_retries, exc)
                await asyncio.sleep(backoff * attempt)
                continue

            if resp.status_code in (401, 403):
                detail = _extract_error_message(resp)
                raise BifrostAuthError(
                    f"Bifrost authentication failed (HTTP {resp.status_code}): {detail}"
                )

            if resp.status_code == 429 or resp.status_code >= 500:
                detail = _extract_error_message(resp)
                if attempt >= self.max_retries:
                    raise BifrostError(
                        f"Bifrost request failed after {attempt} attempts (HTTP {resp.status_code}): {detail}"
                    )
                delay = _retry_delay_seconds(resp.headers, default=backoff * attempt)
                logger.warning(
                    "Bifrost HTTP %d (attempt %d/%d), retrying in %.1fs: %s",
                    resp.status_code,
                    attempt,
                    self.max_retries,
                    delay,
                    detail,
                )
                await asyncio.sleep(delay)
                continue

            if resp.status_code >= 400:
                detail = _extract_error_message(resp)
                raise BifrostError(f"Bifrost HTTP {resp.status_code}: {detail}")

            return resp.json(), resp.headers

        raise BifrostError("Unreachable retry loop exit")


def _extract_error_message(resp: httpx.Response) -> str:
    try:
        body = resp.json()
        if isinstance(body, dict):
            err = body.get("error")
            if isinstance(err, dict) and err.get("message"):
                return str(err["message"])
            if err:
                return str(err)
            return json.dumps(body, ensure_ascii=False)[:400]
    except Exception:
        pass
    return resp.text[:400]


def _is_reasoning_effort_rejection(error_text: str) -> bool:
    lower = error_text.lower()
    return "reasoning_effort" in lower or "reasoning effort" in lower or "thinking" in lower


def _is_format_rejection(error_text: str) -> bool:
    lower = error_text.lower()
    return any(
        needle in lower
        for needle in (
            "response_format",
            "json_schema",
            "structured output",
            "not supported",
            "unsupported",
            "invalid_request_error",
            "http 400",
            "http 422",
        )
    )


def _retry_delay_seconds(headers: httpx.Headers, default: float) -> float:
    retry_ms = headers.get("x-bifrost-retry-after-ms")
    if retry_ms and _is_float(retry_ms):
        return max(0.5, min(float(retry_ms) / 1000.0, 60.0))
    retry_after = headers.get("retry-after")
    if retry_after and _is_float(retry_after):
        return max(0.5, min(float(retry_after), 60.0))
    return default


def _is_float(value: str) -> bool:
    try:
        float(value)
        return True
    except ValueError:
        return False
