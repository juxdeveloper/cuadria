#!/usr/bin/env python3
"""Unified scraper for Facultad de Ciencias (UNAM — CU).

Endpoints (from scrap/schools/fciencias/spec.yaml):
  1. GET /docencia/horarios/indice                        -> drupal-settings-json (term, careers, plans)
  2. GET /docencia/horarios/indiceplan/{term}/{plan}      -> drupal-settings-json (plan subjects)
  3. GET /docencia/horarios/{term}/{plan}/{subject}       -> drupal-settings-json (groups, helpers, schedules, quota)
"""

from __future__ import annotations

import json
import re
from typing import Any, Iterable

from chronos_scrapers.base import BaseSchoolScraper
from chronos_scrapers.models import (
    AvailabilityInput,
    InstructorInput,
    OfferingInput,
    ScheduleBlockInput,
)
from chronos_scrapers.normalize import canonicalize_term, clean_text, parse_time_range

ENTRY_URL = "https://www.fciencias.unam.mx/docencia/horarios/indice"
PLAN_URL_TMPL = "https://www.fciencias.unam.mx/docencia/horarios/indiceplan/{term}/{plan}"
SUBJECT_URL_TMPL = "https://www.fciencias.unam.mx/docencia/horarios/{term}/{plan}/{subject}"

DRUPAL_SETTINGS_RE = re.compile(
    r'<script[^>]*data-drupal-selector="drupal-settings-json"[^>]*>(.*?)</script>',
    re.S,
)

DAY_KEYS = [
    (1, "profesor_horario__lu"),
    (2, "profesor_horario__ma"),
    (3, "profesor_horario__mi"),
    (4, "profesor_horario__ju"),
    (5, "profesor_horario__vi"),
    (6, "profesor_horario__sa"),
]


def extract_drupal_settings(html_text: str) -> dict[str, Any]:
    match = DRUPAL_SETTINGS_RE.search(html_text)
    if not match:
        raise ValueError("drupal-settings-json script tag not found")
    return json.loads(match.group(1))


def _format_person(person: dict[str, Any]) -> str:
    parts = [
        person.get("persona__nombre") or "",
        person.get("persona__apellido_1") or "",
        person.get("persona__apellido_2") or "",
    ]
    return " ".join(p.strip() for p in parts if p and p.strip())


def parse_subject_groups(
    settings: dict[str, Any],
    subject_code: str,
    *,
    career_code: str | None = None,
    career_name: str | None = None,
    plan_code: str | None = None,
    plan_name: str | None = None,
) -> list[OfferingInput]:
    """Parse FCiencias drupalSettings JSON for a subject into OfferingInput records."""
    grupos = (
        settings.get("queryhorarios", {})
        .get("data", {})
        .get("grupos_por_asignatura", [])
    )
    offerings: list[OfferingInput] = []

    for item in grupos:
        gg = item.get("grupo__grupo") or {}
        asig = gg.get("grupo__asignatura") or {}
        subject_name = clean_text(asig.get("asignatura__nombre")) or subject_code
        group_code = clean_text(str(gg.get("grupo__clave") or ""))
        if not group_code:
            continue

        ext_group_id = str(gg.get("grupo__id")) if gg.get("grupo__id") is not None else None

        instructors: list[InstructorInput] = []
        seen_inst: set[tuple[str, str]] = set()
        blocks: list[ScheduleBlockInput] = []

        for prof_entry in item.get("grupo__profesores") or []:
            persona = prof_entry.get("profesor__persona") or {}
            name = _format_person(persona)
            ext_person_id = (
                str(persona.get("persona__id")) if persona.get("persona__id") is not None else None
            )
            horarios = prof_entry.get("profesor__horarios") or []

            role_labels = [
                clean_text((h.get("grupo__cargo") or {}).get("cargo__nombre_corto"))
                for h in horarios
            ]
            primary_label = next((lbl for lbl in role_labels if lbl), "")

            if "Profesor" in role_labels or not role_labels:
                role = "professor"
            elif any("Lab" in lbl for lbl in role_labels):
                role = "lab_helper"
            else:
                role = "helper"

            if name and (name, role) not in seen_inst:
                seen_inst.add((name, role))
                instructors.append(
                    InstructorInput(
                        raw_name=name,
                        role=role,
                        raw_role_label=primary_label or None,
                        name_format="FIRST_LAST",
                        external_id=ext_person_id,
                    )
                )

            for h in horarios:
                cargo = clean_text((h.get("grupo__cargo") or {}).get("cargo__nombre_corto"))
                if "Lab" in cargo:
                    btype = "lab"
                elif cargo and cargo != "Profesor":
                    btype = "ayudantia"
                else:
                    btype = "class"

                start_raw = h.get("profesor_horario__hora_inicio")
                end_raw = h.get("profesor_horario__hora_termino")
                hours_str = f"{start_raw} - {end_raw}" if start_raw and end_raw else ""
                start_t, end_t = parse_time_range(hours_str)
                classroom = clean_text((h.get("profesor_horario__lugar") or {}).get("lugar__nombre")) or None

                active_days = [day_num for day_num, key in DAY_KEYS if h.get(key)]
                if active_days:
                    for day_num in active_days:
                        blocks.append(
                            ScheduleBlockInput(
                                day_of_week=day_num,
                                start_time=start_t,
                                end_time=end_t,
                                classroom=classroom,
                                block_type=btype,
                                instructor_raw_name=name or None,
                                raw_schedule=hours_str or None,
                            )
                        )
                elif start_t or classroom:
                    blocks.append(
                        ScheduleBlockInput(
                            day_of_week=None,
                            start_time=start_t,
                            end_time=end_t,
                            classroom=classroom,
                            block_type=btype,
                            instructor_raw_name=name or None,
                            raw_schedule=hours_str or None,
                        )
                    )

        cupo = gg.get("grupo__cupo")
        alumnos = gg.get("grupo__alumnos")
        availability: AvailabilityInput | None = None
        if cupo is not None:
            total = max(0, int(cupo))
            enrolled = max(0, int(alumnos or 0))
            availability = AvailabilityInput(
                total_seats=total,
                enrolled_seats=enrolled,
                seats_left=max(0, total - enrolled),
                is_live=True,
            )

        offerings.append(
            OfferingInput(
                subject_code=str(subject_code),
                subject_name=subject_name,
                group_code=group_code,
                instructors=tuple(instructors),
                schedule_blocks=tuple(blocks),
                availability=availability,
                career_code=career_code,
                career_name=career_name,
                plan_code=plan_code,
                plan_name=plan_name,
                external_group_id=ext_group_id,
            )
        )

    return offerings


