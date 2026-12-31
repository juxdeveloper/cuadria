#!/usr/bin/env python3
"""Unified scraper for Facultad de Ingeniería (UNAM — CU).

Endpoints (from scrap/schools/fingenieria/spec.yaml):
  1. GET .../programacion_horarios/listaAsignatura.js  -> subject catalog
  2. GET .../programacion_horarios/{subject_code}.html -> per-subject groups & live quota
"""

from __future__ import annotations

from html.parser import HTMLParser
import re
from typing import Any, Iterable

from chronos_scrapers.base import BaseSchoolScraper
from chronos_scrapers.models import (
    AvailabilityInput,
    InstructorInput,
    OfferingInput,
    ScheduleBlockInput,
)
from chronos_scrapers.normalize import canonicalize_term, clean_text, parse_days, parse_time_range

ENTRY_URL = "https://www.ssa.ingenieria.unam.mx/horarios.html"
BASE_URL = "https://www.ssa.ingenieria.unam.mx/cj/tmp/programacion_horarios"
SUBJECT_CATALOG_RE = re.compile(r"asignatura\['(\d+)'\]\s*=\s*'([^']*)';")


class _FIngTableParser(HTMLParser):
    """Parse desktop schedule table (`table.table-horarios-custom`) into tbody row groups."""

    def __init__(self) -> None:
        super().__init__()
        self.in_table = False
        self.in_tbody = False
        self.in_tr = False
        self.in_td = False
        self.current_tbody: list[list[str]] = []
        self.current_tr: list[str] = []
        self.current_td_parts: list[str] = []
        self.groups: list[list[list[str]]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_dict = dict(attrs)
        if tag == "table" and "table-horarios-custom" in (attr_dict.get("class") or ""):
            self.in_table = True
        elif self.in_table and tag == "tbody":
            self.in_tbody = True
            self.current_tbody = []
        elif self.in_tbody and tag == "tr":
            self.in_tr = True
            self.current_tr = []
        elif self.in_tr and tag == "td":
            self.in_td = True
            self.current_td_parts = []
        elif self.in_td and tag == "br":
            self.current_td_parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag == "table" and self.in_table:
            self.in_table = False
        elif tag == "tbody" and self.in_tbody:
            if self.current_tbody:
                self.groups.append(self.current_tbody)
            self.in_tbody = False
        elif tag == "tr" and self.in_tr:
            if self.current_tr:
                self.current_tbody.append(self.current_tr)
            self.in_tr = False
        elif tag == "td" and self.in_td:
            text = re.sub(r"[ \t]+", " ", "".join(self.current_td_parts)).strip()
            self.current_tr.append(text)
            self.in_td = False

    def handle_data(self, data: str) -> None:
        if self.in_td:
            self.current_td_parts.append(data)


def parse_subject_catalog(js_text: str) -> dict[str, str]:
    return {code: clean_text(name) for code, name in SUBJECT_CATALOG_RE.findall(js_text)}


def parse_subject_html(html_text: str, subject_code: str, subject_name: str) -> list[OfferingInput]:
    """Parse one FIngenieria subject HTML fragment into standardized OfferingInput records."""
    parser = _FIngTableParser()
    parser.feed(html_text)
    offerings: list[OfferingInput] = []

    for tbody_rows in parser.groups:
        first = tbody_rows[0]
        if len(first) < 9:
            continue

        code = clean_text(first[0]) or subject_code
        group_code = clean_text(first[1])
        prof_lines = [ln.strip() for ln in first[2].splitlines() if ln.strip()]
        raw_prof = prof_lines[0] if prof_lines else ""
        notes_text = " ".join(prof_lines[1:]) if len(prof_lines) > 1 else ""
        notes_upper = notes_text.upper()

        is_primer_ingreso = "PRIMER INGRESO" in notes_upper
        modality: str | None = None
        if "PRESENCIAL" in notes_upper:
            modality = "presencial"
        elif "DISTANCIA" in notes_upper or "LINEA" in notes_upper or "LÍNEA" in notes_upper:
            modality = "a_distancia"
        elif "HIBRID" in notes_upper or "HÍBRID" in notes_upper:
            modality = "hibrida"

        offering_type = clean_text(first[3]) or "T"
        block_type = "lab" if offering_type.upper() in ("L", "L+") else "class"

        raw_slots: list[tuple[str, str, str]] = [(first[5], first[4], first[6])]
        for extra_row in tbody_rows[1:]:
            if len(extra_row) >= 3:
                raw_slots.append((extra_row[1], extra_row[0], extra_row[2]))

        blocks: list[ScheduleBlockInput] = []
        for days_str, hours_str, classroom_str in raw_slots:
            start_t, end_t = parse_time_range(hours_str)
            days = parse_days(days_str)
            classroom = clean_text(classroom_str) or None
            if days:
                for day_num in days:
                    blocks.append(
                        ScheduleBlockInput(
                            day_of_week=day_num,
                            start_time=start_t,
                            end_time=end_t,
                            classroom=classroom,
                            block_type=block_type,
                            raw_schedule=f"{days_str} {hours_str}".strip(),
                        )
                    )
            elif start_t or classroom:
                blocks.append(
                    ScheduleBlockInput(
                        day_of_week=None,
                        start_time=start_t,
                        end_time=end_t,
                        classroom=classroom,
                        block_type="async" if not start_t else block_type,
                        raw_schedule=f"{days_str} {hours_str}".strip(),
                    )
                )

        availability: AvailabilityInput | None = None
        try:
            total = int(clean_text(first[7]))
            left = int(clean_text(first[8]))
            availability = AvailabilityInput(
                total_seats=max(0, total),
                enrolled_seats=max(0, total - left),
                seats_left=max(0, left),
                is_live=True,
            )
        except ValueError:
            availability = None

        instructors = (
            (InstructorInput(raw_name=raw_prof, role="professor", name_format="FIRST_LAST"),)
            if raw_prof
            else ()
        )

        offerings.append(
            OfferingInput(
                subject_code=code,
                subject_name=subject_name,
                group_code=group_code,
                instructors=instructors,
                schedule_blocks=tuple(blocks),
                availability=availability,
                offering_type=offering_type,
                modality=modality,
                is_first_semester_only=is_primer_ingreso,
                extra={"notes": notes_text} if notes_text else {},
            )
        )

    return offerings


class FIngenieriaScraper(BaseSchoolScraper):
    """Production scraper for Facultad de Ingeniería (UNAM)."""

    source_slug = "fingenieria"
    rate_limit_rps = 2.0

    def discover_term(self) -> tuple[str, str | None]:
        try:
            _, html_text = self.http.get_text(ENTRY_URL)
            m = re.search(r"20\d{2}\s*-\s*[12]", html_text)
            if m:
                raw = m.group(0)
                return canonicalize_term(raw), raw
        except Exception as exc:
            self.logger.warning("Could not detect term from entry page: %s", exc)
        return "2027-1", "2027-1"

    def iter_units(self, term_code: str, raw_term: str | None) -> Iterable[tuple[str, Any]]:
        _, catalog_js = self.http.get_text(f"{BASE_URL}/listaAsignatura.js")
        catalog = parse_subject_catalog(catalog_js)
        for code in sorted(catalog.keys()):
            yield code, catalog[code]

    def scrape_unit(
        self, unit_key: str, unit_ctx: Any, term_code: str, raw_term: str | None
    ) -> list[OfferingInput]:
        subject_code = unit_key
        subject_name = str(unit_ctx)
        _, html_text = self.http.get_text(f"{BASE_URL}/{subject_code}.html")
        return parse_subject_html(html_text, subject_code, subject_name)

    def post_run_hook(self, institution_id: int, term_id: int, run_id: int) -> None:
        linked = self.db.link_fingenieria_labs(institution_id)
        if linked:
            self.logger.info("[%s] Linked %d L+ lab subjects to theory subjects", self.source_slug, linked)


if __name__ == "__main__":
    raise SystemExit(FIngenieriaScraper.run_cli())
