"""Pure, deterministic text, name, schedule, and license normalization helpers."""

from __future__ import annotations

from datetime import date, time
import hashlib
import html
import re
import unicodedata

TAG_STRIP_RE = re.compile(r"<[^>]+>")
WHITESPACE_RE = re.compile(r"\s+")

# Ordered longest-first so compound Mexican academic titles match cleanly.
TITLE_PREFIX_RE = re.compile(
    r"^(?:"
    r"AYDTE\.?|AYUDANTE\.?|"
    r"M\.\s*EN\s*[A-ZÁÉÍÓÚÑ]\.?|"
    r"M\.\s*C\.?|M\.\s*I\.?|M\.\s*A\.?|M\.\s*D\.?|"
    r"(?:MI|MC|MA|MD)\.|"
    r"DR\.?|DRA\.?|"
    r"MTRO\.?|MTRA\.?|MAESTRO|MAESTRA|"
    r"ING\.?|LIC\.?|ARQ\.?|ACT\.?|FIS\.?|MAT\.?|BIOL\.?|QUIM\.?|"
    r"Q\.?\s*F\.?\s*B\.?|Q\.?\s*B\.?\s*P\.?|C\.?\s*P\.?|M\.?\s*V\.?\s*Z\.?|"
    r"PROF\.?|PROFA\.?|PROFR\.?|PROFRA\.?|ESP\.?|PSIC\.?|PED\.?"
    r")\s+",
    re.IGNORECASE,
)

UNASSIGNED_PROF_MARKERS = {
    "",
    "-",
    "POR ASIGNAR",
    "SIN PROFESOR",
    "PROFESOR PENDIENTE",
    "PENDIENTE",
    "* * PENDIENTE * *",
    "VACANTE",
    "SIN ASIGNAR",
    "NO ASIGNADO",
    "S/P",
}

DAY_TOKEN_MAP: dict[str, int] = {
    "LU": 1,
    "LUN": 1,
    "LUNES": 1,
    "MA": 2,
    "MAR": 2,
    "MARTES": 2,
    "MI": 3,
    "MIE": 3,
    "MIER": 3,
    "MIERCOLES": 3,
    "JU": 4,
    "JUE": 4,
    "JUEVES": 4,
    "VI": 5,
    "VIE": 5,
    "VIERNES": 5,
    "SA": 6,
    "SAB": 6,
    "SABADO": 6,
    "DO": 7,
    "DOM": 7,
    "DOMINGO": 7,
}

# Spanish surname connector particles kept attached to the following surname token.
SURNAME_PARTICLES = {"DE", "DEL", "LA", "LAS", "LOS", "SAN", "SANTA", "Y", "MC", "MAC", "VAN", "VON"}

TIME_RANGE_RE = re.compile(
    r"(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(?:-|a|A|al|AL|<br\s*/?>)\s*(\d{1,2})(?::(\d{2}))?(?::\d{2})?"
)

LICENCIATURA_RE = re.compile(r"^\s*LICENCIATURA\s+(?:EN|COMO|DE)\s+(.+)$", re.IGNORECASE)


def clean_text(raw: str | None) -> str:
    """Strip HTML tags, unescape HTML entities, and collapse whitespace."""
    if not raw:
        return ""
    stripped = TAG_STRIP_RE.sub(" ", raw)
    return WHITESPACE_RE.sub(" ", html.unescape(stripped)).strip()


def strip_accents(text: str) -> str:
    """Remove diacritics while preserving ASCII letters and Ñ -> N."""
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(ch for ch in decomposed if not unicodedata.combining(ch))


def normalize_key(text: str | None) -> str:
    """Canonical uppercase unaccented lookup key matching PostgreSQL normalized_name."""
    if not text:
        return ""
    return WHITESPACE_RE.sub(" ", strip_accents(text)).strip().upper()


def extract_title_and_name(raw_name: str) -> tuple[str | None, str]:
    """Strip leading Mexican academic titles and helper prefixes from a person's name.

    Returns (title_prefix, clean_name).
    """
    cleaned = clean_text(raw_name).lstrip("-").strip()
    # Strip trailing email if embedded in the name cell
    cleaned = re.sub(r"\s+\S+@\S+$", "", cleaned).strip()

    prefixes: list[str] = []
    while True:
        match = TITLE_PREFIX_RE.match(cleaned)
        if not match:
            break
        prefixes.append(match.group(0).strip())
        cleaned = cleaned[match.end() :].strip()

    title = " ".join(prefixes) if prefixes else None
    return title, cleaned


def is_unassigned_professor(raw_name: str | None) -> bool:
    """Return True if the string represents an unassigned/placeholder instructor."""
    if not raw_name:
        return True
    key = normalize_key(clean_text(raw_name).lstrip("-").strip())
    return key in UNASSIGNED_PROF_MARKERS or "PENDIENTE" in key or "POR ASIGNAR" in key


