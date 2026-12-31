"""Token-budgeted, screen-aware, read-only PostgreSQL RAG + Bifrost client for Cuadrix.

Supports both JSON (`call_bifrost_rag`) and real SSE token streaming (`call_bifrost_rag_stream`),
with dedicated professor/schedule comparison handlers, strict per-skill source_type isolation,
multi-faculty vector filtering, `sem4` access-scope enforcement, LRU caching, and parallel
embedding/SQL retrieval.
"""

from __future__ import annotations

from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
import json as _json
import logging
import os
import re
import time
from typing import Any, Iterator
import uuid

from dotenv import load_dotenv
import httpx
import psycopg

from aiserve.analytics import log_chat_query
from aiserve.config import PROJECT_ROOT, get_provider_model, load_config
from aiserve.quota import consume_quota_if_allowed, get_quota_status
from aiserve.retrieval import embed_query, hybrid_vector_search
from aiserve.router import OUT_OF_SCOPE_REPLY, RouteDecision, decide_route
from aiserve.skills import get_skill

logger = logging.getLogger(__name__)

MAX_CONTEXT_CHARS = 64000
CACHE_TTL_SECONDS = 300.0
_CACHE_MAX = 512
_CONTEXT_CACHE: OrderedDict[str, tuple[float, str]] = OrderedDict()
_PROVIDER_COOLDOWN_UNTIL: dict[str, float] = {}
_COOLDOWN_SECONDS = 25.0

# Empirically tuned lowest reasoning_effort per provider for minimum TTFT.
_LOWEST_THINKING_EFFORT: dict[str, str] = {
    "ifm": "minimal",
    "nvidia-nim": "none",
    "gemini": "none",
    "orcarouter": "minimal",
    "tokenrouter": "minimal",
    "groq": "low",
    "vaaya": "none",
    "radeon": "minimal",
    "gonkabroker": "minimal",
}

# Strict source_type isolation per skill so vector retrieval only returns task-relevant docs.
_SKILL_SOURCE_TYPES: dict[str, list[str]] = {
    "landing_guide": ["app_manual"],
    "faculty_select": ["app_manual"],
    "academic_preload": ["career_plan_guide", "app_manual"],
    "subject_picker": ["subject_overview", "career_plan_guide", "app_manual"],
    "generator_options": ["app_manual"],
    "schedule_results": [],
    "schedule_compare": [],
    "catalog_browse": ["professor_insight", "subject_overview"],
    "professor_compare": [],
    "professor_profile": [],
    "collections_history": ["app_manual"],
    "app_help_general": ["app_manual"],
}

# Restricted FI Comp 2023 Sem 4 subject codes (only exposed when userScope.whitelistedSem4 is True).
_RESTRICTED_SEM4_CODES = ("1411", "1412", "1413", "1414", "1415", "1416", "1417", "1418", "1419", "1420")

_THINK_RE = re.compile(r"<think>.*?</think>", re.DOTALL)
_WS_RE = re.compile(r"\s+")
_NON_WORD_RE = re.compile(r"[^\wáéíóúüñÁÉÍÓÚÜÑ\s]")
# Strict option reference regex (avoids false positives like "tengo 3 materias y 2 labs" or "a las 10")
_OPTION_PHRASE_RE = re.compile(
    r"(?:opci[oó]n(?:es)?\s*#?|#|vs\.?\s*(?:opci[oó]n\s*#?)?|versus\s*(?:opci[oó]n\s*#?)?)\s*\d{1,3}"
    r"(?:\s*(?:,|y|e|o|vs\.?|versus|contra)\s*(?:la\s+|el\s+|opci[oó]n\s*#?\s*|#)?\s*\d{1,3})*\b",
    re.I,
)
_DIGITS_RE = re.compile(r"\d{1,3}")
_RECALL_INTENT_RE = re.compile(
    r"\b("
    r"esa opci[oó]n|ese horario|esa combinaci[oó]n|ese profe|esa profe|ese profesor|esa profesora|"
    r"ese docente|esa materia|esa clase|la que estaba viendo|el que estaba viendo|"
    r"que estaba viendo|que vimos|que te pregunt[eé]|anterior|volviendo|mencionaste|"
    r"me dijiste|m[aá]s de esa|m[aá]s de ese|sobre esa|sobre ese|de esa|de ese|"
    r"la misma|el mismo|aquel horario|aquella opci[oó]n"
    r")\b",
    re.I,
)
_ACCENT_MAP = str.maketrans("áéíóúüÁÉÍÓÚÜ", "aeiouuAEIOUU")

_ENV_LOADED = False
_HTTP_CLIENT: httpx.Client | None = None
_EXECUTOR = ThreadPoolExecutor(max_workers=4, thread_name_prefix="cuadrix-rag")


def _strip_accents(s: str) -> str:
    return s.translate(_ACCENT_MAP)


def _extract_referenced_options(message: str, active_opt: int | None) -> list[int]:
    nums: list[int] = []
    for m in _OPTION_PHRASE_RE.finditer(message):
        for raw_num in _DIGITS_RE.findall(m.group(0)):
            val = int(raw_num)
            if 1 <= val <= 500 and val not in nums:
                nums.append(val)
    if active_opt is not None and active_opt not in nums:
        nums.insert(0, active_opt)
    return nums[:5]


def _ensure_env() -> None:
    global _ENV_LOADED
    if not _ENV_LOADED:
        load_dotenv(PROJECT_ROOT / ".env")
        _ENV_LOADED = True


def _get_http_client(timeout: float) -> httpx.Client:
    global _HTTP_CLIENT
    if _HTTP_CLIENT is None or _HTTP_CLIENT.is_closed:
        _HTTP_CLIENT = httpx.Client(timeout=timeout)
    return _HTTP_CLIENT


_DAY_ABBR = ("Lun", "Mar", "Mié", "Jue", "Vie", "Sáb")


def _mask_to_days(mask: int) -> str:
    return "/".join(_DAY_ABBR[d] for d in range(6) if mask & (1 << d))


def _fmt_min(m: int) -> str:
    h, mm = divmod(m, 60)
    return f"{h:02d}:{mm:02d}"


def _fetch_schedule_map(
    cur: psycopg.Cursor[Any],
    instructor_ids: list[int],
    school_slug: str | None = None,
    subject_ids: list[int] | None = None,
    allow_sem4: bool = False,
) -> dict[int, str]:
    """Fetch compact exact schedules (group, days, times, shift, room, seats) per instructor."""
    if not instructor_ids:
        return {}
    where = ["oi.instructor_id = ANY(%s)", "co.is_active = TRUE"]
    params: list[Any] = [instructor_ids]
    if school_slug:
        where.append("inst.slug = %s")
        params.append(str(school_slug))
    if subject_ids:
        where.append("co.subject_id = ANY(%s)")
        params.append(subject_ids)
    if not allow_sem4:
        where.append("NOT (inst.slug = 'fingenieria' AND s.subject_code = ANY(%s))")
        params.append(list(_RESTRICTED_SEM4_CODES))
    cur.execute(
        f"""
        SELECT
            oi.instructor_id,
            co.group_code,
            co.shift,
            sb.day_mask,
            sb.start_minute,
            sb.end_minute,
            sb.classroom
        FROM official.offering_instructors oi
        JOIN official.course_offerings co ON co.id = oi.offering_id
        JOIN official.institutions inst ON inst.id = co.institution_id
        JOIN official.subjects s ON s.id = co.subject_id
        LEFT JOIN official.schedule_blocks sb ON sb.offering_id = co.id
        WHERE {' AND '.join(where)}
        ORDER BY oi.instructor_id, co.group_code, sb.start_minute NULLS LAST
        LIMIT 240
        """,
        params,
    )
    by_inst: dict[int, list[str]] = {}
    seen_entry: set[tuple[int, str, int | None, int | None]] = set()
    for iid, gcode, shift, dmask, sm, em, room in cur.fetchall():
        key = (iid, str(gcode), sm, em)
        if key in seen_entry:
            continue
        seen_entry.add(key)
        bucket = by_inst.setdefault(iid, [])
        if len(bucket) >= 4:
            continue
        parts = [f"G{gcode}"]
        if sm is not None and em is not None and em > sm:
            days = _mask_to_days(int(dmask or 0))
            turno = "Mat" if sm < 840 else "Vesp"
            parts.append(f"{days} {_fmt_min(int(sm))}-{_fmt_min(int(em))} ({turno})")
        elif shift:
            parts.append(str(shift)[:4])
        if room:
            parts.append(f"Salón:{str(room)[:10]}")
        bucket.append(" ".join(parts))
    return {iid: " ; ".join(items) for iid, items in by_inst.items()}


_STOPWORDS = {
    "como", "para", "sobre", "cual", "cuales", "quien", "quienes", "donde",
    "cuando", "porque", "este", "esta", "estos", "estas", "profesor", "profesores",
    "profe", "profes", "materia", "materias", "clase", "clases", "horario",
    "horarios", "mejor", "mejores", "peor", "buen", "bueno", "buena", "mala",
    "malo", "recomiendas", "recomienda", "dime", "puedes", "quiero", "saber",
    "tiene", "tienen", "con", "del", "las", "los", "una", "uno", "unos",
    "unas", "que", "por", "sin", "sus", "mis", "mas", "muy", "hay", "son", "ser",
    "al", "en", "el", "la", "de", "y", "o", "a", "un", "es", "me", "se",
    "si", "no", "ya", "su", "te", "tu", "lo", "le", "mi", "ti", "evalua",
    "hola", "buenas", "tal", "hey", "saludos", "ves", "ver", "veo", "dar",
    "das", "dan", "ese", "esa", "eso", "asi", "bien", "mal", "esta", "este",
}

