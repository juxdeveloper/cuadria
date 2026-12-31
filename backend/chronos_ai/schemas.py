"""Pydantic schemas for Chronos AI professor analysis input and output (v3.0-es)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
import json
import re
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


@dataclass(frozen=True)
class ReviewRecord:
    """Minimal single review record loaded from `augmented.mp_reviews`."""

    review_id: int
    addition_date: date | None
    subject: str | None
    score: float | None
    easiness: float | None
    text_review: str
    mandatory_attendance: bool | None
    given_grade: float | None
    content_hash: str


@dataclass(frozen=True)
class ProfessorInputBundle:
    """Complete minimal input bundle for a single professor analysis (zero cédula data)."""

    instructor_id: int
    full_name: str
    mp_global_score: float | None
    mp_recommendation_pct: float | None
    mp_difficulty_level: float | None
    mp_tags: dict[str, int]
    total_ratings: int
    total_reviews: int
    non_empty_reviews: int
    mandatory_attendance_pct: float | None
    attendance_sample_size: int
    avg_given_grade: float | None
    reviews: list[ReviewRecord]
    source_reviews_hash: str


def _clean_text(value: str) -> str:
    return re.sub(r"\s+", " ", value).strip()


_FORBIDDEN_REFUSAL_RE = re.compile(
    r"\b(no se puede determinar|no es posible determinar|no especificada|no especificado|sin evidencia)\b",
    re.IGNORECASE,
)

_TOKEN_RE = re.compile(r"[a-záéíóúüñ0-9]{3,}", re.IGNORECASE)
_DEDUP_STOPWORDS = {
    "los", "las", "con", "del", "por", "una", "uno", "unos", "unas", "para",
    "muy", "mas", "más", "que", "todos", "todas", "sus", "este", "esta", "pero",
}


def _jaccard_tokens(a: str, b: str) -> float:
    ta = {w for w in _TOKEN_RE.findall(a.lower()) if w not in _DEDUP_STOPWORDS}
    tb = {w for w in _TOKEN_RE.findall(b.lower()) if w not in _DEDUP_STOPWORDS}
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / len(ta | tb)


class EvaluationComponent(BaseModel):
    """Single weighted grading component inside `expected_evaluation`."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(
        ...,
        min_length=3,
        max_length=36,
        description="Etiqueta corta del componente (ej. 'Exámenes parciales').",
    )
    pct: int = Field(
        ...,
        ge=1,
        le=100,
        description="Porcentaje entero aproximado (1-100).",
    )
    detail: str = Field(
        ...,
        min_length=8,
        max_length=95,
        description="Matiz concreto en 1 frase corta (máx. 14 palabras).",
    )

    @field_validator("name", "detail", mode="before")
    @classmethod
    def _clean_field(cls, v: Any) -> str:
        if not isinstance(v, str):
            raise ValueError("Expected string")
        cleaned = _clean_text(v)
        if _FORBIDDEN_REFUSAL_RE.search(cleaned):
            raise ValueError(f"Refusal phrase not allowed: {cleaned[:60]}")
        return cleaned

    @field_validator("pct", mode="before")
    @classmethod
    def _coerce_pct(cls, v: Any) -> int:
        if isinstance(v, str):
            v = v.replace("%", "").strip()
        num = float(v)
        return int(round(num))


class ExpectedEvaluation(BaseModel):
    """Structured JSON grading breakdown guaranteed to sum to 100%."""

    model_config = ConfigDict(extra="forbid")

    components: list[EvaluationComponent] = Field(
        ...,
        min_length=1,
        max_length=6,
        description="De 2 a 6 componentes distintos ordenados de mayor a menor pct.",
    )
    summary: str = Field(
        ...,
        min_length=15,
        max_length=180,
        description="1 frase síntesis del criterio general sin repetir los porcentajes.",
    )

    @field_validator("summary", mode="before")
    @classmethod
    def _clean_summary(cls, v: Any) -> str:
        if not isinstance(v, str):
            raise ValueError("summary must be a string")
        cleaned = _clean_text(v)
        if _FORBIDDEN_REFUSAL_RE.search(cleaned):
            raise ValueError(f"Refusal phrase not allowed: {cleaned[:60]}")
        return cleaned

    @model_validator(mode="after")
    def _normalize_components(self) -> ExpectedEvaluation:
        # Sort descending by percentage
        ordered = sorted(self.components, key=lambda c: (-c.pct, c.name.lower()))
        total = sum(c.pct for c in ordered)
        diff = 100 - total
        if diff != 0:
            # Tolerate small rounding slips (±3%) by adjusting the largest component cleanly
            if abs(diff) <= 3 and ordered[0].pct + diff >= 1:
                ordered[0] = ordered[0].model_copy(update={"pct": ordered[0].pct + diff})
            else:
                raise ValueError(f"expected_evaluation percentages must sum to 100 (got {total})")
        self.components = ordered
        return self

    def to_compact_json(self) -> str:
        """Deterministic compact JSON stored inside `ai.professor_insights.expected_evaluation`."""
        return json.dumps(self.model_dump(), ensure_ascii=False, separators=(",", ":"))


