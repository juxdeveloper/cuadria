"""Bifrost admin client for inspecting quotas, toggling providers, and reordering priority."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import re
from typing import Any

from dotenv import dotenv_values
import httpx

from aidata.paths import PROJECT_ROOT
from aidata.store import AIDataStore

DEFAULT_BIFROST_URL = "http://127.0.0.1:8080"
DEFAULT_BIFROST_ENV = Path.home() / ".bifrost" / ".env"
DEFAULT_VK_NAME = "chronos-ai"
DEFAULT_ROUTER_NAME = "chronos-priority-router"


@dataclass(frozen=True)
class ProviderSpec:
    """Canonical provider/model mapping for Chronos."""

    provider: str
    model: str
    label: str
    aliases: tuple[str, ...]
    short_rpm_default: int
    short_tpm_default: int
    short_tok_window: str = "1m"
    models: tuple[str, ...] = ()

    @property
    def rotation_models(self) -> tuple[str, ...]:
        """All models to rotate inside this provider in priority order."""
        return self.models if self.models else (self.model,)


PROVIDER_SPECS: tuple[ProviderSpec, ...] = (
    ProviderSpec(
        provider="ifm",
        model="IFM/K2-Horizon-375B-A23B",
        label="IFM",
        aliases=("ifm", "k2", "horizon", "ifm/k2-horizon-375b-a23b"),
        short_rpm_default=600,
        short_tpm_default=20_000_000,
        short_tok_window="24h",
    ),
    ProviderSpec(
        provider="nvidia-nim",
        model="qwen/qwen4-35b-a3b",
        label="NVIDIA NIM",
        aliases=(
            "nvidia-nim",
            "nvidia",
            "nim",
            "minimax",
            "qwen/qwen4-35b-a3b",
            "moonshotai/kimi-k3.1-pro",
            "z-ai/glm-5.3-flash",
            "z-ai/glm-5-3-flash",
            "minimaxai/minimax-m3.1-flash",
            "stepfun-ai/step-5-preview",
        ),
        short_rpm_default=40,
        short_tpm_default=10_000_000,
        short_tok_window="1m",
        models=(
            "qwen/qwen4-35b-a3b",
            "z-ai/glm-5.3-flash",
            "minimaxai/minimax-m3.1-flash",
            "stepfun-ai/step-5-preview",
            "moonshotai/kimi-k3.1-pro",
        ),
    ),
    ProviderSpec(
        provider="groq",
        model="qwen/qwen3.8-27b",
        label="Groq",
        aliases=("groq", "qwen", "qwen/qwen3.8-27b"),
        short_rpm_default=10,
        short_tpm_default=7_000,
        short_tok_window="1m",
    ),
    ProviderSpec(
        provider="gemini",
        model="gemini-3.5-flash-lite",
        label="Google AI Studio",
        aliases=("gemini", "google", "ai-studio", "aistudio", "google/gemini-3.5-flash-lite", "gemini-3.5-flash-lite", "google/gemini-3.1-flash-lite"),
        short_rpm_default=15,
        short_tpm_default=250_000,
        short_tok_window="1m",
    ),
    ProviderSpec(
        provider="axforge",
        model="glm-5.3-flash",
        label="AxForge",
        aliases=("axforge", "axforge.ai", "ax", "axforge/glm-5.3-flash"),
        short_rpm_default=30,
        short_tpm_default=100_000,
        short_tok_window="1m",
    ),
    ProviderSpec(
        provider="vaaya",
        model="deepseek/deepseek-v4-flash:free",
        label="Vaaya AI",
        aliases=("vaaya", "vaaya.ai", "vy", "vaaya/deepseek/deepseek-v4-flash:free"),
        short_rpm_default=28,
        short_tpm_default=100_000,
        short_tok_window="1m",
    ),
    ProviderSpec(
        provider="gonkabroker",
        model="zai-org/GLM-5.3-Flash",
        label="GonkaBroker",
        aliases=("gonkabroker", "gonka", "gb", "gonkabroker/zai-org/glm-5.3-flash"),
        short_rpm_default=6,
        short_tpm_default=10_000_000,
        short_tok_window="1m",
    ),
    ProviderSpec(
        provider="orcarouter",
        model="deepseek/deepseek-v4.1-flash-1214-free",
        label="OrcaRouter",
        aliases=("orcarouter", "orca", "orcarouter.ai", "orcarouter/deepseek/deepseek-v4.1-flash-1214-free"),
        short_rpm_default=10,
        short_tpm_default=10_000_000,
        short_tok_window="1m",
        models=(
            "deepseek/deepseek-v4.1-flash-1214-free",
            "z-ai/glm-5.3-flash-free",
        ),
    ),
    ProviderSpec(
        provider="tokenrouter",
        model="deepseek/deepseek-v4.1-flash-1214-free",
        label="TokenRouter",
        aliases=("tokenrouter", "tr", "tokenrouter.com", "tokenrouter/deepseek/deepseek-v4.1-flash-1214-free"),
        short_rpm_default=8,
        short_tpm_default=10_000_000,
        short_tok_window="1m",
    ),
    ProviderSpec(
        provider="radeon",
        model="GLM-5.3-Flash",
        label="AMD Radeon",
        aliases=("radeon", "amd", "amd-radeon", "radeon/glm-5.3-flash"),
        short_rpm_default=60,
        short_tpm_default=10_000_000,
        short_tok_window="1m",
    ),
    ProviderSpec(
        provider="modelscope",
        model="Qwen/Qwen4-35B-A3B",
        label="ModelScope",
        aliases=("modelscope", "ms", "modelscope/qwen/qwen4-35b-a3b"),
        short_rpm_default=10,
        short_tpm_default=10_000_000,
        short_tok_window="1m",
    ),
)

PROVIDER_BY_KEY: dict[str, ProviderSpec] = {s.provider: s for s in PROVIDER_SPECS}
DEFAULT_ORDER: list[str] = [s.provider for s in PROVIDER_SPECS]


_DURATION_RE = re.compile(r"(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?")
_ISO_FRAC_RE = re.compile(r"(\.\d{6})\d+")


def parse_duration_seconds(raw: str | None) -> float | None:
    """Parse Go-style duration strings like '1m', '1h', '24h', '1h30m' to seconds."""
    if not raw:
        return None
    s = raw.strip().lower()
    m = _DURATION_RE.fullmatch(s)
    if not m or not any(m.groups()):
        return None
    days, hours, mins, secs = m.groups()
    total = (
        (int(days) * 86400 if days else 0)
        + (int(hours) * 3600 if hours else 0)
        + (int(mins) * 60 if mins else 0)
        + (float(secs) if secs else 0.0)
    )
    return total if total > 0 else None


def parse_iso_utc(raw: str | None) -> datetime | None:
    """Parse ISO-8601 UTC timestamp (including Go nanosecond precision)."""
    if not raw:
        return None
    s = raw.strip()
    if s.startswith("0001-01-01"):
        return None
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    s = _ISO_FRAC_RE.sub(r"\1", s)
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def compute_reset_eta_seconds(
    last_reset_raw: str | None,
    duration_raw: str | None,
    *,
    now: datetime | None = None,
) -> float | None:
    """Seconds until the given rate-limit window resets (0.0 if already due)."""
    last_reset = parse_iso_utc(last_reset_raw)
    dur_s = parse_duration_seconds(duration_raw)
    if last_reset is None or dur_s is None:
        return None
    cur = now or datetime.now(timezone.utc)
    reset_at = last_reset + timedelta(seconds=dur_s)
    return max(0.0, (reset_at - cur).total_seconds())


def resolve_provider_alias(raw: str) -> str:
    """Resolve user-friendly alias (e.g. 'google', 'nvidia', 'qwen') to canonical provider key."""
    key = raw.strip().lower()
    if key in PROVIDER_BY_KEY:
        return key
    for spec in PROVIDER_SPECS:
        if key in spec.aliases:
            return spec.provider
        if key == f"{spec.provider}/{spec.model}".lower():
            return spec.provider
    valid = ", ".join(s.provider for s in PROVIDER_SPECS)
    raise ValueError(f"Unknown provider '{raw}'. Valid providers: {valid} (aliases: google, nvidia, qwen, k2)")


def _load_setup_token() -> str:
    tok = os.getenv("BIFROST_SETUP_TOKEN")
    if tok:
        return tok
    if DEFAULT_BIFROST_ENV.exists():
        vals = dotenv_values(DEFAULT_BIFROST_ENV)
        tok = vals.get("BIFROST_SETUP_TOKEN")
        if tok:
            return str(tok)
    raise RuntimeError(
        "BIFROST_SETUP_TOKEN not found in environment or ~/.bifrost/.env."
    )


def _load_bifrost_url() -> str:
    env_url = os.getenv("BIFROST_BASE_URL")
    if env_url:
        return env_url.rstrip("/")
    proj_env = PROJECT_ROOT / ".env"
    if proj_env.exists():
        vals = dotenv_values(proj_env)
        if vals.get("BIFROST_BASE_URL"):
            return str(vals["BIFROST_BASE_URL"]).rstrip("/")
    return DEFAULT_BIFROST_URL


def _update_project_env_model(model_value: str) -> None:
    """Keep `BIFROST_MODEL` in `.env` synchronized with the active Priority 1 model."""
    env_path = PROJECT_ROOT / ".env"
    if not env_path.exists():
        return
    lines = env_path.read_text(encoding="utf-8").splitlines()
    out: list[str] = []
    found = False
    for line in lines:
        if line.startswith("BIFROST_MODEL="):
            out.append(f"BIFROST_MODEL={model_value}")
            found = True
        else:
            out.append(line)
    if not found:
        out.append(f"BIFROST_MODEL={model_value}")
    env_path.write_text("\n".join(out) + "\n", encoding="utf-8")


class BifrostAdmin:
    """REST client for Bifrost governance (quotas, provider enable/disable, priority order)."""

    def __init__(self, base_url: str | None = None, setup_token: str | None = None) -> None:
        self.base_url = (base_url or _load_bifrost_url()).rstrip("/")
        self.setup_token = setup_token or _load_setup_token()
        self.headers = {
            "Content-Type": "application/json",
            "X-Bifrost-Setup-Token": self.setup_token,
        }

    def _get(self, path: str) -> dict[str, Any]:
        with httpx.Client(base_url=self.base_url, headers=self.headers, timeout=10.0) as client:
            resp = client.get(path)
            resp.raise_for_status()
            return resp.json()

    def _put(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        with httpx.Client(base_url=self.base_url, headers=self.headers, timeout=10.0) as client:
            resp = client.put(path, json=payload)
            resp.raise_for_status()
            return resp.json()

    def _post(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        with httpx.Client(base_url=self.base_url, headers=self.headers, timeout=10.0) as client:
            resp = client.post(path, json=payload)
            resp.raise_for_status()
            return resp.json()

    def _get_virtual_key(self) -> dict[str, Any]:
        data = self._get("/api/governance/virtual-keys")
        for vk in data.get("virtual_keys") or []:
            if vk.get("name") == DEFAULT_VK_NAME:
                return vk
        raise RuntimeError(f"Virtual key '{DEFAULT_VK_NAME}' not found in Bifrost.")

    def _get_routing_rule(self) -> dict[str, Any] | None:
        data = self._get("/api/governance/routing-rules")
        for rule in data.get("rules") or []:
            if rule.get("name") == DEFAULT_ROUTER_NAME:
                return rule
        return None

    def _get_provider_key_ids(self) -> dict[str, list[str]]:
        keys = self._get("/api/keys")
        by_prov: dict[str, list[str]] = {}
        if isinstance(keys, list):
            for k in keys:
                p = k.get("provider")
                kid = k.get("key_id")
                if p and kid:
                    by_prov.setdefault(str(p), []).append(str(kid))
        return by_prov

    def get_status(self, store: AIDataStore | None = None) -> dict[str, Any]:
        """Return merged provider status, priority order, and live RPM/TPM/RPD/TPD quotas."""
        vk = self._get_virtual_key()
        rule = self._get_routing_rule()
        mc_data = self._get("/api/governance/model-configs")
        model_configs = mc_data.get("model_configs") or []

        # Short-window limits from virtual key provider_configs
        vk_pc_by_prov: dict[str, dict[str, Any]] = {}
        for pc in vk.get("provider_configs") or []:
            vk_pc_by_prov[str(pc["provider"])] = pc

        # Long-window (24h / 30d / 720h) limits from model_configs (prefer active spec.model per provider)
        daily_by_prov: dict[str, dict[str, Any]] = {}
        for mc in model_configs:
            prov_key = str(mc.get("provider") or "")
            if mc.get("model_name") != "*" and prov_key:
                rl = mc.get("rate_limit") or {}
                req_d = parse_duration_seconds(rl.get("request_reset_duration"))
                tok_d = parse_duration_seconds(rl.get("token_reset_duration"))
                if (req_d is not None and req_d >= 86400) or (tok_d is not None and tok_d >= 86400):
                    spec = PROVIDER_BY_KEY.get(prov_key)
                    if prov_key not in daily_by_prov or (spec and mc.get("model_name") == spec.model):
                        daily_by_prov[prov_key] = rl

        # Determine active priority order from Bifrost routing rule
        active_order: list[str] = []
        if rule:
            for tgt in rule.get("targets") or []:
                p = tgt.get("provider")
                if p in PROVIDER_BY_KEY and p not in active_order:
                    active_order.append(str(p))
            for fb in rule.get("fallbacks") or []:
                prov = str(fb).split("/", 1)[0]
                if prov in PROVIDER_BY_KEY and prov not in active_order:
                    active_order.append(prov)

        # Merge with persisted full order (retains disabled providers' positions)
        saved_cfg = store.load_router_config() if store else {}
        saved_order = [p for p in (saved_cfg.get("order") or []) if p in PROVIDER_BY_KEY]
        full_order: list[str] = []
        for p in saved_order + active_order + DEFAULT_ORDER:
            if p not in full_order:
                full_order.append(p)

        # Determine enabled set from VK blacklist + routing rule presence
        disabled_saved = set(saved_cfg.get("disabled") or [])
        providers_out: list[dict[str, Any]] = []
        priority_num = 1
        for prov in full_order:
            spec = PROVIDER_BY_KEY[prov]
            pc = vk_pc_by_prov.get(prov) or {}
            blacklisted = pc.get("blacklisted_models") or []
            is_blacklisted = "*" in blacklisted
            if rule is not None:
                is_enabled = (prov in active_order) and not is_blacklisted
            else:
                is_enabled = (prov not in disabled_saved) and not is_blacklisted

            short_rl = pc.get("rate_limit") or {}
            daily_rl = daily_by_prov.get(prov) or {}
            now_utc = datetime.now(timezone.utc)

            s_req_used = short_rl.get("request_current_usage")
            s_req_max = short_rl.get("request_max_limit")
            s_req_win = short_rl.get("request_reset_duration")
            s_tok_used = short_rl.get("token_current_usage")
            s_tok_max = short_rl.get("token_max_limit")
            s_tok_win = short_rl.get("token_reset_duration")
            d_req_used = daily_rl.get("request_current_usage")
            d_req_max = daily_rl.get("request_max_limit")
            d_tok_used = daily_rl.get("token_current_usage")
            d_tok_max = daily_rl.get("token_max_limit")

            s_req_reset_s = compute_reset_eta_seconds(short_rl.get("request_last_reset"), s_req_win, now=now_utc)
            if prov == "ifm":
                # IFM daily quota resets at 00:00 UTC (2 keys x 10M = 20M/day)
                next_utc_midnight = (now_utc + timedelta(days=1)).replace(
                    hour=0, minute=0, second=0, microsecond=0
                )
                s_tok_reset_s = max(0.0, (next_utc_midnight - now_utc).total_seconds())
            else:
                s_tok_reset_s = compute_reset_eta_seconds(short_rl.get("token_last_reset"), s_tok_win, now=now_utc)
            d_req_dur = daily_rl.get("request_reset_duration")
            d_tok_dur = daily_rl.get("token_reset_duration")
            d_req_reset_s = compute_reset_eta_seconds(daily_rl.get("request_last_reset"), d_req_dur, now=now_utc)
            d_tok_reset_s = compute_reset_eta_seconds(daily_rl.get("token_last_reset"), d_tok_dur, now=now_utc)
            d_tok_dur_s = parse_duration_seconds(d_tok_dur)
            d_tok_is_monthly = d_tok_dur_s is not None and d_tok_dur_s > 86400
            d_tok_label = "TPD" if not d_tok_is_monthly else "30d"
            d_tok_short_tag = "d" if not d_tok_is_monthly else "30d"

            exhausted_items: list[tuple[str, float | None]] = []
            if s_req_max and s_req_used is not None and int(s_req_used) >= int(s_req_max):
                exhausted_items.append(("RPM", s_req_reset_s))
            if s_tok_max and s_tok_used is not None and int(s_tok_used) >= int(s_tok_max):
                exhausted_items.append(("TPH" if s_tok_win == "1h" else "TPM", s_tok_reset_s))
            if d_req_max and d_req_used is not None and int(d_req_used) >= int(d_req_max):
                exhausted_items.append(("RPD", d_req_reset_s))
            if d_tok_max and d_tok_used is not None and int(d_tok_used) >= int(d_tok_max):
                exhausted_items.append((d_tok_label, d_tok_reset_s))

            exhausted_reasons = [label for label, _ in exhausted_items]
            is_exhausted = bool(exhausted_reasons)

            # Determine ETA until more usable allowance becomes available
            if is_exhausted:
                # Must wait for ALL blocking exhausted limits to reset
                known_resets = [(label, secs) for label, secs in exhausted_items if secs is not None]
                if known_resets:
                    blk_label, blk_secs = max(known_resets, key=lambda x: x[1])
                    next_reset_s: float | None = blk_secs
                    next_reset_label: str | None = blk_label
                else:
                    next_reset_s, next_reset_label = None, None
            else:
                # Pick the soonest active window with non-zero usage (prefer hourly/short when used, else daily/monthly)
                candidates: list[tuple[str, float]] = []
                if s_tok_reset_s is not None and (s_tok_used or 0) > 0:
                    candidates.append(("h" if s_tok_win == "1h" else "m", s_tok_reset_s))
                elif s_req_reset_s is not None and (s_req_used or 0) > 0:
                    candidates.append(("m", s_req_reset_s))
                if not candidates:
                    if d_tok_reset_s is not None and (d_tok_used or 0) > 0:
                        candidates.append((d_tok_short_tag, d_tok_reset_s))
                    elif d_req_reset_s is not None and (d_req_used or 0) > 0:
                        candidates.append(("d", d_req_reset_s))
                if not candidates:
                    # Fallback: show long-window reset when idle so users know when quota refreshes
                    if d_tok_reset_s is not None:
                        candidates.append((d_tok_short_tag, d_tok_reset_s))
                    elif s_tok_reset_s is not None:
                        candidates.append(("h" if s_tok_win == "1h" else "m", s_tok_reset_s))
                if candidates:
                    next_reset_label, next_reset_s = min(candidates, key=lambda x: x[1])
                else:
                    next_reset_s, next_reset_label = None, None

            providers_out.append(
                {
                    "provider": prov,
                    "label": spec.label,
                    "model": spec.model,
                    "models": list(spec.rotation_models),
                    "bifrost_model": f"{prov}/{spec.model}",
                    "enabled": is_enabled,
                    "priority": priority_num if is_enabled else None,
                    "short_req_used": s_req_used,
                    "short_req_max": s_req_max,
                    "short_req_window": s_req_win,
                    "short_req_reset_s": s_req_reset_s,
                    "short_tok_used": s_tok_used,
                    "short_tok_max": s_tok_max,
                    "short_tok_window": s_tok_win,
                    "short_tok_reset_s": s_tok_reset_s,
                    "daily_req_used": d_req_used,
                    "daily_req_max": d_req_max,
                    "daily_req_reset_s": d_req_reset_s,
                    "daily_tok_used": d_tok_used,
                    "daily_tok_max": d_tok_max,
                    "daily_tok_window": d_tok_dur,
                    "daily_tok_reset_s": d_tok_reset_s,
                    "exhausted": is_exhausted,
                    "exhausted_reasons": exhausted_reasons,
                    "next_reset_s": next_reset_s,
                    "next_reset_label": next_reset_label,
                }
            )
            if is_enabled:
                priority_num += 1

        primary = next((p for p in providers_out if p["enabled"]), None)
        return {
            "router_name": DEFAULT_ROUTER_NAME,
            "router_enabled": bool(rule and rule.get("enabled")),
            "virtual_key_name": DEFAULT_VK_NAME,
            "primary_model": primary["bifrost_model"] if primary else None,
            "order": full_order,
            "providers": providers_out,
        }

    def apply_router_config(
        self,
        *,
        order: list[str],
        enabled_map: dict[str, bool],
        store: AIDataStore | None = None,
    ) -> dict[str, Any]:
        """Atomically update VK blacklist + priority routing rule + `.env` + DB state."""
        normalized_order: list[str] = []
        for p in order:
            if p in PROVIDER_BY_KEY and p not in normalized_order:
                normalized_order.append(p)
        for p in DEFAULT_ORDER:
            if p not in normalized_order:
                normalized_order.append(p)

        enabled_order = [p for p in normalized_order if enabled_map.get(p, True)]
        disabled_list = [p for p in normalized_order if not enabled_map.get(p, True)]
        if not enabled_order:
            raise ValueError("At least one provider must remain enabled.")

        vk = self._get_virtual_key()
        vk_id = str(vk["id"])
        existing_pcs = {str(pc["provider"]): pc for pc in (vk.get("provider_configs") or [])}
        key_ids_by_prov = self._get_provider_key_ids()
        known_in_bifrost = set(existing_pcs.keys()) | set(key_ids_by_prov.keys())

        # Only attach providers that actually exist in Bifrost yet
        enabled_order = [p for p in enabled_order if p in known_in_bifrost]
        if not enabled_order:
            raise ValueError("At least one registered Bifrost provider must remain enabled.")

        # Preserve existing rate_limit limits & key_ids losslessly; block disabled via blacklisted_models=['*']
        new_pcs: list[dict[str, Any]] = []
        for prov in normalized_order:
            if prov not in known_in_bifrost:
                continue
            spec = PROVIDER_BY_KEY[prov]
            prev = existing_pcs.get(prov) or {}
            prev_rl = prev.get("rate_limit") or {}
            rl_payload = {
                "request_max_limit": int(prev_rl.get("request_max_limit") or spec.short_rpm_default),
                "request_reset_duration": str(prev_rl.get("request_reset_duration") or "1m"),
                "token_max_limit": int(prev_rl.get("token_max_limit") or spec.short_tpm_default),
                "token_reset_duration": str(prev_rl.get("token_reset_duration") or spec.short_tok_window),
            }
            is_en = enabled_map.get(prov, True)
            new_pcs.append(
                {
                    "provider": prov,
                    "weight": 1.0,
                    "allow_all_keys": True,
                    "key_ids": key_ids_by_prov.get(prov, []),
                    "allowed_models": ["*"] if is_en else [],
                    "blacklisted_models": [] if is_en else ["*"],
                    "rate_limit": rl_payload,
                }
            )

        self._put(
            f"/api/governance/virtual-keys/{vk_id}",
            {
                "name": vk["name"],
                "is_active": True,
                "allow_all_providers": False,
                "provider_configs": new_pcs,
            },
        )

        # Build routing rule from enabled providers in priority order
        primary_prov = enabled_order[0]
        primary_spec = PROVIDER_BY_KEY[primary_prov]
        fallbacks: list[str] = [
            f"{primary_prov}/{m}" for m in primary_spec.rotation_models[1:]
        ]
        for p in enabled_order[1:]:
            for m in PROVIDER_BY_KEY[p].rotation_models:
                fallbacks.append(f"{p}/{m}")
        # Route ONLY the `chronos-router` alias through the priority router so explicit
        # per-provider calls from parallel workers target their assigned provider directly.
        cel_expr = "model == 'chronos-router'"

        rule_payload = {
            "name": DEFAULT_ROUTER_NAME,
            "description": f"Priority rotation: {' -> '.join(PROVIDER_BY_KEY[p].label for p in enabled_order)}",
            "enabled": True,
            "scope": "virtual_key",
            "scope_id": vk_id,
            "priority": 1,
            "cel_expression": cel_expr,
            "targets": [
                {
                    "provider": primary_prov,
                    "model": primary_spec.model,
                    "weight": 1.0,
                }
            ],
            "fallbacks": fallbacks,
        }

        existing_rule = self._get_routing_rule()
        if existing_rule:
            self._put(f"/api/governance/routing-rules/{existing_rule['id']}", rule_payload)
        else:
            self._post("/api/governance/routing-rules", rule_payload)

        # Persist full order & disabled list in PostgreSQL and sync `.env`
        if store is not None:
            store.save_router_config({"order": normalized_order, "disabled": disabled_list})

        primary_bifrost_model = f"{primary_prov}/{primary_spec.model}"
        _update_project_env_model(primary_bifrost_model)

        return self.get_status(store=store)

    def set_provider_enabled(
        self, provider_raw: str, enabled: bool, *, store: AIDataStore | None = None
    ) -> dict[str, Any]:
        target = resolve_provider_alias(provider_raw)
        cur = self.get_status(store=store)
        enabled_map = {p["provider"]: bool(p["enabled"]) for p in cur["providers"]}
        enabled_map[target] = enabled
        return self.apply_router_config(order=cur["order"], enabled_map=enabled_map, store=store)

    def set_priority_order(
        self, providers_raw: list[str], *, store: AIDataStore | None = None
    ) -> dict[str, Any]:
        if not providers_raw:
            raise ValueError("Provide at least one provider name in priority order.")
        resolved: list[str] = []
        for raw in providers_raw:
            for token in raw.split(","):
                token = token.strip()
                if not token:
                    continue
                p = resolve_provider_alias(token)
                if p not in resolved:
                    resolved.append(p)
        cur = self.get_status(store=store)
        enabled_map = {p["provider"]: bool(p["enabled"]) for p in cur["providers"]}
        # Ensure explicitly listed providers stay at front in given order; append any omitted ones after
        full_order = resolved + [p for p in cur["order"] if p not in resolved]
        return self.apply_router_config(order=full_order, enabled_map=enabled_map, store=store)