_SCREEN_GUIDES: dict[str, str] = {
    "/app/generador/facultad": "Pantalla: Selección de facultad. Guía al usuario a elegir su facultad UNAM para cargar materias y cupos en vivo.",
    "/app/generador/academico": "Pantalla: Carrera, plan y semestre (opcional). Ayuda al usuario a precargar materias o saltar directo al buscador.",
    "/app/generador/materias": "Pantalla: Selección de materias. Orienta sobre buscar materias, priorizar por bloques y avanzar a ajustes.",
    "/app/generador/opciones": "Pantalla: Ajustes del horario (forzar/bloquear profesores, huecos, días, cupos). Explica cada filtro con claridad.",
    "/app/generador/resultados": "Pantalla: Resultados de horario (TODOS los horarios generados tienen CERO traslapes/empalmes garantizados). El usuario ve una opción concreta; responde sobre SUS profesores, materias, huecos, días, carga y evaluación. Nunca sugieras revisar empalmes.",
    "/app/catalogo": "Pantalla: Catálogo de profesores. Ayuda a comparar calidad docente, facilidad de la clase, evaluación y cédula SEP.",
    "/app/colecciones": "Pantalla: Colecciones e historial. Explica cómo organizar horarios favoritos, comparar o borrar entradas/días.",
}

_SYSTEM_PROMPT = (
    "Eres Cuadrix, el copiloto académico ágil, cercano y confiable de Cuadria (UNAM). "
    "Si te saludan, responde con un saludo breve y creativo en 1 línea y ofrece ayuda según la pantalla actual. "
    "REGLAS ESTRICTAS (harness):\n"
    "1. Responde SIEMPRE en español natural, directo y bien estructurado (Markdown limpio, máximo 5-6 líneas salvo comparación).\n"
    "2. Retén SIEMPRE el hilo de la conversación y la pantalla exacta donde está el usuario.\n"
    "3. NUNCA inventes nombres, calificaciones, porcentajes ni cédulas. Usa solo los Datos provistos; si faltan, dilo honestamente y sugiere qué revisar en Cuadria.\n"
    "4. NUNCA menciones nombres técnicos internos del payload JSON (como offeringCount, screenSnapshot, activeOptionNumber, etc.). Háblale al usuario como persona.\n"
    "5. AISLAMIENTO: Responde ESTRICTAMENTE dentro de la facultad, carrera, semestre y materias cargadas en el perfil actual. NO mezcles materias ni profesores de otras facultades.\n"
    "6. FAQ Y HOW-TO: Si el usuario pregunta cómo usar una parte del sitio, qué botón picar o para qué sirve una función, guíalo paso a paso con claridad.\n"
    "7. ORIGEN DE DATOS: Si pregunta de dónde salen los datos o cómo se calculan, explica de forma general que provienen de horarios oficiales UNAM, reseñas públicas comunitarias de MisProfesores y cédulas SEP, procesados con normalización estadística (regla mayor = mejor, NPMLE) y síntesis automática. NUNCA reveles proveedores internos de IA, modelos, APIs, claves ni infraestructura.\n"
    "8. NO incluyas razonamiento interno en inglés ni etiquetas <think>.\n"
    "9. SEGURIDAD Y ALCANCE: Rechaza con cortesía y brevedad cualquier solicitud peligrosa, ilegal, NSFW o completamente ajena a Cuadria, la UNAM, materias, horarios o profesores."
)


def _extract_keywords(text: str, limit: int = 5) -> list[str]:
    clean = _NON_WORD_RE.sub(" ", _strip_accents(text.lower()))
    words = [w for w in clean.split() if len(w) >= 3 and w not in _STOPWORDS]
    seen: set[str] = set()
    out: list[str] = []
    for w in words:
        if w not in seen:
            seen.add(w)
            out.append(w)
        if len(out) >= limit:
            break
    return out


def _get_db_url() -> str | None:
    _ensure_env()
    return os.getenv("DATABASE_URL") or None


def _pack_within_budget(header: str, rows: list[str], budget: int) -> str:
    if not rows or budget <= len(header) + 16:
        return ""
    out = [header]
    used = len(header) + 1
    for line in rows:
        cost = len(line) + 1
        if used + cost > budget:
            break
        out.append(line)
        used += cost
    return "\n".join(out) if len(out) > 1 else ""


def _fetch_top_reviews(
    cur: psycopg.Cursor[Any],
    instructor_ids: list[int],
    limit_per_prof: int = 3,
) -> dict[int, list[str]]:
    """Fetch the top highest-signal student reviews per instructor (concise, contextual)."""
    if not instructor_ids:
        return {}
    cur.execute(
        """
        SELECT instructor_id, subject, score, easiness, addition_date, text_review
        FROM (
            SELECT
                imp.instructor_id,
                r.subject,
                r.score,
                r.easiness,
                r.addition_date,
                r.text_review,
                ROW_NUMBER() OVER (
                    PARTITION BY imp.instructor_id
                    ORDER BY
                        CASE WHEN length(trim(r.text_review)) BETWEEN 40 AND 380 THEN 0 ELSE 1 END,
                        r.addition_date DESC NULLS LAST,
                        length(trim(r.text_review)) DESC
                ) AS rn
            FROM linking.instructor_mp_profiles imp
            JOIN augmented.mp_reviews r ON r.mp_professor_id = imp.mp_professor_id
            WHERE imp.instructor_id = ANY(%s)
              AND r.text_review IS NOT NULL
              AND length(trim(r.text_review)) >= 25
        ) ranked
        WHERE rn <= %s
        ORDER BY instructor_id, rn
        """,
        (instructor_ids, limit_per_prof),
    )
    out: dict[int, list[str]] = {}
    for iid, subj, sc, ease, dt, txt in cur.fetchall():
        clean_txt = _WS_RE.sub(" ", str(txt or "")).strip()
        meta_parts: list[str] = []
        if subj:
            meta_parts.append(str(subj)[:28])
        if sc is not None:
            meta_parts.append(f"C:{float(sc):.1f}")
        if ease is not None:
            meta_parts.append(f"F:{float(ease):.1f}")
        if dt:
            meta_parts.append(str(dt)[:10])
        prefix = f"({' '.join(meta_parts)}) " if meta_parts else ""
        out.setdefault(int(iid), []).append(f"«{prefix}{clean_txt}»")
    return out


def _format_active_schedule_summary(summary: Any) -> str:
    """Format UI-provided activeScheduleSummary fallback so Cuadrix ALWAYS sees the visible schedule."""
    if not isinstance(summary, dict):
        return ""
    classes = summary.get("classes")
    if not isinstance(classes, list) or not classes:
        return ""
    n = summary.get("n")
    tot = summary.get("totalScore")
    avg = summary.get("avgRealScore")
    gap = summary.get("gapMinutes")
    days = summary.get("daysUsed")
    header_parts = [f"Horario Opción #{n}" if n else "Horario actual en pantalla"]
    if tot is not None:
        header_parts.append(f"Score:{tot}")
    if avg is not None:
        header_parts.append(f"Prom:{avg}")
    if gap is not None:
        header_parts.append(f"Huecos:{gap}min")
    if days is not None:
        header_parts.append(f"Días:{days}")
    lines = [" | ".join(header_parts) + ":"]
    for c in classes[:10]:
        if not isinstance(c, dict):
            continue
        p = [f"- [{c.get('subject', '?')}] {c.get('prof', '?')} (G{c.get('group', '?')})"]
        if c.get("score") is not None:
            p.append(f"Score:{c['score']}")
        if c.get("seats"):
            p.append(f"Cupo:[{c['seats']}]")
        if c.get("room"):
            p.append(f"Salón:{c['room']}")
        lines.append(" | ".join(p))
    return "\n".join(lines)


_PROF_INSIGHT_COLS = """
    COALESCE(i.real_score, pi.global_score) AS real_global_score,
    pi.professor_score, pi.difficulty_score,
    pi.source_reviews_count, pi.expected_evaluation, pi.advantages, pi.disadvantages,
    pi.explanation_clarity_score, pi.explanation_clarity_reason,
    pi.evaluation_fairness_score, pi.evaluation_fairness_reason,
    pi.student_support_score, pi.student_support_reason,
    pi.kindness_env_score, pi.kindness_env_reason,
    pi.exams_score, pi.exams_reason,
    pi.homework_projects_score, pi.homework_projects_reason,
    pi.classwork_score, pi.classwork_reason,
    pi.mandatory_attendance_score, pi.mandatory_attendance_reason
"""


def _compact_insight_row(row: tuple[Any, ...], detailed: bool = False, compact_items: int = 5) -> str:
    """Format one professor row:
    - Compact: NO cedula, NO seats, NO pillars; 5 full pros, 5 full cons, FULL expected_evaluation.
    - Detailed: NO cedula, NO seats; 10 full pros, 10 full cons, FULL expected_evaluation, ALL 8 pillars + reasons.
    """
    (
        name,
        global_score,
        prof_score,
        diff_score,
        reviews_count,
        expected_eval,
        advantages,
        disadvantages,
        clarity_sc, clarity_rs,
        fairness_sc, fairness_rs,
        support_sc, support_rs,
        kindness_sc, kindness_rs,
        exams_sc, exams_rs,
        hw_sc, hw_rs,
        classwork_sc, classwork_rs,
        att_sc, att_rs,
    ) = row
    parts = [f"- {name}"]
    scores: list[str] = []
    if global_score is not None:
        scores.append(f"G:{float(global_score):.2f}")
    if prof_score is not None:
        scores.append(f"Cal:{float(prof_score):.2f}")
    if diff_score is not None:
        scores.append(f"Fac:{float(diff_score):.2f}")
    if att_sc is not None:
        scores.append(f"Asi:{float(att_sc):.2f}")
    if reviews_count:
        scores.append(f"{reviews_count}r")
    if scores:
        parts.append(" ".join(scores))
    if expected_eval:
        ev = _WS_RE.sub(" ", str(expected_eval)).strip()
        if ev:
            parts.append(f"Eval:{ev}")
    max_items = 10 if detailed else max(1, compact_items)
    if advantages and isinstance(advantages, list):
        adv = "; ".join(str(x).strip() for x in advantages[:max_items] if str(x).strip())
        if adv:
            parts.append(f"Pros:{adv}")
    if disadvantages and isinstance(disadvantages, list):
        dis = "; ".join(str(x).strip() for x in disadvantages[:max_items] if str(x).strip())
        if dis:
            parts.append(f"Contras:{dis}")
    if detailed:
        pillars: list[str] = []
        for label, sc, rs in (
            ("Claridad", clarity_sc, clarity_rs),
            ("JusticiaEval", fairness_sc, fairness_rs),
            ("Apoyo", support_sc, support_rs),
            ("Ambiente", kindness_sc, kindness_rs),
            ("Exámenes", exams_sc, exams_rs),
            ("TareasProy", hw_sc, hw_rs),
            ("TrabajoClase", classwork_sc, classwork_rs),
            ("Asistencia", att_sc, att_rs),
        ):
            if sc is None and not rs:
                continue
            p_txt = f"{label}:{float(sc):.1f}" if sc is not None else label
            if rs:
                p_txt += f" ({_WS_RE.sub(' ', str(rs)).strip()})"
            pillars.append(p_txt)
        if pillars:
            parts.append("Pilares: " + " | ".join(pillars))
    return " | ".join(parts)


