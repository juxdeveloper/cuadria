"""Definitive token-lean Spanish prompt builder & stratified review selector (v3.0-es)."""

from __future__ import annotations

from collections import Counter
from datetime import date
import json
import re
import unicodedata

from chronos_ai.schemas import ProfessorInputBundle, ReviewRecord

PROMPT_VERSION = "v3.0-es"

# Domain keywords boosting selection of high-signal reviews (evaluation, workload, clarity, support)
_INFO_KEYWORDS = (
    "examen", "examenes", "parcial", "final", "tarea", "tareas", "serie", "series",
    "proyecto", "proyectos", "practica", "practicas", "laboratorio", "equipo",
    "asistencia", "lista", "falta", "faltas", "califica", "evalua", "rubrica",
    "porcentaje", "pondera", "vale", "criterio", "explica", "claro", "claridad",
    "duda", "dudas", "apoyo", "ayuda", "extra", "reposicion", "respet", "amable",
    "groser", "barco", "dificil", "facil", "clase", "participa", "entrega", "exenta",
)

# Max chars kept from any single verbose review so one essay never crowds out 10 reviews
_MAX_SINGLE_REVIEW_CHARS = 700

SYSTEM_PROMPT_ES = """\
Analista académico UNAM. Evalúa solo el contexto dado (reseñas + resumen numérico) en español neutro. Sin alucinar ni usar datos externos.
Formato entrada: [AAAA-MM|Mat|Cal|Fac|As|N] texto (Cal=calidad 0-10, Fac=facilidad 0-10 donde 10=más fácil, As=asistencia obligatoria S/N, N=nota obtenida 0-10).
Prioriza patrones repetidos y reseñas recientes; cruza siempre con el resumen global (100% de reseñas).

ESTILO Y LONGITUD:
- Cada `*_reason`: 1 frase directa, 20-150 chars, evidencia concreta de SU eje (sin repetir profesor, puntaje, muletillas como "los alumnos dicen" ni otros ejes).
- Primero `*_reason`, luego `*_score` (0.0-10.0, 1 decimal coherente). Si hay poca mención, infiere estimación realista (5.0-6.5 si es neutro).
- PROHIBIDO escribir "no se puede determinar", "no especificada" o "sin evidencia".

RÚBRICA (TODAS 10=mejor/más fácil/más libre):
Calidad:
- explanation_clarity: 9-10 claro/estructurado | 7-8.9 bueno | 5-6.9 irregular | 3-4.9 confuso | 0-2.9 no explica.
- evaluation_fairness: 9-10 rúbrica clara/justa | 7-8.9 justo | 5-6.9 ambiguo | 3-4.9 arbitrario | 0-2.9 injusto.
- student_support: 9-10 accesible/extra/reposición | 7-8.9 apoya | 5-6.9 básico | 3-4.9 rígido | 0-2.9 nulo.
- kindness_env: 9-10 empático/respetuoso | 7-8.9 cordial | 5-6.9 neutro | 3-4.9 tenso/sarcástico | 0-2.9 hostil.
Facilidad:
- exams: 9-10 muy accesibles | 7-8.9 alineados/justos | 5-6.9 exigentes/largos | 3-4.9 duros | 0-2.9 extremos.
- homework_projects: 9-10 ligera/nula | 7-8.9 moderada | 5-6.9 considerable | 3-4.9 pesada | 0-2.9 excesiva.
- classwork: 9-10 nulo/ligero | 7-8.9 ocasional | 5-6.9 frecuente | 3-4.9 constante | 0-2.9 diario/pesado.
Asistencia (informativo, cruza Asist.oblig%):
- mandatory_attendance: 9-10 libre/no pasa lista | 7-8.9 rara/bono | 5-6.9 ocasional | 3-4.9 estricta | 0-2.9 obligatoria.

`expected_evaluation`: objeto JSON {"components":[{"name":"3-32 chars","pct":entero,"detail":"10-85 chars"}],"summary":"20-160 chars"}.
- 2 a 6 componentes distintos, ordenados mayor→menor, suma exacta `pct`=100. `summary`: 1 frase general sin repetir porcentajes.

`advantages` y `disadvantages`: EXACTAMENTE 10 elementos distintos c/u, 12-75 chars, 1 idea concreta accionable por elemento, orden frecuencia×impacto. Si hay pocas reseñas, desglosa matices reales sin inventar ni repetir. Sin viñetas ni números.

Responde SOLO JSON válido del esquema, sin texto extra ni Markdown.
"""


