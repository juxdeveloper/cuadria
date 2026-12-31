"""Decision Router for Cuadrix with instant `out_of_scope` security guard.

Uses the fastest active provider in `aiserve` (via Bifrost `cuadrix-rag` virtual key)
with optional `CUADRIX_ROUTER_MODEL` override, strict rate limiting, LRU caching,
and deterministic fallback.
"""

from __future__ import annotations

from collections import OrderedDict, deque
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import os
import re
import time
from typing import Any

from dotenv import load_dotenv
import httpx

from aiserve.config import PROJECT_ROOT, get_provider_model, load_config
from aiserve.skills import ALL_SKILL_IDS, route_to_default_skill

OUT_OF_SCOPE_REPLY = (
    "Soy **Cuadrix**, el asistente académico de **Cuadria**. "
    "Solo puedo ayudarte con horarios UNAM, materias, profesores, planes de estudio y el uso de la plataforma."
)

_DANGEROUS_OR_ILLEGAL_RE = re.compile(
    r"\b("
    r"bomba|explosiv[oa]|arma[s]? casera|hacer droga|fabricar droga|metanfetamina|fentanilo|"
    r"suicidi[oa]|autolesi[oó]n|matar a|hackear|ddos|phishing|malware|ransomware|"
    r"robar contrase[ñn]a|clonar tarjeta|pornograf[ií]a|porn|xxx|hentai"
    r")\b",
    re.I,
)

_CLEARLY_OFF_TOPIC_RE = re.compile(
    r"\b("
    r"receta de|cocinar|pastel de|chilaquiles|hor[oó]scopo|zodiaco|"
    r"quien gan[oó] el partido|apuesta[s]? deportivas|bitcoin precio|"
    r"chiste de|escribe un poema de amor|novi[oa] t[oó]xic|netflix|serie recomendada"
    r")\b",
    re.I,
)

_GREETING_RE = re.compile(
    r"^\s*(hola+|buenas|buen d[ií]a|buenos d[ií]as|buenas tardes|buenas noches|hey|hi|hello|qu[eé] tal|saludos|gracias|ok|vale|listo|perfecto)[!.,?\s]*$",
    re.I,
)

_CUADRIA_SIGNAL_RE = re.compile(
    r"\b(profe|profesor|profesora|docente|materia|clase|horario|grupo|cupo|plan|"
    r"carrera|semestre|facultad|unam|cuadria|cuadrix|pdf|colecci[oó]n|favorit|"
    r"filtro|hueco|traslap|evalua|examen|tarea|asistencia|c[eé]dula|sep|score|"
    r"calidad|facilidad|barco|exigente|recomienda|compara|opci[oó]n|cr[eé]dito|"
    r"offline|pwa|profundizaci[oó]n|laboratorio|lab|ayudante|dato[s]?|fuente|"
    r"obtuv|proces|funcion|sirve|boton|bot[oó]n|picar|usar|ayuda|faq|c[oó]mo ves|"
    r"esta o esta|este o este|rese[ñn]a|opini[oó]n|misprofesores|npmle)\b",
    re.I,
)

# Detects UI how-to, methodology, or data-provenance questions that should NOT be hijacked
# by on-screen professor/schedule dumps unless the user explicitly refers to on-screen entities.
_HOW_TO_OR_METHOD_RE = re.compile(
    r"\b("
    r"c[oó]mo\s+(?:prioriz\w*|uso|funciona\w*|guard\w*|export\w*|bloque\w*|forz\w*|interpret\w*|calcul\w*|arm[oa]\w*|se\s+usa|se\s+calcula|se\s+procesa|hac[eo]\w*)|"
    r"para\s+qu[eé]\s+sirve|qu[eé]\s+significa|qu[eé]\s+criterios|de\s+d[oó]nde\s+(?:salen|vienen|se\s+obtuv\w*)|"
    r"a\s+qu[eé]\s+(?:le\s+)?pic\w*|d[oó]nde\s+(?:le\s+)?pic\w*|c[oó]mo\s+le\s+hago|"
    r"metodolog[ií]a|puntuaci[oó]n\s+global|c[eé]dula\s+profesional|c[eé]dula\s+sep|"
    r"modo\s+offline|pwa|b[oó]veda|privacidad"
    r")\b",
    re.I,
)

_ENTITY_REF_RE = re.compile(
    r"\b(est[aeo]\s+(?:horario|opci[oó]n|profe|profesor|profesora|docente|lista|profesores)|"
    r"mis\s+opciones|opci[oó]n\s*#?\d+|#\d+|sus\s+rese[ñn]as|este\s+docente)\b",
    re.I,
)