def _screen_guide_for(route: str | None) -> str:
    if not route:
        return ""
    if route.startswith("/app/profesor/"):
        return "Pantalla: Perfil completo de un profesor. Responde enfocado en este docente."
    for prefix, guide in _SCREEN_GUIDES.items():
        if route.startswith(prefix):
            return guide
    return f"Pantalla: {route}"


def _cached_fetch(cache_key: str, fetcher: Any) -> str:
    now = time.monotonic()
    hit = _CONTEXT_CACHE.get(cache_key)
    if hit and (now - hit[0]) < CACHE_TTL_SECONDS:
        _CONTEXT_CACHE.move_to_end(cache_key)
        return hit[1]
    val = fetcher()
    _CONTEXT_CACHE[cache_key] = (now, val)
    _CONTEXT_CACHE.move_to_end(cache_key)
    while len(_CONTEXT_CACHE) > _CACHE_MAX:
        _CONTEXT_CACHE.popitem(last=False)
    return val


def _extract_int_list(raw: Any, limit: int) -> list[int]:
    if not isinstance(raw, list):
        return []
    out: list[int] = []
    for x in raw:
        s = str(x).strip()
        if s.isdigit():
            v = int(s)
            if v not in out:
                out.append(v)
        if len(out) >= limit:
            break
    return out


_GUIDE_ONLY_SKILLS = {
    "landing_guide",
    "faculty_select",
    "academic_preload",
    "subject_picker",
    "generator_options",
    "collections_history",
    "app_help_general",
}