def canonicalize_term(raw_term: str | None) -> str:
    """Normalize UNAM term strings (e.g. '20271' -> '2027-1', '' -> 'unknown')."""
    if not raw_term:
        return "unknown"
    cleaned = clean_text(raw_term)
    m = re.search(r"(\d{4})\s*-?\s*([12])", cleaned)
    if m:
        return f"{m.group(1)}-{m.group(2)}"
    return cleaned or "unknown"


def parse_days(days_text: str | None) -> list[int]:
    """Parse Spanish day labels into sorted unique ISO weekdays (1=Mon..7=Sun)."""
    if not days_text:
        return []
    key = normalize_key(days_text)
    if "DISTANCIA" in key or "ASINC" in key:
        return []
    tokens = re.split(r"[\s,;/]+", key)
    days: list[int] = []
    for tok in tokens:
        if tok in ("Y", "E", ""):
            continue
        day_num = DAY_TOKEN_MAP.get(tok)
        if day_num is not None and day_num not in days:
            days.append(day_num)
    return days


def parse_time_range(hours_text: str | None) -> tuple[time | None, time | None]:
    """Parse a time range like '07:00 a 09:00', '10-12', or '08:30<br />10:00'."""
    if not hours_text:
        return None, None
    match = TIME_RANGE_RE.search(hours_text)
    if not match:
        return None, None
    sh, sm, eh, em = match.groups()
    start_h, start_m = int(sh), int(sm or 0)
    end_h, end_m = int(eh), int(em or 0)
    if not (0 <= start_h <= 23 and 0 <= start_m <= 59 and 0 <= end_h <= 23 and 0 <= end_m <= 59):
        return None, None
    start_t = time(start_h, start_m)
    end_t = time(end_h, end_m)
    if start_t >= end_t:
        return None, None
    return start_t, end_t


def _group_spanish_tokens(tokens: list[str]) -> list[str]:
    """Merge Spanish name particles ('DE LA CRUZ' -> single token)."""
    grouped: list[str] = []
    i = 0
    while i < len(tokens):
        buf = [tokens[i]]
        while buf[-1] in SURNAME_PARTICLES and i + 1 < len(tokens):
            i += 1
            buf.append(tokens[i])
        grouped.append(" ".join(buf))
        i += 1
    return grouped


def split_mexican_name(
    clean_name: str, name_format: str = "FIRST_LAST"
) -> tuple[str, str, str]:
    """Split a cleaned Mexican full name into (nombre, primer_apellido, segundo_apellido).

    Handles both FIRST_LAST ('CARLOS ALBERTO ROSAS GUTIERREZ') and
    LAST_FIRST ('ROSAS GUTIERREZ CARLOS ALBERTO') formats, keeping Spanish
    surname particles ('DE LA', 'DEL') attached.
    """
    norm = normalize_key(clean_name)
    raw_tokens = [t for t in re.split(r"[\s,]+", norm) if t]
    tokens = _group_spanish_tokens(raw_tokens)

    if len(tokens) < 2:
        return (norm, "", "")

    if name_format == "LAST_FIRST":
        if len(tokens) == 2:
            return (tokens[1], tokens[0], "")
        primer = tokens[0]
        segundo = tokens[1]
        nombre = " ".join(tokens[2:])
        return (nombre, primer, segundo)

    # Default: FIRST_LAST
    if len(tokens) == 2:
        return (tokens[0], tokens[1], "")
    segundo = tokens[-1]
    primer = tokens[-2]
    nombre = " ".join(tokens[:-2])
    return (nombre, primer, segundo)


def extract_licenciatura_profession(
    raw_profession: str | None,
) -> tuple[bool, str, str | None]:
    """Classify a SEP `profesion` string and strip 'LICENCIATURA EN ' when matched.

    Returns (is_undergraduate, degree_level, clean_profession).
    """
    if not raw_profession:
        return False, "OTHER", None
    cleaned = clean_text(raw_profession)
    norm = normalize_key(cleaned)

    m = LICENCIATURA_RE.match(cleaned)
    if m:
        return True, "LICENCIATURA", m.group(1).strip()

    if norm.startswith("MAESTRIA"):
        return False, "MAESTRIA", cleaned
    if norm.startswith("DOCTORADO"):
        return False, "DOCTORADO", cleaned
    if norm.startswith("ESPECIALIDAD"):
        return False, "ESPECIALIDAD", cleaned
    return False, "OTHER", cleaned


def compute_review_hash(
    addition_date: date | None,
    subject: str | None,
    score: float | None,
    easiness: float | None,
    text_review: str,
) -> str:
    """Deterministic SHA-256 fingerprint for a misprofesores.com review."""
    parts = [
        addition_date.isoformat() if addition_date else "",
        normalize_key(subject),
        f"{score:.2f}" if score is not None else "",
        f"{easiness:.2f}" if easiness is not None else "",
        normalize_key(text_review),
    ]
    payload = "|".join(parts).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()
