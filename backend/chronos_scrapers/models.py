"""Standardized immutable data models shared across all Chronos scrapers."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, time
from typing import Any


@dataclass(frozen=True)
class InstructorInput:
    """Normalized instructor/helper assignment for a course offering."""

    raw_name: str
    role: str = "professor"  # 'professor' | 'helper' | 'lab_helper'
    raw_role_label: str | None = None
    name_format: str = "FIRST_LAST"  # 'FIRST_LAST' | 'LAST_FIRST'
    external_id: str | None = None
    email: str | None = None


@dataclass(frozen=True)
class ScheduleBlockInput:
    """Single atomic weekly schedule slot (one day + start/end time + classroom)."""

    day_of_week: int | None  # 1=Mon .. 7=Sun; None for async / A DISTANCIA
    start_time: time | None
    end_time: time | None
    classroom: str | None = None
    block_type: str = "class"  # 'class' | 'lab' | 'ayudantia' | 'async'
    instructor_raw_name: str | None = None
    raw_schedule: str | None = None


@dataclass(frozen=True)
class AvailabilityInput:
    """Seat capacity / live quota snapshot for an offering."""

    total_seats: int | None = None
    enrolled_seats: int | None = None
    seats_left: int | None = None
    is_live: bool = False


@dataclass(frozen=True)
class OfferingInput:
    """Canonical course-offering record emitted by every UNAM school scraper."""

    subject_code: str
    subject_name: str
    group_code: str
    instructors: tuple[InstructorInput, ...] = ()
    schedule_blocks: tuple[ScheduleBlockInput, ...] = ()
    availability: AvailabilityInput | None = None
    section_code: str = ""
    offering_type: str = "T"
    modality: str | None = None
    shift: str | None = None
    semester_number: int | None = None
    is_first_semester_only: bool = False
    syllabus_url: str | None = None
    career_code: str | None = None
    career_name: str | None = None
    plan_code: str | None = None
    plan_name: str | None = None
    external_group_id: str | None = None
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class MPUniversityInput:
    """University entry from misprofesores.com `/Universidades`."""

    mp_university_id: int
    slug: str
    name: str
    city: str
    state: str
    num_professors: int
    url: str


@dataclass(frozen=True)
class MPProfessorInput:
    """Professor listing / profile metrics from misprofesores.com."""

    mp_professor_id: int
    mp_university_id: int
    first_name: str
    last_name: str
    full_name: str
    faculty: str
    url: str
    slug: str = ""
    global_score: float | None = None
    recommendation_percentage: float | None = None
    difficulty_level: float | None = None
    tags: dict[str, int] = field(default_factory=dict)
    total_ratings: int = 0


@dataclass(frozen=True)
class MPReviewInput:
    """Individual student review from misprofesores.com."""

    mp_professor_id: int
    content_hash: str
    score: float | None
    easiness: float | None
    tags: dict[str, int]
    addition_date: date | None
    text_review: str
    subject: str | None
    mandatory_attendance: bool | None
    given_grade: float | None
    class_interest: str | None  # 'low' | 'med' | 'high' | None


@dataclass(frozen=True)
class CedulaInput:
    """Structured SEP Cedula Profesional license record."""

    cedula_number: str
    institution: str | None
    raw_profession: str | None
    degree_level: str | None
    profession: str | None
    is_undergraduate: bool
    year_issued: int | None
    first_name: str
    primer_apellido: str
    segundo_apellido: str | None
    gender: str | None
    tipo: str | None
    raw_payload: dict[str, Any] = field(default_factory=dict)