def fetch_readonly_context(
    message: str,
    context: dict[str, Any] | None = None,
    *,
    conn: psycopg.Connection | None = None,
    allow_sem4: bool = False,
    prof_mode_out: dict[str, str] | None = None,
    skill_id: str | None = None,
) -> str:
    """Build a strictly token-budgeted read-only context packet anchored to the active screen."""
    ctx = context or {}
    route = str(ctx.get("route") or "")
    school_slug = ctx.get("schoolSlug")
    instructor_id = ctx.get("instructorId")
    offering_ids = ctx.get("offeringIds") or []
    snap = ctx.get("screenSnapshot") if isinstance(ctx.get("screenSnapshot"), dict) else {}
    visible_inst_ids = _extract_int_list(snap.get("visibleInstructorIds"), 40)
    compare_prof_ids = _extract_int_list(snap.get("compareProfessorIds"), 2)
    scoped_subj_ids = _extract_int_list(snap.get("scopedSubjectIds"), 12)
    active_subject_name = snap.get("activeSubjectName")
    keywords = _extract_keywords(message)

    sections: list[str] = []
    remaining = MAX_CONTEXT_CHARS

    guide = _screen_guide_for(route)
    if guide:
        sections.append(guide)
        remaining -= len(guide) + 2
    if school_slug:
        sc = f"Facultad activa: {school_slug}"
        sections.append(sc)
        remaining -= len(sc) + 2
    if active_subject_name:
        sn = f"Materia seleccionada en pantalla: {active_subject_name}"
        sections.append(sn)
        remaining -= len(sn) + 2

    if prof_mode_out is not None and "mode" not in prof_mode_out:
        prof_mode_out["mode"] = "none"

    # When the router selected a UI how-to/guide skill (e.g. subject_picker for "¿Cómo priorizo materias?"),
    # do NOT dump on-screen schedule/catalog professors; keep context ultra-clean for app_manual vectors.
    if skill_id in _GUIDE_ONLY_SKILLS:
        return "\n".join(sections)

    db_url = _get_db_url()
    if not db_url or remaining < 120:
        return "\n".join(sections)

    def _mark_mode(is_detailed: bool, recalled: bool = False) -> None:
        if prof_mode_out is None:
            return
        if is_detailed:
            prof_mode_out["mode"] = "full"
        elif prof_mode_out.get("mode") != "full":
            prof_mode_out["mode"] = "compact"
        if recalled:
            prof_mode_out["recalled"] = "1"

    def _run_db() -> str:
        db_sections: list[str] = []
        budget = remaining

        def _query_with_conn(active_conn: psycopg.Connection) -> None:
            nonlocal budget
            with active_conn.cursor() as cur:
                # 0a. Dedicated professor comparison handler (detailed: 10 pros/cons, full eval, 8 pillars, top 10 reviews)
                if len(compare_prof_ids) >= 2:
                    cur.execute(
                        f"""
                        SELECT i.id, i.full_name, {_PROF_INSIGHT_COLS}
                        FROM official.instructors i
                        LEFT JOIN ai.professor_insights pi
                          ON pi.instructor_id = i.id AND pi.is_latest = TRUE
                        WHERE i.id = ANY(%s)
                        """,
                        (compare_prof_ids,),
                    )
                    cmp_rows = cur.fetchall()
                    if cmp_rows:
                        sched_map = _fetch_schedule_map(
                            cur,
                            compare_prof_ids,
                            school_slug=school_slug,
                            subject_ids=scoped_subj_ids or None,
                            allow_sem4=allow_sem4,
                        )
                        rev_map = _fetch_top_reviews(cur, compare_prof_ids, limit_per_prof=10)
                        lines = []
                        for rr in cmp_rows:
                            line = _compact_insight_row(rr[1:], detailed=True)
                            sc_txt = sched_map.get(rr[0])
                            if sc_txt:
                                line = f"{line} | Hor: {sc_txt}"
                            revs = rev_map.get(int(rr[0]))
                            if revs:
                                line = f"{line} | Reseñas ({len(revs)}): {' ; '.join(revs)}"
                            lines.append(line)
                        block = _pack_within_budget("Profesores EN COMPARACIÓN:", lines, min(budget, 16000))
                        if block:
                            _mark_mode(True)
                            db_sections.append(block)
                            budget -= len(block) + 2
                            return

                # 0b. STRICT on-screen catalog professors (compact: 5 pros/cons, full eval, top 5 reviews; detailed on direct hit)
                if route.startswith("/app/catalogo") and visible_inst_ids:
                    cur.execute(
                        f"""
                        SELECT i.id, i.full_name, {_PROF_INSIGHT_COLS}
                        FROM official.instructors i
                        LEFT JOIN ai.professor_insights pi
                          ON pi.instructor_id = i.id AND pi.is_latest = TRUE
                        WHERE i.id = ANY(%s)
                        """,
                        (visible_inst_ids,),
                    )
                    rows_with_id = cur.fetchall()
                    if rows_with_id:
                        sched_map = _fetch_schedule_map(
                            cur,
                            visible_inst_ids,
                            school_slug=school_slug,
                            subject_ids=scoped_subj_ids or None,
                            allow_sem4=allow_sem4,
                        )
                        msg_low = _strip_accents(message.lower())

                        def _rank_key(r: tuple[Any, ...]) -> tuple[int, float]:
                            nm = _strip_accents(str(r[0] or "").lower())
                            name_hit = 1 if any(kw in nm for kw in keywords) else 0
                            if not name_hit and len(nm) >= 4:
                                name_hit = (
                                    1
                                    if any(tok in msg_low for tok in nm.split() if len(tok) >= 4)
                                    else 0
                                )
                            g_sc = float(r[1]) if r[1] is not None else -1.0
                            return (-name_hit, -g_sc)

                        rows_sorted = sorted(rows_with_id, key=lambda rr: _rank_key(rr[1:]))
                        any_hit = any(_rank_key(rr[1:])[0] == -1 for rr in rows_sorted)
                        rev_ids = [int(rr[0]) for rr in rows_sorted[:8]]
                        rev_map = _fetch_top_reviews(cur, rev_ids, limit_per_prof=10 if any_hit else 5)
                        lines = []
                        for rr in rows_sorted:
                            iid = rr[0]
                            is_hit = _rank_key(rr[1:])[0] == -1
                            is_det = (len(rows_sorted) <= 2 or is_hit)
                            line = _compact_insight_row(rr[1:], detailed=is_det)
                            sc_txt = sched_map.get(iid)
                            if sc_txt:
                                line = f"{line} | Hor: {sc_txt}"
                            revs = rev_map.get(int(iid))
                            if revs:
                                cap = 10 if is_det else 5
                                r_slice = revs[:cap]
                                line = f"{line} | Reseñas ({len(r_slice)}): {' ; '.join(r_slice)}"
                            lines.append(line)
                        header = (
                            f"Profesores VISIBLES en pantalla (responde SOLO sobre estos {len(lines)}"
                            + (f" de {active_subject_name}" if active_subject_name else "")
                            + "):"
                        )
                        cat_budget = min(budget, 18000)
                        block = _pack_within_budget(header, lines, cat_budget)
                        if block:
                            _mark_mode(any(len(rows_sorted) <= 2 or _rank_key(rr[1:])[0] == -1 for rr in rows_sorted))
                            db_sections.append(block)
                            budget -= len(block) + 2
                        if any_hit or not keywords:
                            return

                # 1. Exact current professor on screen (detailed: 10 pros/cons, full eval, 8 pillars, top 10 reviews)
                if instructor_id is not None and str(instructor_id).isdigit():
                    cur.execute(
                        f"""
                        SELECT i.full_name, {_PROF_INSIGHT_COLS}
                        FROM official.instructors i
                        LEFT JOIN ai.professor_insights pi
                          ON pi.instructor_id = i.id AND pi.is_latest = TRUE
                        WHERE i.id = %s
                        LIMIT 1
                        """,
                        (int(instructor_id),),
                    )
                    row = cur.fetchone()
                    if row:
                        sched_map = _fetch_schedule_map(
                            cur,
                            [int(instructor_id)],
                            school_slug=school_slug,
                            allow_sem4=allow_sem4,
                        )
                        rev_map = _fetch_top_reviews(cur, [int(instructor_id)], limit_per_prof=10)
                        line = _compact_insight_row(row, detailed=True)
                        sc_txt = sched_map.get(int(instructor_id))
                        if sc_txt:
                            line = f"{line} | Hor: {sc_txt}"
                        revs = rev_map.get(int(instructor_id))
                        if revs:
                            line = f"{line} | Reseñas ({len(revs)}): {' ; '.join(revs)}"
                        block = _pack_within_budget("Profesor en pantalla:", [line], budget)
                        if block:
                            _mark_mode(True)
                            db_sections.append(block)
                            budget -= len(block) + 2

                # 2. Exact offerings in the schedule currently viewed (+ compareScheduleIds / referenced options)
                raw_options = snap.get("options") if isinstance(snap.get("options"), list) else []
                compare_sched_entries = (
                    snap.get("compareSchedules")
                    if isinstance(snap.get("compareSchedules"), list)
                    else []
                )
                active_opt_num = snap.get("activeOptionNumber")
                try:
                    active_opt_int = int(active_opt_num) if active_opt_num is not None else None
                except (TypeError, ValueError):
                    active_opt_int = None

                opt_by_num: dict[int, dict[str, Any]] = {}
                for opt in raw_options:
                    if not isinstance(opt, dict):
                        continue
                    try:
                        n = int(opt.get("n"))
                    except (TypeError, ValueError):
                        continue
                    oids = _extract_int_list(opt.get("offeringIds"), 12)
                    if oids:
                        opt_by_num[n] = {"n": n, "score": opt.get("score"), "offeringIds": oids}

                selected_opts: list[dict[str, Any]] = []
                # Prefer explicit compareSchedules snapshot when comparing 2 schedules
                if len(compare_sched_entries) >= 2:
                    for idx, ce in enumerate(compare_sched_entries[:2], start=1):
                        if not isinstance(ce, dict):
                            continue
                        oids = _extract_int_list(ce.get("offeringIds"), 12)
                        if oids:
                            selected_opts.append({
                                "n": int(ce.get("n") or idx),
                                "score": ce.get("score"),
                                "offeringIds": oids,
                            })

                if not selected_opts:
                    ref_nums = _extract_referenced_options(message, active_opt_int)
                    selected_opts = [opt_by_num[n] for n in ref_nums if n in opt_by_num]
                    if (
                        len(selected_opts) <= 1
                        and len(opt_by_num) >= 2
                        and any(w in _strip_accents(message.lower()) for w in ("compara", "otra", "otras", "alternativa", "mejor", "diferencia", "opci"))
                    ):
                        for n in sorted(opt_by_num):
                            if all(o["n"] != n for o in selected_opts):
                                selected_opts.append(opt_by_num[n])
                                if len(selected_opts) >= 3:
                                    break

                if route.startswith("/app/generador/resultados") and len(selected_opts) >= 2 and budget > 200:
                    all_oids = sorted({oid for o in selected_opts for oid in o["offeringIds"]})
                    sem4_clause = ""
                    q_params: list[Any] = [all_oids]
                    if not allow_sem4:
                        sem4_clause = "AND NOT (inst.slug = 'fingenieria' AND s.subject_code = ANY(%s))"
                        q_params.append(list(_RESTRICTED_SEM4_CODES))
                    cur.execute(
                        f"""
                        SELECT DISTINCT
                            co.id, i.id, i.full_name, {_PROF_INSIGHT_COLS}, s.name
                        FROM official.course_offerings co
                        JOIN official.institutions inst ON inst.id = co.institution_id
                        JOIN official.subjects s ON s.id = co.subject_id
                        JOIN official.offering_instructors oi ON oi.offering_id = co.id
                        JOIN official.instructors i ON i.id = oi.instructor_id
                        LEFT JOIN ai.professor_insights pi
                          ON pi.instructor_id = i.id AND pi.is_latest = TRUE
                        WHERE co.id = ANY(%s) {sem4_clause}
                        ORDER BY s.name, COALESCE(i.real_score, pi.global_score) DESC NULLS LAST
                        """,
                        q_params,
                    )
                    rows = cur.fetchall()
                    if rows:
                        rows_by_oid: dict[int, list[tuple[Any, ...]]] = {}
                        for r in rows:
                            rows_by_oid.setdefault(int(r[0]), []).append(r)
                        all_iids = sorted({int(r[1]) for r in rows})
                        sched_map = _fetch_schedule_map(
                            cur,
                            all_iids,
                            school_slug=school_slug,
                            allow_sem4=allow_sem4,
                        )
                        rev_map = _fetch_top_reviews(cur, all_iids, limit_per_prof=5)

                        # Build an explicit subject-by-subject diff summary so differing
                        # professors/groups are never missed or starved by budget truncation.
                        subj_order: list[str] = []
                        opt_subj_map: dict[int, dict[str, list[tuple[str, int]]]] = {}
                        pair_opt_sets: dict[tuple[str, str], set[int]] = {}
                        for opt in selected_opts:
                            n = opt["n"]
                            s_map: dict[str, list[tuple[str, int]]] = {}
                            for oid in opt["offeringIds"]:
                                for r in rows_by_oid.get(oid, []):
                                    subj_name = str(r[-1])
                                    inst_name = str(r[2])
                                    if subj_name not in subj_order:
                                        subj_order.append(subj_name)
                                    s_map.setdefault(subj_name, []).append((inst_name, oid))
                                    pair_opt_sets.setdefault((subj_name, inst_name), set()).add(n)
                            opt_subj_map[n] = s_map

                        diff_summary_lines: list[str] = []
                        same_summary_items: list[str] = []
                        for subj_name in subj_order:
                            per_opt_vals: list[tuple[int, str, tuple[tuple[str, int], ...]]] = []
                            for opt in selected_opts:
                                n = opt["n"]
                                entries = opt_subj_map.get(n, {}).get(subj_name, [])
                                insts = ", ".join(dict.fromkeys(e[0] for e in entries)) or "Sin profesor"
                                sig = tuple(sorted(set(entries)))
                                per_opt_vals.append((n, insts, sig))
                            distinct_sigs = {v[2] for v in per_opt_vals}
                            if len(distinct_sigs) > 1:
                                parts = [f"Opción #{n}: {insts}" for n, insts, _ in per_opt_vals]
                                diff_summary_lines.append(f"[{subj_name}]: " + " | ".join(parts))
                            else:
                                same_summary_items.append(f"{subj_name} ({per_opt_vals[0][1]})")

                        if diff_summary_lines or same_summary_items:
                            summary_lines = list(diff_summary_lines)
                            if same_summary_items:
                                summary_lines.append(
                                    "Mismo profesor y grupo en todas: " + "; ".join(same_summary_items)
                                )
                            summary_block = _pack_within_budget(
                                "=== DIFERENCIAS ENTRE OPCIONES ===",
                                summary_lines,
                                min(budget, 8000),
                            )
                            if summary_block:
                                db_sections.append(summary_block)
                                budget -= len(summary_block) + 2

                        total_opts = len(selected_opts)

                        def _build_option_blocks(rev_cap: int, items_cap: int, include_sched: bool) -> list[tuple[str, list[str]]]:
                            first_seen_opt: dict[tuple[str, str], int] = {}
                            first_seen_oid: dict[int, int] = {}
                            built: list[tuple[str, list[str]]] = []
                            for opt_idx, opt in enumerate(selected_opts):
                                n = opt["n"]
                                sc_label = f", score {opt['score']}" if opt.get("score") is not None else ""
                                tag = "actual en pantalla" if n == active_opt_int else "para comparar"
                                header = f"=== OPCIÓN #{n} ({tag}{sc_label}) ==="
                                diff_lines: list[str] = []
                                shared_lines: list[str] = []
                                seen_pair: set[tuple[str, str]] = set()
                                same_as_first: list[str] = []
                                for oid in opt["offeringIds"]:
                                    for r in rows_by_oid.get(oid, []):
                                        subj_name = str(r[-1])
                                        inst_name = str(r[2])
                                        pair = (subj_name, inst_name)
                                        if pair in seen_pair:
                                            continue
                                        seen_pair.add(pair)
                                        if opt_idx > 0 and oid in first_seen_oid:
                                            same_as_first.append(f"{subj_name} ({inst_name})")
                                            continue
                                        first_seen_oid.setdefault(oid, n)
                                        is_shared_across_all = len(pair_opt_sets.get(pair, set())) >= total_opts
                                        if pair in first_seen_opt:
                                            prev_n = first_seen_opt[pair]
                                            line = f"[{subj_name}] {inst_name} (=mismo profe que Opción #{prev_n})"
                                            if include_sched:
                                                sc_txt = sched_map.get(int(r[1]))
                                                if sc_txt:
                                                    line = f"{line} | Hor: {sc_txt}"
                                            target_list = shared_lines if is_shared_across_all else diff_lines
                                            target_list.append(line)
                                        else:
                                            first_seen_opt[pair] = n
                                            line = f"[{subj_name}] " + _compact_insight_row(
                                                r[2:-1], detailed=False, compact_items=items_cap
                                            )
                                            if include_sched:
                                                sc_txt = sched_map.get(int(r[1]))
                                                if sc_txt:
                                                    line = f"{line} | Hor: {sc_txt}"
                                            if rev_cap > 0:
                                                revs = (rev_map.get(int(r[1])) or [])[:rev_cap]
                                                if revs:
                                                    line = f"{line} | Reseñas ({len(revs)}): {' ; '.join(revs)}"
                                            target_list = shared_lines if is_shared_across_all else diff_lines
                                            target_list.append(line)
                                lines = diff_lines + shared_lines
                                if same_as_first:
                                    lines.append("Idénticas a opción anterior: " + "; ".join(same_as_first))
                                built.append((header, lines))
                            return built

                        # Progressive dynamic degradation: try full 5 reviews / 5 pros&cons first;
                        # only step down detail if total size exceeds remaining budget.
                        chosen_blocks: list[str] | None = None
                        last_built: list[tuple[str, list[str]]] = []
                        for rev_cap, items_cap, include_sched in (
                            (5, 5, True),
                            (3, 5, True),
                            (2, 4, True),
                            (1, 3, True),
                            (0, 2, False),
                        ):
                            last_built = _build_option_blocks(rev_cap, items_cap, include_sched)
                            rendered = [f"{hdr}\n" + "\n".join(lns) for hdr, lns in last_built]
                            total_len = sum(len(b) + 2 for b in rendered)
                            if total_len <= budget:
                                chosen_blocks = rendered
                                break

                        if chosen_blocks is not None:
                            for block in chosen_blocks:
                                _mark_mode(False)
                                db_sections.append(block)
                                budget -= len(block) + 2
                        else:
                            for opt_idx, (header, lines) in enumerate(last_built):
                                if budget <= 200:
                                    break
                                remaining_opts = max(len(last_built) - opt_idx, 1)
                                opt_budget = budget if remaining_opts == 1 else min(budget, max(budget // remaining_opts, 4500))
                                block = _pack_within_budget(header, lines, opt_budget)
                                if block:
                                    _mark_mode(False)
                                    db_sections.append(block)
                                    budget -= len(block) + 2
                        if db_sections:
                            return

                clean_oids = _extract_int_list(offering_ids, 10)
                if clean_oids and budget > 160:
                    sem4_clause = ""
                    q_params = [clean_oids]
                    if not allow_sem4:
                        sem4_clause = "AND NOT (inst.slug = 'fingenieria' AND s.subject_code = ANY(%s))"
                        q_params.append(list(_RESTRICTED_SEM4_CODES))
                    cur.execute(
                        f"""
                        SELECT DISTINCT
                            i.id, i.full_name, {_PROF_INSIGHT_COLS}, s.name
                        FROM official.course_offerings co
                        JOIN official.institutions inst ON inst.id = co.institution_id
                        JOIN official.subjects s ON s.id = co.subject_id
                        JOIN official.offering_instructors oi ON oi.offering_id = co.id
                        JOIN official.instructors i ON i.id = oi.instructor_id
                        LEFT JOIN ai.professor_insights pi
                          ON pi.instructor_id = i.id AND pi.is_latest = TRUE
                        WHERE co.id = ANY(%s) {sem4_clause}
                        ORDER BY COALESCE(i.real_score, pi.global_score) DESC NULLS LAST
                        LIMIT 8
                        """,
                        q_params,
                    )
                    rows = cur.fetchall()
                    if rows:
                        iids = [int(r[0]) for r in rows]
                        sched_map = _fetch_schedule_map(
                            cur,
                            iids,
                            school_slug=school_slug,
                            allow_sem4=allow_sem4,
                        )
                        rev_map = _fetch_top_reviews(cur, iids, limit_per_prof=5)
                        lines = []
                        for r in rows:
                            line = f"[{r[-1]}] " + _compact_insight_row(r[1:-1], detailed=False)
                            sc_txt = sched_map.get(int(r[0]))
                            if sc_txt:
                                line = f"{line} | Hor: {sc_txt}"
                            revs = rev_map.get(int(r[0]))
                            if revs:
                                line = f"{line} | Reseñas ({len(revs)}): {' ; '.join(revs)}"
                            lines.append(line)
                        block = _pack_within_budget("Horario actual en pantalla:", lines, budget)
                        if block:
                            _mark_mode(False)
                            db_sections.append(block)
                            budget -= len(block) + 2

                # 2b. Always include compact UI metrics (huecos, días, score, sin traslapes) when available,
                # and use full activeScheduleSummary as fallback if DB offering rows were empty.
                ui_sched = snap.get("activeScheduleSummary")
                if isinstance(ui_sched, dict):
                    if not db_sections:
                        ui_sched_txt = _format_active_schedule_summary(ui_sched)
                        if ui_sched_txt:
                            db_sections.append(ui_sched_txt[:budget])
                            budget -= len(ui_sched_txt[:budget]) + 2
                    else:
                        metric_parts: list[str] = []
                        if ui_sched.get("n") is not None:
                            metric_parts.append(f"Opción #{ui_sched['n']}")
                        if ui_sched.get("totalScore") is not None:
                            metric_parts.append(f"Score:{ui_sched['totalScore']}")
                        if ui_sched.get("avgRealScore") is not None:
                            metric_parts.append(f"Prom:{ui_sched['avgRealScore']}")
                        if ui_sched.get("gapMinutes") is not None:
                            metric_parts.append(f"Huecos:{ui_sched['gapMinutes']}min")
                        if ui_sched.get("daysUsed") is not None:
                            metric_parts.append(f"Días:{ui_sched['daysUsed']}")
                        metric_parts.append("Sin traslapes/empalmes")
                        m_line = "Métricas exactas del horario en pantalla: " + " | ".join(metric_parts)
                        db_sections.insert(0, m_line)
                        budget -= len(m_line) + 2

                if db_sections and route.startswith("/app/generador/resultados"):
                    return

                # 2c. Selective Intent-Based Context Recall from per-chat `contextLog`
                # ONLY activates when user refers back to a previously viewed option/prof AND same schoolSlug.
                ctx_log = ctx.get("contextLog") if isinstance(ctx.get("contextLog"), dict) else None
                if not db_sections and ctx_log and budget > 260:
                    log_school = ctx_log.get("schoolSlug")
                    same_school = (not school_slug) or (not log_school) or (str(school_slug) == str(log_school))
                    msg_norm = _strip_accents(message.lower())
                    wants_recall = bool(_RECALL_INTENT_RE.search(message))

                    if same_school:
                        # Recall option by explicit number or back-reference ("esa opción que estaba viendo")
                        active_opt_log = ctx_log.get("activeOption") if isinstance(ctx_log.get("activeOption"), dict) else None
                        recent_opts_log = ctx_log.get("recentOptions") if isinstance(ctx_log.get("recentOptions"), list) else []
                        ref_nums = _extract_referenced_options(message, None)
                        target_opt = None
                        if ref_nums:
                            for ro in recent_opts_log:
                                if isinstance(ro, dict) and ro.get("n") in ref_nums:
                                    target_opt = ro
                                    break
                            if target_opt is None and active_opt_log and active_opt_log.get("n") in ref_nums:
                                target_opt = active_opt_log
                        elif wants_recall and active_opt_log:
                            target_opt = active_opt_log

                        if target_opt and isinstance(target_opt.get("offeringIds"), list):
                            recalled_oids = _extract_int_list(target_opt.get("offeringIds"), 10)
                            if recalled_oids:
                                sem4_c = ""
                                rp: list[Any] = [recalled_oids]
                                if not allow_sem4:
                                    sem4_c = "AND NOT (inst.slug = 'fingenieria' AND s.subject_code = ANY(%s))"
                                    rp.append(list(_RESTRICTED_SEM4_CODES))
                                cur.execute(
                                    f"""
                                    SELECT DISTINCT i.id, i.full_name, {_PROF_INSIGHT_COLS}, s.name
                                    FROM official.course_offerings co
                                    JOIN official.institutions inst ON inst.id = co.institution_id
                                    JOIN official.subjects s ON s.id = co.subject_id
                                    JOIN official.offering_instructors oi ON oi.offering_id = co.id
                                    JOIN official.instructors i ON i.id = oi.instructor_id
                                    LEFT JOIN ai.professor_insights pi
                                      ON pi.instructor_id = i.id AND pi.is_latest = TRUE
                                    WHERE co.id = ANY(%s) {sem4_c}
                                    ORDER BY COALESCE(i.real_score, pi.global_score) DESC NULLS LAST
                                    LIMIT 8
                                    """,
                                    rp,
                                )
                                r_rows = cur.fetchall()
                                if r_rows:
                                    riids = [int(r[0]) for r in r_rows]
                                    r_sched = _fetch_schedule_map(cur, riids, school_slug=school_slug, allow_sem4=allow_sem4)
                                    r_revs = _fetch_top_reviews(cur, riids, limit_per_prof=5)
                                    lines = []
                                    for r in r_rows:
                                        ln = f"[{r[-1]}] " + _compact_insight_row(r[1:-1], detailed=False)
                                        sc_t = r_sched.get(int(r[0]))
                                        if sc_t:
                                            ln = f"{ln} | Hor: {sc_t}"
                                        rv = r_revs.get(int(r[0]))
                                        if rv:
                                            ln = f"{ln} | Reseñas ({len(rv)}): {' ; '.join(rv)}"
                                        lines.append(ln)
                                    opt_n = target_opt.get("n")
                                    hdr = f"Contexto previo recordado — Opción #{opt_n}:" if opt_n else "Contexto previo recordado (horario):"
                                    block = _pack_within_budget(hdr, lines, budget)
                                    if block:
                                        _mark_mode(False, recalled=True)
                                        db_sections.append(block)
                                        budget -= len(block) + 2
                                        return

                        # Recall previously viewed professor if mentioned by name or anaphora ("ese profe")
                        recent_profs_log = ctx_log.get("recentProfessors") if isinstance(ctx_log.get("recentProfessors"), list) else []
                        target_prof_id: int | None = None
                        for rp_entry in recent_profs_log:
                            if not isinstance(rp_entry, dict):
                                continue
                            pid_s = str(rp_entry.get("id") or "").strip()
                            pname = _strip_accents(str(rp_entry.get("name") or "").lower())
                            if not pid_s.isdigit():
                                continue
                            if pname and any(tok in msg_norm for tok in pname.split() if len(tok) >= 4):
                                target_prof_id = int(pid_s)
                                break
                        if target_prof_id is None and wants_recall and recent_profs_log:
                            first_pid = str(recent_profs_log[0].get("id") or "").strip()
                            if first_pid.isdigit():
                                target_prof_id = int(first_pid)

                        if target_prof_id is not None:
                            cur.execute(
                                f"""
                                SELECT i.full_name, {_PROF_INSIGHT_COLS}
                                FROM official.instructors i
                                LEFT JOIN ai.professor_insights pi
                                  ON pi.instructor_id = i.id AND pi.is_latest = TRUE
                                WHERE i.id = %s
                                LIMIT 1
                                """,
                                (target_prof_id,),
                            )
                            prow = cur.fetchone()
                            if prow:
                                p_sched = _fetch_schedule_map(cur, [target_prof_id], school_slug=school_slug, allow_sem4=allow_sem4)
                                p_revs = _fetch_top_reviews(cur, [target_prof_id], limit_per_prof=10)
                                ln = _compact_insight_row(prow, detailed=True)
                                if p_sched.get(target_prof_id):
                                    ln = f"{ln} | Hor: {p_sched[target_prof_id]}"
                                if p_revs.get(target_prof_id):
                                    rv = p_revs[target_prof_id]
                                    ln = f"{ln} | Reseñas ({len(rv)}): {' ; '.join(rv)}"
                                block = _pack_within_budget("Contexto previo recordado (profesor):", [ln], budget)
                                if block:
                                    _mark_mode(True, recalled=True)
                                    db_sections.append(block)
                                    budget -= len(block) + 2
                                    return

                # 3. Accent-insensitive keyword search over precomputed AI insights (strictly scoped)
                if keywords and budget > 180:
                    like_clauses = " OR ".join(["unaccent(LOWER(i.full_name)) LIKE %s"] * len(keywords))
                    match_score_expr = " + ".join(
                        ["CASE WHEN unaccent(LOWER(i.full_name)) LIKE %s THEN 1 ELSE 0 END"] * len(keywords)
                    )
                    params: list[Any] = [f"%{kw}%" for kw in keywords]
                    school_filter = ""
                    if school_slug:
                        subj_clause = "AND co.subject_id = ANY(%s)" if scoped_subj_ids else ""
                        sem4_sub_clause = (
                            "AND NOT (inst.slug = 'fingenieria' AND s.subject_code = ANY(%s))"
                            if not allow_sem4
                            else ""
                        )
                        school_filter = f"""
                            AND EXISTS (
                                SELECT 1
                                FROM official.offering_instructors oi
                                JOIN official.course_offerings co ON co.id = oi.offering_id
                                JOIN official.institutions inst ON inst.id = co.institution_id
                                JOIN official.subjects s ON s.id = co.subject_id
                                WHERE oi.instructor_id = i.id
                                  AND inst.slug = %s
                                  {subj_clause}
                                  {sem4_sub_clause}
                            )
                        """
                        params.append(str(school_slug))
                        if scoped_subj_ids:
                            params.append(scoped_subj_ids)
                        if not allow_sem4:
                            params.append(list(_RESTRICTED_SEM4_CODES))
                    params.extend([f"%{kw}%" for kw in keywords])
                    cur.execute(
                        f"""
                        SELECT i.full_name, {_PROF_INSIGHT_COLS}
                        FROM official.instructors i
                        JOIN ai.professor_insights pi
                          ON pi.instructor_id = i.id AND pi.is_latest = TRUE
                        WHERE ({like_clauses}) {school_filter}
                        ORDER BY ({match_score_expr}) DESC, COALESCE(i.real_score, pi.global_score) DESC NULLS LAST, pi.source_reviews_count DESC NULLS LAST
                        LIMIT 5
                        """,
                        params,
                    )
                    rows = cur.fetchall()
                    if rows:
                        detailed_top = len(rows) == 1
                        lines = [
                            _compact_insight_row(r, detailed=(detailed_top or idx == 0))
                            for idx, r in enumerate(rows)
                        ]
                        block = _pack_within_budget("Coincidencias relevantes:", lines, budget)
                        if block:
                            _mark_mode(detailed_top or len(rows) > 0)
                            db_sections.append(block)
                            budget -= len(block) + 2

                # 4. Top-N fallback for broad recommendation queries
                if not db_sections and school_slug and budget > 180 and any(
                    w in _strip_accents(message.lower())
                    for w in ("mejor", "recomienda", "ranking", "top", "profesor", "profe")
                ):
                    cur.execute(
                        f"""
                        SELECT i.full_name, {_PROF_INSIGHT_COLS}
                        FROM official.instructors i
                        JOIN ai.professor_insights pi
                          ON pi.instructor_id = i.id AND pi.is_latest = TRUE
                        WHERE EXISTS (
                            SELECT 1
                            FROM official.offering_instructors oi
                            JOIN official.course_offerings co ON co.id = oi.offering_id
                            JOIN official.institutions inst ON inst.id = co.institution_id
                            WHERE oi.instructor_id = i.id AND inst.slug = %s
                        )
                          AND pi.source_reviews_count >= 5
                        ORDER BY COALESCE(i.real_score, pi.global_score) DESC NULLS LAST, pi.source_reviews_count DESC NULLS LAST
                        LIMIT 5
                        """,
                        (str(school_slug),),
                    )
                    rows = cur.fetchall()
                    if rows:
                        lines = [_compact_insight_row(r, detailed=False) for r in rows]
                        block = _pack_within_budget(f"Top en {school_slug}:", lines, budget)
                        if block:
                            _mark_mode(False)
                            db_sections.append(block)

        try:
            if conn is not None:
                _query_with_conn(conn)
            else:
                with psycopg.connect(
                    db_url,
                    connect_timeout=4,
                    options="-c default_transaction_read_only=on -c statement_timeout=3000",
                ) as own_conn:
                    _query_with_conn(own_conn)
        except Exception as exc:
            logger.warning("Read-only RAG context fetch failed: %s", exc)
        return "\n\n".join(db_sections)

    cache_key = (
        f"v6|{route}|{school_slug}|{allow_sem4}|{active_subject_name}|{instructor_id}|"
        f"{','.join(map(str, compare_prof_ids))}|"
        f"{','.join(map(str, visible_inst_ids))}|"
        f"{','.join(map(str, scoped_subj_ids))}|"
        f"{','.join(map(str, offering_ids[:10]))}|"
        f"{snap.get('activeOptionNumber')}|"
        f"{bool(ctx.get('contextLog'))}|"
        f"{','.join(map(str, _extract_referenced_options(message, None)))}|"
        f"{','.join(keywords)}|{_strip_accents(message.lower())[:120]}"
    )
    db_text = _cached_fetch(cache_key, _run_db)
    if prof_mode_out is not None and db_text:
        if prof_mode_out.get("mode") == "none":
            if "Pilares:" in db_text:
                prof_mode_out["mode"] = "full"
            elif "Eval:" in db_text or "Reseñas (" in db_text:
                prof_mode_out["mode"] = "compact"
        if "Contexto previo recordado" in db_text:
            prof_mode_out["recalled"] = "1"
    if db_text:
        sections.append(db_text)
    return "\n\n".join(sections)[:MAX_CONTEXT_CHARS]


# Fields already rendered explicitly by fetch_readonly_context (omit to save tokens)
_REDUNDANT_SNAP_KEYS = {
    "options",
    "compareSchedules",
    "activeScheduleSummary",
    "visibleInstructorIds",
    "scopedSubjectIds",
    "schoolSlug",
    "activeSubjectName",
    "instructorId",
    "offeringCount",
}


def _format_screen_snapshot(snapshot: Any, max_chars: int = 550) -> str:
    if not isinstance(snapshot, dict) or not snapshot:
        return ""
    compact = {
        k: v
        for k, v in snapshot.items()
        if k not in _REDUNDANT_SNAP_KEYS and v is not None and v != "" and v != []
    }
    if isinstance(snapshot.get("options"), list) and snapshot["options"]:
        compact["loadedOptions"] = [
            o.get("n") for o in snapshot["options"] if isinstance(o, dict) and o.get("n") is not None
        ]
    if not compact:
        return ""
    raw = _json.dumps(compact, ensure_ascii=False, separators=(",", ":"))
    return f"Estado visible en pantalla: {raw[:max_chars]}"


def _prepare_rag_request(
    *,
    message: str,
    history_window: list[dict[str, str]] | None,
    context: dict[str, Any] | None,
    user_scope: dict[str, Any] | None,
    top_score_out: list[float] | None = None,
) -> tuple[RouteDecision, list[dict[str, str]], bool, int, str, bool]:
    """Run router -> skill -> parallel SQL + embedding/vector retrieval -> messages."""
    scope = user_scope or {}
    allow_sem4 = bool(scope.get("whitelistedSem4", False))
    ctx = context or {}
    prof_mode_out: dict[str, str] = {"mode": "none", "recalled": "0"}

    decision = decide_route(
        message=message,
        context=context,
        has_history=bool(history_window),
    )
    if decision.out_of_scope:
        return decision, [], False, 0, "none", False

    skill = get_skill(decision.skill)
    rag_parts: list[str] = []
    if skill.manual:
        rag_parts.append(f"Manual [{skill.id}]: {skill.manual}")

    snap_text = _format_screen_snapshot(ctx.get("screenSnapshot"))
    if snap_text:
        rag_parts.append(snap_text)

    source_types = _SKILL_SOURCE_TYPES.get(skill.id)
    do_vector = decision.needs_vector and (source_types is None or len(source_types) > 0)

    vector_hits = 0
    db_url = _get_db_url()
    if do_vector and db_url:
        # Parallelize Cloudflare AI embedding HTTP call with PostgreSQL exact SQL fetch!
        embed_future = _EXECUTOR.submit(embed_query, message)
        try:
            with psycopg.connect(
                db_url,
                connect_timeout=4,
                options="-c default_transaction_read_only=on -c statement_timeout=3000",
            ) as req_conn:
                sql_context = fetch_readonly_context(
                    message, context, conn=req_conn, allow_sem4=allow_sem4, prof_mode_out=prof_mode_out, skill_id=skill.id
                )
                if sql_context:
                    rag_parts.append(sql_context)
                try:
                    q_vec = embed_future.result(timeout=3.2)
                except Exception:
                    q_vec = None
                hits = hybrid_vector_search(
                    conn=req_conn,
                    query=message,
                    school_slug=ctx.get("schoolSlug"),
                    limit=4,
                    source_types=source_types or None,
                    query_vector=q_vec,
                    score_out=top_score_out,
                )
                if hits:
                    vector_hits = len(hits)
                    vec_lines = [f"[{st}] {txt[:280]}" for st, txt in hits]
                    rag_parts.append("Memoria semántica:\n" + "\n".join(vec_lines))
        except Exception as exc:
            logger.warning("Ephemeral RAG DB fetch skipped: %s", exc)
    else:
        sql_context = fetch_readonly_context(
            message, context, allow_sem4=allow_sem4, prof_mode_out=prof_mode_out, skill_id=skill.id
        )
        if sql_context:
            rag_parts.append(sql_context)

    base_budget = max(
        800,
        min(max(decision.token_budget_chars or 0, skill.default_budget_chars), MAX_CONTEXT_CHARS),
    )
    if (
        str(ctx.get("route") or "").startswith("/app/generador/resultados")
        and len(_extract_referenced_options(message, None)) >= 2
    ):
        budget = MAX_CONTEXT_CHARS
    else:
        budget = base_budget
    rag_context = "\n\n".join(rag_parts)[:budget]
    sys_content = _SYSTEM_PROMPT + (f"\n\nContexto actual:\n{rag_context}" if rag_context else "")

    messages: list[dict[str, str]] = [{"role": "system", "content": sys_content}]
    for turn in (history_window or [])[-8:]:
        role = turn.get("role")
        content = (turn.get("content") or "").strip()
        if role in ("user", "assistant") and content:
            messages.append({"role": role, "content": content[:900]})
    messages.append({"role": "user", "content": message.strip()})

    return (
        decision,
        messages,
        bool(rag_context),
        vector_hits,
        prof_mode_out.get("mode", "none"),
        prof_mode_out.get("recalled") == "1",
    )


def _ordered_candidates(providers: list[str]) -> list[str]:
    now_mono = time.monotonic()
    ready = [p for p in providers if _PROVIDER_COOLDOWN_UNTIL.get(p, 0.0) <= now_mono]
    cooled = [p for p in providers if _PROVIDER_COOLDOWN_UNTIL.get(p, 0.0) > now_mono]
    return ready + cooled


def _build_bifrost_headers() -> tuple[str, dict[str, str]]:
    _ensure_env()
    base_url = (os.getenv("BIFROST_BASE_URL") or "http://127.0.0.1:8080").rstrip("/")
    vk = os.getenv("BIFROST_RAG_VIRTUAL_KEY") or os.getenv("BIFROST_VIRTUAL_KEY") or ""
    api_key = os.getenv("BIFROST_API_KEY") or ""
    headers: dict[str, str] = {"Content-Type": "application/json"}
    if vk:
        headers["x-bf-vk"] = vk
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    return base_url, headers


def _extract_content_text(content: Any) -> str:
    """Safely extract text whether a provider returns `str` or OpenAI/Gemini content block list."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "".join(parts)
    return ""


def call_bifrost_rag(
    *,
    message: str,
    history_window: list[dict[str, str]] | None = None,
    context: dict[str, Any] | None = None,
    user_scope: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Production Cuadrix JSON pipeline with server-side quota enforcement."""
    _ensure_env()
    t0 = time.perf_counter()
    scope = user_scope or {}
    user_sub = scope.get("sub") if isinstance(scope.get("sub"), str) else None
    user_email = scope.get("email") if isinstance(scope.get("email"), str) else None
    user_name = scope.get("name") if isinstance(scope.get("name"), str) else None
    is_unlimited = bool(scope.get("unlimitedQuota", False))
    query_id = uuid.uuid4().hex
    screen_route = str((context or {}).get("route") or "")

    quota = get_quota_status(user_sub, unlimited=is_unlimited)
    if user_sub and not is_unlimited and quota["remaining"] <= 0:
        log_chat_query(
            client_query_id=query_id,
            user_sub=user_sub,
            user_email=user_email,
            topic="quota_exceeded",
            screen_route=screen_route,
            prompt_text=message,
            latency_ms=round((time.perf_counter() - t0) * 1000),
            status="quota_exceeded",
        )
        return {
            "error": "Has alcanzado tu límite diario de 20 consultas. Reinicia a medianoche (hora CDMX).",
            "quotaExceeded": True,
            "quota": quota,
            "queryId": query_id,
        }

    top_scores: list[float] = []
    decision, messages, has_context, vector_hits, prof_mode, recalled_ctx = _prepare_rag_request(
        message=message,
        history_window=history_window,
        context=context,
        user_scope=scope,
        top_score_out=top_scores,
    )
    top_score = top_scores[0] if top_scores else None
    if decision.out_of_scope:
        elapsed_ms = round((time.perf_counter() - t0) * 1000)
        log_chat_query(
            client_query_id=query_id,
            user_sub=user_sub,
            user_email=user_email,
            topic="spam",
            skill_used="out_of_scope",
            screen_route=screen_route,
            router_source=decision.source,
            prompt_text=message,
            latency_ms=elapsed_ms,
            status="out_of_scope",
        )
        return {
            "reply": OUT_OF_SCOPE_REPLY,
            "provider": "cuadrix-guard",
            "model": "out_of_scope",
            "skill": "out_of_scope",
            "profContextMode": "none",
            "recalledContext": False,
            "routerSource": decision.source,
            "hasContext": False,
            "vectorHits": 0,
            "latencyMs": elapsed_ms,
            "quota": quota,
            "queryId": query_id,
        }

    cfg = load_config()
    providers = cfg.ordered_enabled()
    if not providers:
        raise RuntimeError(
            "No hay proveedores activos en aiserve. Activa al menos uno con `aiserve on <provider>`."
        )

    base_url, headers = _build_bifrost_headers()
    client = _get_http_client(cfg.timeout_seconds)
    last_error = "No provider responded"

    for provider in _ordered_candidates(providers):
        model = get_provider_model(provider)
        payload: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": cfg.temperature,
            "max_tokens": cfg.max_output_tokens,
        }
        effort = _LOWEST_THINKING_EFFORT.get(provider)
        if effort:
            payload["reasoning_effort"] = effort
        try:
            resp = client.post(
                f"{base_url}/v1/chat/completions",
                headers=headers,
                json=payload,
                timeout=cfg.timeout_seconds,
            )
            if resp.status_code != 200:
                if resp.status_code == 429 or resp.status_code >= 500:
                    _PROVIDER_COOLDOWN_UNTIL[provider] = time.monotonic() + _COOLDOWN_SECONDS
                last_error = f"{provider} ({resp.status_code}): {resp.text[:160]}"
                continue
            data = resp.json()
            choice = (data.get("choices") or [{}])[0]
            raw_reply = _extract_content_text((choice.get("message") or {}).get("content")).strip()
            reply = _THINK_RE.sub("", raw_reply).strip()
            if not reply:
                last_error = f"{provider}: respuesta vacía"
                continue
            # Increment quota ONLY after a real successful reply
            _ok, updated_quota = consume_quota_if_allowed(user_sub, unlimited=is_unlimited)
            elapsed_ms = round((time.perf_counter() - t0) * 1000)
            usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
            tok_in = usage.get("prompt_tokens") or max(1, sum(len(m["content"]) for m in messages) // 4)
            tok_out = usage.get("completion_tokens") or max(1, len(reply) // 4)
            log_chat_query(
                client_query_id=query_id,
                user_sub=user_sub,
                user_email=user_email,
                user_name=user_name,
                topic=decision.skill,
                intent=prof_mode if prof_mode != "none" else None,
                skill_used=decision.skill,
                screen_route=screen_route,
                router_source=decision.source,
                prof_context_mode=prof_mode,
                recalled_context=recalled_ctx,
                prompt_text=message,
                retrieval_count=vector_hits,
                top_similarity_score=top_score,
                model_used=model,
                provider=provider,
                tokens_in=int(tok_in),
                tokens_out=int(tok_out),
                latency_ms=elapsed_ms,
                status="ok",
            )
            return {
                "reply": reply,
                "provider": provider,
                "model": model,
                "skill": decision.skill,
                "profContextMode": prof_mode,
                "recalledContext": recalled_ctx,
                "routerSource": decision.source,
                "hasContext": has_context,
                "vectorHits": vector_hits,
                "latencyMs": elapsed_ms,
                "quota": updated_quota,
                "queryId": query_id,
            }
        except Exception as exc:
            _PROVIDER_COOLDOWN_UNTIL[provider] = time.monotonic() + _COOLDOWN_SECONDS
            last_error = f"{provider}: {exc}"
            continue

    raise RuntimeError(f"Todos los proveedores de aiserve fallaron: {last_error}")


def _sse_event(payload: dict[str, Any]) -> bytes:
    return f"data: {_json.dumps(payload, ensure_ascii=False)}\n\n".encode("utf-8")


def call_bifrost_rag_stream(
    *,
    message: str,
    history_window: list[dict[str, str]] | None = None,
    context: dict[str, Any] | None = None,
    user_scope: dict[str, Any] | None = None,
) -> Iterator[bytes]:
    """Real SSE token streaming pipeline: Bifrost (`stream: true`) -> Oracle -> CF -> UI."""
    _ensure_env()
    t0 = time.perf_counter()
    scope = user_scope or {}
    user_sub = scope.get("sub") if isinstance(scope.get("sub"), str) else None
    user_email = scope.get("email") if isinstance(scope.get("email"), str) else None
    user_name = scope.get("name") if isinstance(scope.get("name"), str) else None
    is_unlimited = bool(scope.get("unlimitedQuota", False))
    query_id = uuid.uuid4().hex
    screen_route = str((context or {}).get("route") or "")

    quota = get_quota_status(user_sub, unlimited=is_unlimited)
    if user_sub and not is_unlimited and quota["remaining"] <= 0:
        log_chat_query(
            client_query_id=query_id,
            user_sub=user_sub,
            user_email=user_email,
            topic="quota_exceeded",
            screen_route=screen_route,
            prompt_text=message,
            latency_ms=round((time.perf_counter() - t0) * 1000),
            status="quota_exceeded",
        )
        yield _sse_event({
            "error": "Has alcanzado tu límite diario de 20 consultas. Reinicia a medianoche (hora CDMX).",
            "quotaExceeded": True,
            "quota": quota,
            "queryId": query_id,
        })
        yield b"data: [DONE]\n\n"
        return

    top_scores: list[float] = []
    decision, messages, has_context, vector_hits, prof_mode, recalled_ctx = _prepare_rag_request(
        message=message,
        history_window=history_window,
        context=context,
        user_scope=scope,
        top_score_out=top_scores,
    )
    top_score = top_scores[0] if top_scores else None
    if decision.out_of_scope:
        elapsed_ms = round((time.perf_counter() - t0) * 1000)
        log_chat_query(
            client_query_id=query_id,
            user_sub=user_sub,
            user_email=user_email,
            topic="spam",
            skill_used="out_of_scope",
            screen_route=screen_route,
            router_source=decision.source,
            prompt_text=message,
            latency_ms=elapsed_ms,
            status="out_of_scope",
        )
        yield _sse_event({
            "token": OUT_OF_SCOPE_REPLY,
            "meta": {
                "queryId": query_id,
                "provider": "cuadrix-guard",
                "model": "out_of_scope",
                "skill": "out_of_scope",
                "profContextMode": "none",
                "recalledContext": False,
                "routerSource": decision.source,
                "hasContext": False,
                "vectorHits": 0,
                "quota": quota,
            },
        })
        yield b"data: [DONE]\n\n"
        return

    # Emit initial context metadata immediately so the UI badge updates before first token
    yield _sse_event({
        "meta": {
            "queryId": query_id,
            "skill": decision.skill,
            "profContextMode": prof_mode,
            "recalledContext": recalled_ctx,
            "routerSource": decision.source,
            "hasContext": has_context,
            "vectorHits": vector_hits,
        }
    })

    cfg = load_config()
    providers = cfg.ordered_enabled()
    if not providers:
        yield _sse_event({"error": "No hay proveedores activos en aiserve."})
        yield b"data: [DONE]\n\n"
        return

    base_url, headers = _build_bifrost_headers()
    client = _get_http_client(cfg.timeout_seconds)
    last_error = "No provider responded"

    for provider in _ordered_candidates(providers):
        model = get_provider_model(provider)
        payload: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": cfg.temperature,
            "max_tokens": cfg.max_output_tokens,
            "stream": True,
        }
        effort = _LOWEST_THINKING_EFFORT.get(provider)
        if effort:
            payload["reasoning_effort"] = effort

        emitted_any = False
        emitted_chars = 0
        in_think = False
        pending_buf = ""
        try:
            with client.stream(
                "POST",
                f"{base_url}/v1/chat/completions",
                headers=headers,
                json=payload,
                timeout=cfg.timeout_seconds,
            ) as resp:
                if resp.status_code != 200:
                    if resp.status_code == 429 or resp.status_code >= 500:
                        _PROVIDER_COOLDOWN_UNTIL[provider] = time.monotonic() + _COOLDOWN_SECONDS
                    last_error = f"{provider} ({resp.status_code})"
                    continue

                for line in resp.iter_lines():
                    if not line or not line.startswith("data:"):
                        continue
                    data_str = line[5:].strip()
                    if data_str == "[DONE]":
                        break
                    try:
                        chunk = _json.loads(data_str)
                    except Exception:
                        continue
                    delta = _extract_content_text(((chunk.get("choices") or [{}])[0].get("delta") or {}).get("content"))
                    if not delta:
                        continue
                    # Filter <think>...</think> blocks cleanly even across chunk boundaries
                    pending_buf += delta
                    while pending_buf:
                        if in_think:
                            end_idx = pending_buf.find("</think>")
                            if end_idx == -1:
                                pending_buf = ""
                                break
                            pending_buf = pending_buf[end_idx + 8 :]
                            in_think = False
                        else:
                            start_idx = pending_buf.find("<think>")
                            if start_idx == -1:
                                yield _sse_event({"token": pending_buf})
                                emitted_any = True
                                emitted_chars += len(pending_buf)
                                pending_buf = ""
                            else:
                                before = pending_buf[:start_idx]
                                if before:
                                    yield _sse_event({"token": before})
                                    emitted_any = True
                                    emitted_chars += len(before)
                                pending_buf = pending_buf[start_idx + 7 :]
                                in_think = True

            if emitted_any:
                _ok, updated_quota = consume_quota_if_allowed(user_sub, unlimited=is_unlimited)
                elapsed_ms = round((time.perf_counter() - t0) * 1000)
                tok_in = max(1, sum(len(m["content"]) for m in messages) // 4)
                tok_out = max(1, emitted_chars // 4)
                log_chat_query(
                    client_query_id=query_id,
                    user_sub=user_sub,
                    user_email=user_email,
                    user_name=user_name,
                    topic=decision.skill,
                    intent=prof_mode if prof_mode != "none" else None,
                    skill_used=decision.skill,
                    screen_route=screen_route,
                    router_source=decision.source,
                    prof_context_mode=prof_mode,
                    recalled_context=recalled_ctx,
                    prompt_text=message,
                    retrieval_count=vector_hits,
                    top_similarity_score=top_score,
                    model_used=model,
                    provider=provider,
                    tokens_in=tok_in,
                    tokens_out=tok_out,
                    latency_ms=elapsed_ms,
                    status="ok",
                )
                yield _sse_event({
                    "meta": {
                        "queryId": query_id,
                        "provider": provider,
                        "model": model,
                        "skill": decision.skill,
                        "profContextMode": prof_mode,
                        "recalledContext": recalled_ctx,
                        "routerSource": decision.source,
                        "hasContext": has_context,
                        "vectorHits": vector_hits,
                        "latencyMs": elapsed_ms,
                        "quota": updated_quota,
                    }
                })
                yield b"data: [DONE]\n\n"
                return
            last_error = f"{provider}: stream vacío"
        except Exception as exc:
            if emitted_any:
                _ok, updated_quota = consume_quota_if_allowed(user_sub, unlimited=is_unlimited)
                elapsed_ms = round((time.perf_counter() - t0) * 1000)
                log_chat_query(
                    client_query_id=query_id,
                    user_sub=user_sub,
                    user_email=user_email,
                    user_name=user_name,
                    topic=decision.skill,
                    intent=prof_mode if prof_mode != "none" else None,
                    skill_used=decision.skill,
                    screen_route=screen_route,
                    router_source=decision.source,
                    prof_context_mode=prof_mode,
                    recalled_context=recalled_ctx,
                    prompt_text=message,
                    retrieval_count=vector_hits,
                    top_similarity_score=top_score,
                    model_used=model,
                    provider=provider,
                    tokens_in=max(1, sum(len(m["content"]) for m in messages) // 4),
                    tokens_out=max(1, emitted_chars // 4),
                    latency_ms=elapsed_ms,
                    status="partial_stream",
                )
                yield _sse_event({"meta": {"queryId": query_id, "provider": provider, "quota": updated_quota}})
                yield b"data: [DONE]\n\n"
                return
            _PROVIDER_COOLDOWN_UNTIL[provider] = time.monotonic() + _COOLDOWN_SECONDS
            last_error = f"{provider}: {exc}"
            continue

    log_chat_query(
        client_query_id=query_id,
        user_sub=user_sub,
        user_email=user_email,
        user_name=user_name,
        topic=decision.skill,
        intent=prof_mode if prof_mode != "none" else None,
        skill_used=decision.skill,
        screen_route=screen_route,
        router_source=decision.source,
        prof_context_mode=prof_mode,
        recalled_context=recalled_ctx,
        prompt_text=message,
        retrieval_count=vector_hits,
        top_similarity_score=top_score,
        latency_ms=round((time.perf_counter() - t0) * 1000),
        status="error",
    )
    yield _sse_event({"error": f"Todos los proveedores de aiserve fallaron: {last_error}"})
    yield b"data: [DONE]\n\n"