def _normalize_for_match(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text)
    ascii_text = "".join(ch for ch in nfkd if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", ascii_text).strip().lower()


_PLACEHOLDER_REVIEWS = {
    "[comentario esperando revision]",
    "comentario esperando revision",
    "[comentario bloqueado]",
    "comentario bloqueado",
    "[comentario eliminado]",
    "comentario eliminado",
    "[comentario borrado]",
    "comentario borrado",
    "[comentario moderado]",
    "comentario moderado",
    "sin comentario",
    "sin comentarios",
    "ninguno",
    "ninguna",
    "n/a",
    "na",
    "none",
    "null",
}

_LOW_SIGNAL_ONE_WORD = {
    "ok", "bien", "mal", "bueno", "buena", "malo", "mala", "equis", "meh",
    "sip", "nop", "hola", "si", "no", "nada", "todo", "etc", "profe", "prof",
    "profesor", "profesora", "maestro", "maestra",
}

_MODERATION_BRACKET_RE = re.compile(r"^\[[^\]]*comentario[^\]]*\]$", re.IGNORECASE)
_ALPHA_RE = re.compile(r"[a-z]")


def _clean_review_text(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _fmt_num(value: float) -> str:
    """Compact number formatting: 8.0 -> '8', 8.5 -> '8.5', 7.25 -> '7.2'."""
    rounded = round(value, 1)
    if rounded.is_integer():
        return str(int(rounded))
    return f"{rounded:.1f}"


def classify_review_noise(text: str) -> str | None:
    """Return a noise reason tag if a review text is useless for LLM analysis, else None."""
    cleaned = _clean_review_text(text)
    if not cleaned:
        return "blank"
    norm = _normalize_for_match(cleaned)
    if not norm:
        return "blank"
    if norm in _PLACEHOLDER_REVIEWS or _MODERATION_BRACKET_RE.match(norm):
        return "placeholder"
    letters = _ALPHA_RE.findall(norm)
    if len(letters) < 3:
        return "no_text"
    if len(set(letters)) == 1:
        return "garbage"
    stripped_words = re.findall(r"[a-z]+", norm)
    if len(stripped_words) == 1 and stripped_words[0] in _LOW_SIGNAL_ONE_WORD:
        return "trivial"
    return None


def is_useful_review_text(text: str) -> bool:
    """Return True if review text carries meaningful signal for LLM analysis."""
    return classify_review_noise(text) is None


def _info_score(review: ReviewRecord) -> float:
    """Rank review informativeness: length (capped at 600 chars) + domain keyword density."""
    text = _clean_review_text(review.text_review)
    length_score = min(len(text), 600) / 600.0
    norm = _normalize_for_match(text)
    keyword_hits = sum(1 for kw in _INFO_KEYWORDS if kw in norm)
    keyword_score = min(keyword_hits, 9) / 9.0
    return (0.55 * length_score) + (0.45 * keyword_score)


def _date_sort_key(review: ReviewRecord) -> tuple[date, int]:
    return (review.addition_date or date.min, review.review_id)


def select_reviews(
    reviews: list[ReviewRecord],
    *,
    max_reviews: int = 180,
    min_chars_when_capping: int = 40,
) -> list[ReviewRecord]:
    """Filter, deduplicate, and stratified-sample reviews up to `max_reviews`.

    Buckets when capping: 45% recent, 35% highest-info (evaluation/workload), 20% score extremes,
    with <= 50% per-subject cap when multiple subjects exist, returned newest -> oldest.
    """
    if max_reviews <= 0:
        return []

    sorted_all = sorted(reviews, key=_date_sort_key, reverse=True)
    deduped: list[ReviewRecord] = []
    seen_texts: set[str] = set()
    for rev in sorted_all:
        if not is_useful_review_text(rev.text_review):
            continue
        cleaned = _clean_review_text(rev.text_review)
        norm = _normalize_for_match(cleaned)
        if norm in seen_texts:
            continue
        seen_texts.add(norm)
        deduped.append(rev)

    if len(deduped) <= max_reviews:
        return deduped

    substantive = [r for r in deduped if len(_clean_review_text(r.text_review)) >= min_chars_when_capping]
    short_fallback = [r for r in deduped if len(_clean_review_text(r.text_review)) < min_chars_when_capping]
    pool = substantive if len(substantive) >= max_reviews else (substantive + short_fallback)

    distinct_subjects = {
        _normalize_for_match(r.subject)
        for r in pool
        if r.subject and r.subject.strip()
    }
    enforce_subject_cap = len(distinct_subjects) >= 2
    per_subject_limit = max(1, int(max_reviews * 0.50)) if enforce_subject_cap else max_reviews

    selected: list[ReviewRecord] = []
    selected_ids: set[int] = set()
    subject_counts: Counter[str] = Counter()

    def _subj_key(r: ReviewRecord) -> str:
        return _normalize_for_match(r.subject) if (r.subject and r.subject.strip()) else "__unknown__"

    def _try_add(candidates: list[ReviewRecord], target_count: int, respect_subject_cap: bool = True) -> None:
        added = 0
        for r in candidates:
            if added >= target_count or len(selected) >= max_reviews:
                break
            if r.review_id in selected_ids:
                continue
            sk = _subj_key(r)
            if respect_subject_cap and enforce_subject_cap and sk != "__unknown__":
                if subject_counts[sk] >= per_subject_limit:
                    continue
            selected.append(r)
            selected_ids.add(r.review_id)
            subject_counts[sk] += 1
            added += 1

    recent_target = int(round(max_reviews * 0.45))
    info_target = int(round(max_reviews * 0.35))
    extreme_target = max_reviews - recent_target - info_target

    by_recent = sorted(pool, key=_date_sort_key, reverse=True)
    _try_add(by_recent, recent_target)

    by_info = sorted(pool, key=lambda r: (_info_score(r), _date_sort_key(r)), reverse=True)
    _try_add(by_info, info_target)

    scored = [r for r in pool if r.score is not None and r.review_id not in selected_ids]
    lowest_first = sorted(scored, key=lambda r: (r.score, -_info_score(r)))
    highest_first = sorted(scored, key=lambda r: (-(r.score or 0.0), -_info_score(r)))
    interleaved_extremes: list[ReviewRecord] = []
    seen_ext: set[int] = set()
    for lo, hi in zip(lowest_first, highest_first):
        if lo.review_id not in seen_ext:
            interleaved_extremes.append(lo)
            seen_ext.add(lo.review_id)
        if hi.review_id not in seen_ext:
            interleaved_extremes.append(hi)
            seen_ext.add(hi.review_id)
    _try_add(interleaved_extremes, extreme_target)

    if len(selected) < max_reviews:
        _try_add(by_recent, max_reviews - len(selected), respect_subject_cap=True)
    if len(selected) < max_reviews:
        _try_add(by_recent, max_reviews - len(selected), respect_subject_cap=False)

    return sorted(selected, key=_date_sort_key, reverse=True)


def format_review_line(review: ReviewRecord) -> str:
    """Compact wire entry matching legend: `[AAAA-MM|Mat|Cal|Fac|As|N] texto`."""
    ym = review.addition_date.strftime("%Y-%m") if review.addition_date else "-"
    subj = _clean_review_text(review.subject) if review.subject else "-"
    if len(subj) > 28:
        subj = subj[:26].rstrip() + "…"

    cal = _fmt_num(review.score) if review.score is not None else "-"
    fac = _fmt_num(review.easiness) if review.easiness is not None else "-"
    att = "-" if review.mandatory_attendance is None else ("S" if review.mandatory_attendance else "N")
    grade = (
        _fmt_num(review.given_grade)
        if (review.given_grade is not None and 0.0 <= review.given_grade <= 10.0)
        else "-"
    )

    text = _clean_review_text(review.text_review)
    if len(text) > _MAX_SINGLE_REVIEW_CHARS:
        cut = text[:_MAX_SINGLE_REVIEW_CHARS].rsplit(" ", 1)[0]
        text = (cut if cut else text[:_MAX_SINGLE_REVIEW_CHARS]) + "…"

    return f"[{ym}|{subj}|{cal}|{fac}|{att}|{grade}] {text}"


def format_header_summary(bundle: ProfessorInputBundle, shown_count: int) -> str:
    """Build compact quantitative header computed in Python with unified 10=mejor/fácil polarity."""
    segments: list[str] = []
    if shown_count < bundle.total_reviews:
        segments.append(f"Total:{bundle.total_reviews}(muestra:{shown_count})")
    else:
        segments.append(f"Total:{bundle.total_reviews}")

    if bundle.mp_global_score is not None:
        segments.append(f"Cal.MP:{bundle.mp_global_score:.1f}")
    if bundle.mp_difficulty_level is not None:
        # MisProfesores stores difficulty_level inverted (0=easy, 10=hard); normalize to 10=easy!
        mp_facilidad = max(0.0, min(10.0, 10.0 - bundle.mp_difficulty_level))
        segments.append(f"Fac.MP:{mp_facilidad:.1f}")
    if bundle.mp_recommendation_pct is not None:
        segments.append(f"Recom:{bundle.mp_recommendation_pct:.0f}%")
    if bundle.mandatory_attendance_pct is not None and bundle.attendance_sample_size > 0:
        segments.append(
            f"Asist.oblig:{bundle.mandatory_attendance_pct:.0f}%(n={bundle.attendance_sample_size})"
        )
    if bundle.avg_given_grade is not None:
        segments.append(f"Nota.prom:{bundle.avg_given_grade:.1f}")

    # Top real subjects across ALL reviews (skip placeholder dashes like "---")
    subj_counts = Counter(
        _clean_review_text(r.subject)[:28]
        for r in bundle.reviews
        if r.subject and len(_ALPHA_RE.findall(_normalize_for_match(r.subject))) >= 2
    )
    if subj_counts:
        top_subj = ",".join(f"{name}:{cnt}" for name, cnt in subj_counts.most_common(4))
        segments.append(f"Mats:[{top_subj}]")

    if bundle.mp_tags:
        top_tags = sorted(bundle.mp_tags.items(), key=lambda kv: (-kv[1], kv[0]))[:8]
        tag_str = ",".join(f"{name.lower()}:{count}" for name, count in top_tags)
        segments.append(f"Tags:[{tag_str}]")

    return " | ".join(segments)


def estimate_tokens_es(text: str) -> int:
    """Conservative token estimate for Spanish text (~3.0 chars/token + overhead)."""
    return max(1, int(len(text) / 3.0) + 1)


def build_messages(
    bundle: ProfessorInputBundle,
    *,
    max_reviews: int = 180,
    max_input_tokens: int | None = None,
    include_professor_name: bool = False,
) -> tuple[list[dict[str, str]], int]:
    """Build compact `[system, user]` messages (no professor name bias, zero cédula data)."""
    selected = select_reviews(bundle.reviews, max_reviews=max_reviews)

    if max_input_tokens is not None:
        fixed_overhead = estimate_tokens_es(SYSTEM_PROMPT_ES) + 450
        review_budget = max(300, max_input_tokens - fixed_overhead)
        fitted: list[ReviewRecord] = []
        used_tokens = 0
        for rev in selected:
            line_tokens = estimate_tokens_es(format_review_line(rev)) + 2
            if fitted and (used_tokens + line_tokens) > review_budget:
                break
            fitted.append(rev)
            used_tokens += line_tokens
        selected = fitted

    header = format_header_summary(bundle, shown_count=len(selected))

    lines: list[str] = []
    if include_professor_name:
        lines.append(f"Profesor: {bundle.full_name}")
    lines.append(f"Resumen: {header}")
    lines.append(f"Reseñas ({len(selected)}/{bundle.total_reviews}, reciente→antigua):")
    for rev in selected:
        lines.append(format_review_line(rev))

    user_content = "\n".join(lines)
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT_ES},
        {"role": "user", "content": user_content},
    ]
    return messages, len(selected)


def dump_prompt_preview(
    bundle: ProfessorInputBundle,
    *,
    max_reviews: int = 180,
    max_input_tokens: int | None = None,
) -> str:
    """Render a readable preview of the exact prompt payload for `--dry-run` inspection."""
    messages, selected_count = build_messages(
        bundle,
        max_reviews=max_reviews,
        max_input_tokens=max_input_tokens,
    )
    est_tokens = sum(estimate_tokens_es(m["content"]) for m in messages)
    meta = {
        "instructor_id": bundle.instructor_id,
        "prompt_version": PROMPT_VERSION,
        "total_reviews": bundle.total_reviews,
        "non_empty_reviews": bundle.non_empty_reviews,
        "selected_reviews": selected_count,
        "source_reviews_hash": bundle.source_reviews_hash,
        "estimated_prompt_tokens": est_tokens,
    }
    return (
        f"=== META ===\n{json.dumps(meta, ensure_ascii=False, indent=2)}\n\n"
        f"=== SYSTEM PROMPT ===\n{messages[0]['content']}\n\n"
        f"=== USER PROMPT ===\n{messages[1]['content']}\n"
    )