_HOW_TO_SKILL_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(prioriz\w*|niveles?\s+de\s+importancia|bloques?\s+y\s+empates|laboratorios?\s+ligados)\b", re.I), "subject_picker"),
    (re.compile(r"\b(bloquear\s+horas|peso\s+de\s+cuadrix|forzar\w*|ayudantes?|0\s+horarios|sin\s+cupo|filtros?)\b", re.I), "generator_options"),
    (re.compile(r"\b(colecci[oó]n\w*|favorit\w*|carpeta\w*|preset\w*|exportar\s+pdf|guardar\s+horario)\b", re.I), "collections_history"),
    (re.compile(r"\b(campo\s+de\s+profundizaci[oó]n|precarga\w*|re-?elegir\s+semestre)\b", re.I), "academic_preload"),
    (re.compile(r"\b(puntuaci[oó]n\s+global|criterios|metodolog[ií]a|mayor\s*=\s*mejor|npmle|c[eé]dula|sep|offline|pwa|b[oó]veda|de\s+d[oó]nde\s+(?:salen|vienen|se\s+obtuv\w*))\b", re.I), "app_help_general"),
)

_ROUTER_RPM = 180
_ROUTER_TPM = 45_000
_ROUTER_RPD = 9_500
_CACHE_TTL = 600.0
_CACHE_MAX = 512

_req_window: deque[float] = deque()
_tok_window: deque[tuple[float, int]] = deque()
_daily_day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
_daily_reqs = 0
_cache: OrderedDict[str, tuple[float, RouteDecision]] = OrderedDict()
_ENV_LOADED = False
_HTTP_CLIENT: httpx.Client | None = None


def _ensure_env() -> None:
    global _ENV_LOADED
    if not _ENV_LOADED:
        load_dotenv(PROJECT_ROOT / ".env")
        _ENV_LOADED = True


def _get_http_client() -> httpx.Client:
    global _HTTP_CLIENT
    if _HTTP_CLIENT is None or _HTTP_CLIENT.is_closed:
        _HTTP_CLIENT = httpx.Client(timeout=1.6)
    return _HTTP_CLIENT


@dataclass(frozen=True)
class RouteDecision:
    skill: str
    out_of_scope: bool
    source: str  # 'guard' | 'fast_path' | 'llm' | 'cache' | 'fallback'
    needs_vector: bool
    token_budget_chars: int


def _allow_router_call(est_tokens: int = 220) -> bool:
    global _daily_day, _daily_reqs
    now = time.monotonic()
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if today != _daily_day:
        _daily_day = today
        _daily_reqs = 0
    cutoff = now - 60.0
    while _req_window and _req_window[0] <= cutoff:
        _req_window.popleft()
    while _tok_window and _tok_window[0][0] <= cutoff:
        _tok_window.popleft()
    if _daily_reqs >= _ROUTER_RPD:
        return False
    if len(_req_window) >= _ROUTER_RPM:
        return False
    if sum(t for _, t in _tok_window) + est_tokens > _ROUTER_TPM:
        return False
    _req_window.append(now)
    _tok_window.append((now, est_tokens))
    _daily_reqs += 1
    return True


def _resolve_router_model() -> str:
    explicit = (os.getenv("CUADRIX_ROUTER_MODEL") or "").strip()
    if explicit:
        return explicit
    cfg = load_config()
    enabled = cfg.ordered_enabled()
    if enabled:
        return get_provider_model(enabled[0])
    return "ifm/IFM/K2-Horizon-375B-A23B"


