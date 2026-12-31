"""Configuration storage for aiserve live RAG provider routing."""

from __future__ import annotations

from dataclasses import dataclass, field
import json
from pathlib import Path
from typing import Any

from aidata.bifrost_admin import PROVIDER_SPECS, resolve_provider_alias

PROJECT_ROOT = Path(__file__).resolve().parent.parent
AISERVE_DIR = PROJECT_ROOT / ".aiserve"
CONFIG_PATH = AISERVE_DIR / "config.json"
BENCH_PATH = AISERVE_DIR / "bench.json"
DAEMON_PID_PATH = AISERVE_DIR / "daemon.pid"
DAEMON_LOG_PATH = AISERVE_DIR / "daemon.log"
DAEMON_STOP_PATH = AISERVE_DIR / "daemon.stop"

# Independent aiserve profile (uses dedicated BIFROST_RAG_VIRTUAL_KEY, separate from aidata)
DEFAULT_ENABLED: list[str] = [
    "ifm",
    "radeon",
    "nvidia-nim",
    "gemini",
    "orcarouter",
    "tokenrouter",
    "gonkabroker",
    "vaaya",
]
DEFAULT_PROVIDER_ORDER: list[str] = list(DEFAULT_ENABLED) + [
    spec.provider for spec in PROVIDER_SPECS if spec.provider not in DEFAULT_ENABLED
]

DEFAULT_MAX_OUTPUT_TOKENS = 700
DEFAULT_TEMPERATURE = 0.25
DEFAULT_TIMEOUT_SECONDS = 10.0

_LOCAL_ALIASES: dict[str, str] = {
    "google": "gemini",
    "gem": "gemini",
    "nim": "nvidia-nim",
    "nvidia": "nvidia-nim",
    "orca": "orcarouter",
    "token": "tokenrouter",
    "gonka": "gonkabroker",
}

_CFG_CACHE_MTIME: int | None = None
_CFG_CACHE_VAL: AIServeConfig | None = None


def normalize_provider(raw: str) -> str:
    key = str(raw).strip().lower()
    if key in _LOCAL_ALIASES:
        return _LOCAL_ALIASES[key]
    return resolve_provider_alias(key)


@dataclass
class AIServeConfig:
    enabled_providers: list[str] = field(default_factory=lambda: list(DEFAULT_ENABLED))
    priority_order: list[str] = field(default_factory=lambda: list(DEFAULT_PROVIDER_ORDER))
    max_output_tokens: int = DEFAULT_MAX_OUTPUT_TOKENS
    temperature: float = DEFAULT_TEMPERATURE
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS

    def to_dict(self) -> dict[str, Any]:
        return {
            "enabled_providers": self.enabled_providers,
            "priority_order": self.priority_order,
            "max_output_tokens": self.max_output_tokens,
            "temperature": self.temperature,
            "timeout_seconds": self.timeout_seconds,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> AIServeConfig:
        enabled = [
            normalize_provider(str(p))
            for p in data.get("enabled_providers", DEFAULT_ENABLED)
        ]
        order = [
            normalize_provider(str(p))
            for p in data.get("priority_order", DEFAULT_PROVIDER_ORDER)
        ]
        for spec in PROVIDER_SPECS:
            if spec.provider not in order:
                order.append(spec.provider)
        seen: set[str] = set()
        dedup_order = [p for p in order if not (p in seen or seen.add(p))]
        seen_en: set[str] = set()
        dedup_enabled = [p for p in enabled if not (p in seen_en or seen_en.add(p))]
        return cls(
            enabled_providers=dedup_enabled,
            priority_order=dedup_order,
            max_output_tokens=int(data.get("max_output_tokens", DEFAULT_MAX_OUTPUT_TOKENS)),
            temperature=float(data.get("temperature", DEFAULT_TEMPERATURE)),
            timeout_seconds=float(data.get("timeout_seconds", DEFAULT_TIMEOUT_SECONDS)),
        )

    def ordered_enabled(self) -> list[str]:
        en = set(self.enabled_providers)
        return [p for p in self.priority_order if p in en]


def load_config() -> AIServeConfig:
    global _CFG_CACHE_MTIME, _CFG_CACHE_VAL
    if not CONFIG_PATH.exists():
        return AIServeConfig()
    try:
        mtime = CONFIG_PATH.stat().st_mtime_ns
        if _CFG_CACHE_VAL is not None and _CFG_CACHE_MTIME == mtime:
            return _CFG_CACHE_VAL
        raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            cfg = AIServeConfig.from_dict(raw)
            _CFG_CACHE_MTIME = mtime
            _CFG_CACHE_VAL = cfg
            return cfg
    except Exception:
        pass
    return AIServeConfig()


def save_config(cfg: AIServeConfig) -> Path:
    global _CFG_CACHE_MTIME, _CFG_CACHE_VAL
    AISERVE_DIR.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps(cfg.to_dict(), indent=2) + "\n", encoding="utf-8")
    _CFG_CACHE_MTIME = CONFIG_PATH.stat().st_mtime_ns
    _CFG_CACHE_VAL = cfg
    return CONFIG_PATH


def get_provider_model(provider: str) -> str:
    norm = normalize_provider(provider)
    for spec in PROVIDER_SPECS:
        if spec.provider == norm:
            return f"{spec.provider}/{spec.model}"
    return norm