class ProfessorAnalysisOutput(BaseModel):
    """Structured LLM output matching `ai.professor_insights` (v3.0-es).

    Field order is intentional for medium/dense models:
    1. Each `*_reason` precedes its `*_score` (evidence before number).
    2. All 8 axes precede `expected_evaluation` (synthesized from the evidence).
    3. `advantages` and `disadvantages` come last so they stay consistent with all prior axes.
    """

    model_config = ConfigDict(extra="forbid")

    # --- Calidad de profesor (4 ejes; 10 = mejor) ---
    explanation_clarity_reason: str = Field(..., min_length=15, max_length=175)
    explanation_clarity_score: float = Field(..., ge=0.0, le=10.0)

    evaluation_fairness_reason: str = Field(..., min_length=15, max_length=175)
    evaluation_fairness_score: float = Field(..., ge=0.0, le=10.0)

    student_support_reason: str = Field(..., min_length=15, max_length=175)
    student_support_score: float = Field(..., ge=0.0, le=10.0)

    kindness_env_reason: str = Field(..., min_length=15, max_length=175)
    kindness_env_score: float = Field(..., ge=0.0, le=10.0)

    # --- Facilidad de la clase (3 ejes; 10 = más fácil/ligero) ---
    exams_reason: str = Field(..., min_length=15, max_length=175)
    exams_score: float = Field(..., ge=0.0, le=10.0)

    homework_projects_reason: str = Field(..., min_length=15, max_length=175)
    homework_projects_score: float = Field(..., ge=0.0, le=10.0)

    classwork_reason: str = Field(..., min_length=15, max_length=175)
    classwork_score: float = Field(..., ge=0.0, le=10.0)

    # --- Asistencia (informativo; 10 = libre/no pasa lista) ---
    mandatory_attendance_reason: str = Field(..., min_length=15, max_length=175)
    mandatory_attendance_score: float = Field(..., ge=0.0, le=10.0)

    # --- Forma de evaluación esperada (JSON estructurado) ---
    expected_evaluation: ExpectedEvaluation

    # --- Top 10 ventajas y desventajas (estrictamente 10 c/u, distintas, ordenadas por relevancia) ---
    advantages: list[str] = Field(..., min_length=10, max_length=10)
    disadvantages: list[str] = Field(..., min_length=10, max_length=10)

    @field_validator(
        "explanation_clarity_reason",
        "evaluation_fairness_reason",
        "student_support_reason",
        "kindness_env_reason",
        "exams_reason",
        "homework_projects_reason",
        "classwork_reason",
        "mandatory_attendance_reason",
        mode="before",
    )
    @classmethod
    def _normalize_reason(cls, v: Any) -> str:
        if not isinstance(v, str):
            raise ValueError("Reason must be a string")
        cleaned = _clean_text(v)
        if _FORBIDDEN_REFUSAL_RE.search(cleaned):
            raise ValueError(f"Reason must infer from context instead of refusing: {cleaned[:80]}")
        # Trim gracefully only if a model barely exceeded max length on a word boundary
        if len(cleaned) > 175:
            cut = cleaned[:172].rsplit(" ", 1)[0].rstrip(",;:")
            cleaned = (cut if len(cut) >= 15 else cleaned[:172]) + "."
        return cleaned

    @field_validator(
        "explanation_clarity_score",
        "evaluation_fairness_score",
        "student_support_score",
        "kindness_env_score",
        "exams_score",
        "homework_projects_score",
        "classwork_score",
        "mandatory_attendance_score",
        mode="before",
    )
    @classmethod
    def _round_score(cls, v: Any) -> float:
        num = float(v)
        return round(num, 2)

    @field_validator("expected_evaluation", mode="before")
    @classmethod
    def _parse_expected_evaluation(cls, v: Any) -> Any:
        if isinstance(v, str):
            stripped = v.strip()
            if stripped.startswith("{"):
                return json.loads(stripped)
            raise ValueError("expected_evaluation must be a structured JSON object")
        return v

    @field_validator("advantages", "disadvantages", mode="before")
    @classmethod
    def _clean_bullet_list(cls, v: Any) -> list[str]:
        if not isinstance(v, list):
            raise ValueError("Expected a list of strings")
        cleaned: list[str] = []
        seen_exact: set[str] = set()
        for item in v:
            if not isinstance(item, str):
                continue
            text = _clean_text(re.sub(r"^[\-\*\•\d\.\)\s]+", "", item))
            if not text or _FORBIDDEN_REFUSAL_RE.search(text):
                continue
            if len(text) > 90:
                cut = text[:87].rsplit(" ", 1)[0].rstrip(",;:")
                text = cut if len(cut) >= 10 else text[:87]
            key = text.lower()
            if key in seen_exact:
                continue
            # Reject near-duplicates (high content-token overlap) to keep every bullet distinct
            if any(_jaccard_tokens(text, existing) >= 0.58 for existing in cleaned):
                continue
            seen_exact.add(key)
            cleaned.append(text)
            if len(cleaned) >= 10:
                break
        return cleaned

    def to_db_params(self) -> dict[str, Any]:
        """Return fields formatted for insertion into `ai.professor_insights`."""
        return {
            "advantages": self.advantages,
            "disadvantages": self.disadvantages,
            "explanation_clarity_score": Decimal(f"{self.explanation_clarity_score:.2f}"),
            "explanation_clarity_reason": self.explanation_clarity_reason,
            "evaluation_fairness_score": Decimal(f"{self.evaluation_fairness_score:.2f}"),
            "evaluation_fairness_reason": self.evaluation_fairness_reason,
            "student_support_score": Decimal(f"{self.student_support_score:.2f}"),
            "student_support_reason": self.student_support_reason,
            "kindness_env_score": Decimal(f"{self.kindness_env_score:.2f}"),
            "kindness_env_reason": self.kindness_env_reason,
            "exams_score": Decimal(f"{self.exams_score:.2f}"),
            "exams_reason": self.exams_reason,
            "homework_projects_score": Decimal(f"{self.homework_projects_score:.2f}"),
            "homework_projects_reason": self.homework_projects_reason,
            "classwork_score": Decimal(f"{self.classwork_score:.2f}"),
            "classwork_reason": self.classwork_reason,
            "mandatory_attendance_score": Decimal(f"{self.mandatory_attendance_score:.2f}"),
            "mandatory_attendance_reason": self.mandatory_attendance_reason,
            "expected_evaluation": self.expected_evaluation.to_compact_json(),
        }


def _strip_schema_bloat(node: Any) -> Any:
    """Remove redundant `title`/`description` metadata so strict JSON Schema stays token-lean."""
    if isinstance(node, dict):
        return {
            k: _strip_schema_bloat(v)
            for k, v in node.items()
            if k not in ("title", "description")
        }
    if isinstance(node, list):
        return [_strip_schema_bloat(item) for item in node]
    return node


def build_openai_response_format() -> dict[str, Any]:
    """Return a compact OpenAI-compatible strict `json_schema` response_format dict."""
    schema = _strip_schema_bloat(ProfessorAnalysisOutput.model_json_schema())
    schema["additionalProperties"] = False
    defs = schema.get("$defs")
    if isinstance(defs, dict):
        for sub in defs.values():
            if isinstance(sub, dict):
                sub["additionalProperties"] = False
    return {
        "type": "json_schema",
        "json_schema": {
            "name": "chronos_professor_analysis",
            "strict": True,
            "schema": schema,
        },
    }