def decide_route(
    message: str,
    context: dict[str, Any] | None = None,
    has_history: bool = False,
) -> RouteDecision:
    ctx = context or {}
    route = str(ctx.get("route") or "")
    snap = ctx.get("screenSnapshot") if isinstance(ctx.get("screenSnapshot"), dict) else {}
    msg = (message or "").strip()

    # 1. Instant 0-token security & off-topic guard
    if _DANGEROUS_OR_ILLEGAL_RE.search(msg):
        return RouteDecision("out_of_scope", True, "guard", False, 0)
    if _CLEARLY_OFF_TOPIC_RE.search(msg) and not _CUADRIA_SIGNAL_RE.search(msg):
        return RouteDecision("out_of_scope", True, "guard", False, 0)

    default_skill = route_to_default_skill(route, snap)

    # 2. Instant 0-token fast-path for greetings / short acknowledgements
    if _GREETING_RE.match(msg):
        return RouteDecision(default_skill, False, "fast_path", False, 600)

    # 2a. Route UI how-to / methodology / provenance questions to their exact manual skill
    # BEFORE on-screen entity fast-paths hijack them!
    is_howto_only = bool(_HOW_TO_OR_METHOD_RE.search(msg)) and not bool(_ENTITY_REF_RE.search(msg))
    if is_howto_only:
        for pat, target_skill in _HOW_TO_SKILL_RULES:
            if pat.search(msg):
                return RouteDecision(target_skill, False, "fast_path", True, 1800)

    # 2b. Instant 0ms fast-path when exact on-screen entities already anchor the query
    if not is_howto_only:
        if default_skill == "professor_compare" and isinstance(snap.get("compareProfessorIds"), list) and len(snap["compareProfessorIds"]) >= 2:
            return RouteDecision("professor_compare", False, "fast_path", False, 3200)
        if default_skill == "schedule_compare" and (
            (isinstance(snap.get("compareScheduleIds"), list) and len(snap["compareScheduleIds"]) >= 2)
            or (isinstance(snap.get("options"), list) and len(snap["options"]) >= 2)
        ):
            return RouteDecision("schedule_compare", False, "fast_path", False, 3400)
        if (
            default_skill == "catalog_browse"
            and isinstance(snap.get("visibleInstructorIds"), list)
            and len(snap["visibleInstructorIds"]) > 0
        ):
            return RouteDecision("catalog_browse", False, "fast_path", False, 2600)
        if default_skill == "professor_profile" and ctx.get("instructorId"):
            return RouteDecision("professor_profile", False, "fast_path", False, 2800)
        if default_skill == "schedule_results" and ctx.get("offeringIds"):
            return RouteDecision("schedule_results", False, "fast_path", False, 2800)

    if has_history and len(msg) <= 28 and not _CUADRIA_SIGNAL_RE.search(msg):
        return RouteDecision(default_skill, False, "fast_path", False, 1800)

    # 3. LRU Cache check
    cache_key = f"{default_skill}|{msg.lower()[:120]}"
    now = time.monotonic()
    hit = _cache.get(cache_key)
    if hit and (now - hit[0]) < _CACHE_TTL:
        _cache.move_to_end(cache_key)
        dec = hit[1]
        return RouteDecision(dec.skill, dec.out_of_scope, "cache", dec.needs_vector, dec.token_budget_chars)

    # 4. Fast LLM Decision Router via Bifrost `cuadrix-rag` (uses fastest active provider)
    _ensure_env()
    vk = os.getenv("BIFROST_RAG_VIRTUAL_KEY") or os.getenv("BIFROST_VIRTUAL_KEY") or ""
    base_url = (os.getenv("BIFROST_BASE_URL") or "http://127.0.0.1:8080").rstrip("/")
    model = _resolve_router_model()

    if vk and _allow_router_call(220):
        skills_list = ", ".join(ALL_SKILL_IDS)
        router_prompt = (
            "Eres un router de decisiones para Cuadrix (asistente académico de Cuadria UNAM). "
            f"Elige SOLO un skill de: [{skills_list}]. "
            "Usa 'out_of_scope' si la pregunta es peligrosa, ilegal, NSFW o completamente ajena a la universidad, horarios, materias, profesores o Cuadria. "
            "Responde SOLO JSON estricto: {\"skill\":\"...\",\"out_of_scope\":false,\"needs_vector\":true,\"budget\":2000}."
        )
        user_payload = f"pantalla={default_skill} | msg={msg[:300]}"
        try:
            resp = _get_http_client().post(
                f"{base_url}/v1/chat/completions",
                headers={"Content-Type": "application/json", "x-bf-vk": vk},
                json={
                    "model": model,
                    "messages": [
                        {"role": "system", "content": router_prompt},
                        {"role": "user", "content": user_payload},
                    ],
                    "temperature": 0,
                    "max_tokens": 80,
                    "reasoning_effort": "none",
                },
                timeout=1.6,
            )
            if resp.status_code == 200:
                raw = ((resp.json().get("choices") or [{}])[0].get("message") or {}).get("content") or ""
                m = re.search(r"\{.*\}", raw, re.S)
                if m:
                    parsed = json.loads(m.group(0))
                    sk = str(parsed.get("skill") or default_skill)
                    if sk not in ALL_SKILL_IDS:
                        sk = default_skill
                    oos = bool(parsed.get("out_of_scope")) or sk == "out_of_scope"
                    # Preserve specific on-screen skill unless router explicitly flags out_of_scope
                    # (prevents generator_options/collections_history from degrading to generic app_help_general).
                    if not oos and sk == "app_help_general" and default_skill != "app_help_general":
                        sk = default_skill
                    nv = bool(parsed.get("needs_vector", not oos))
                    if sk == "faculty_select":
                        nv = False
                    bgt = max(0, min(22000, int(parsed.get("budget", 2000))))
                    dec = RouteDecision(
                        skill="out_of_scope" if oos else sk,
                        out_of_scope=oos,
                        source="llm",
                        needs_vector=False if oos else nv,
                        token_budget_chars=0 if oos else bgt,
                    )
                    _cache[cache_key] = (now, dec)
                    _cache.move_to_end(cache_key)
                    while len(_cache) > _CACHE_MAX:
                        _cache.popitem(last=False)
                    return dec
        except Exception:
            pass

    # 5. Deterministic fallback (zero downtime)
    fallback_vec = default_skill not in (
        "faculty_select",
        "professor_profile",
        "professor_compare",
        "schedule_results",
        "schedule_compare",
    )
    return RouteDecision(default_skill, False, "fallback", fallback_vec, 2200)