class FCienciasScraper(BaseSchoolScraper):
    """Production scraper for Facultad de Ciencias (UNAM)."""

    source_slug = "fciencias"
    rate_limit_rps = 2.0

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._entry_settings: dict[str, Any] = {}

    def discover_term(self) -> tuple[str, str | None]:
        _, html_text = self.http.get_text(ENTRY_URL)
        self._entry_settings = extract_drupal_settings(html_text)
        raw_term = str(self._entry_settings.get("semestre") or "")
        return canonicalize_term(raw_term), raw_term or None

    def iter_units(self, term_code: str, raw_term: str | None) -> Iterable[tuple[str, Any]]:
        term_param = raw_term or term_code.replace("-", "")
        especialidades = (
            self._entry_settings.get("queryData", {})
            .get("data", {})
            .get("especialidades_periodo", [])
        )
        seen_units: set[str] = set()

        for esp in especialidades:
            career_code = str(esp.get("especialidad__id") or "")
            career_name = clean_text(esp.get("especialidad__nombre"))
            for plan in esp.get("especialidad__planes") or []:
                plan_code = str(plan.get("plan__id") or "")
                plan_name = clean_text(plan.get("plan__nombre"))
                if not plan_code:
                    continue

                _, plan_html = self.http.get_text(
                    PLAN_URL_TMPL.format(term=term_param, plan=plan_code)
                )
                plan_data = extract_drupal_settings(plan_html)
                bloques = (
                    plan_data.get("querygruposplan", {})
                    .get("data", {})
                    .get("grupos_por_plan", [])
                )
                for bloque in bloques:
                    for subj_entry in bloque.get("plan__grupos_bloque") or []:
                        asig = subj_entry.get("asignatura__asignatura") or {}
                        subj_id = asig.get("asignatura__id")
                        if subj_id is None:
                            continue
                        unit_key = f"{plan_code}:{subj_id}"
                        if unit_key in seen_units:
                            continue
                        seen_units.add(unit_key)
                        yield unit_key, {
                            "career_code": career_code,
                            "career_name": career_name,
                            "plan_code": plan_code,
                            "plan_name": plan_name,
                            "subject_code": str(subj_id),
                        }

    def scrape_unit(
        self, unit_key: str, unit_ctx: Any, term_code: str, raw_term: str | None
    ) -> list[OfferingInput]:
        term_param = raw_term or term_code.replace("-", "")
        url = SUBJECT_URL_TMPL.format(
            term=term_param,
            plan=unit_ctx["plan_code"],
            subject=unit_ctx["subject_code"],
        )
        _, html_text = self.http.get_text(url)
        settings = extract_drupal_settings(html_text)
        return parse_subject_groups(
            settings,
            unit_ctx["subject_code"],
            career_code=unit_ctx["career_code"],
            career_name=unit_ctx["career_name"],
            plan_code=unit_ctx["plan_code"],
            plan_name=unit_ctx["plan_name"],
        )


if __name__ == "__main__":
    raise SystemExit(FCienciasScraper.run_cli())
