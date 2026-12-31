#!/usr/bin/env python3
"""Unified scraper for Facultad de Ciencias Políticas y Sociales (UNAM — CU).

Endpoints (from scrap/schools/fpoliticas/spec.yaml):
  1. GET horxcoordtemp.php?area={area_code}&p=0  (7 areas: AN, AP, CC, CP, ID, RI, SO)
     Serves ISO-8859-1 HTML with live Insc./Disp./<meter max=...> quota.
"""

from __future__ import annotations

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

AREA_URL_TMPL = "https://escolares.politicas.unam.mx/sitio_sse/horarios/horxcoordtemp.php?area={area}&p=0"
AREAS: list[tuple[str, str]] = [
    ("AN", "Antropología"),
    ("AP", "Administración Pública"),
    ("CC", "Ciencias de la Comunicación"),
    ("CP", "Ciencia Política"),
    ("ID", "Idiomas / Otros"),
    ("RI", "Relaciones Internacionales"),
    ("SO", "Sociología"),
]

ROW_RE = re.compile(
    r"<tr><td bgcolor=(?:#e5e5e5|#FFFFFF|#FFFF00)>(.*?)</td></tr>",
    re.S | re.I,
)
TD_RE = re.compile(r"<td[^>]*>(.*?)(?=<td|</td></tr>|$)", re.S | re.I)
FIRST_A_RE = re.compile(r"<a\b[^>]*>(.*?)</a>", re.S | re.I)
MAILTO_RE = re.compile(r'href=["\']mailto:([^"\']+)["\']', re.I)
METER_MAX_RE = re.compile(r"<meter\b[^>]*\bmax=[\"']?(\d+)", re.S | re.I)
SCHEDULE_RE = re.compile(r"^(.*?)\s+(\d{1,2}-\d{1,2}|-)$")


def parse_area_html(
    page_html: str, area_code: str, area_name: str
) -> list[OfferingInput]:
    """Parse one FPoliticas area HTML table into standardized OfferingInput records."""
    offerings: list[OfferingInput] = []

    for row_body in ROW_RE.findall(page_html):
        tds = TD_RE.findall("<td bgcolor=x>" + row_body)
        if len(tds) < 8:
            continue

        subject_code = clean_text(tds[0])
        if not subject_code.isdigit():
            continue
        subject_name = clean_text(tds[1])
        group_code = clean_text(tds[2])
        if not group_code:
            continue

        prof_match = FIRST_A_RE.search(tds[3])
        prof_name = clean_text(prof_match.group(1)) if prof_match else clean_text(tds[3])
        mail_match = MAILTO_RE.search(tds[3])
        email = mail_match.group(1).strip().lower() if mail_match else None

        instructors = (
            (InstructorInput(raw_name=prof_name, role="professor", name_format="LAST_FIRST", email=email),)
            if prof_name
            else ()
        )

        raw_sched = clean_text(tds[4])
        classroom = clean_text(tds[5]) or None

        sched_m = SCHEDULE_RE.match(raw_sched)
        if sched_m:
            days_str = sched_m.group(1).strip()
            hours_str = None if sched_m.group(2) == "-" else sched_m.group(2)
        else:
            days_str = raw_sched
            hours_str = None

        days = parse_days(days_str)
        start_t, end_t = parse_time_range(hours_str)
        is_async = "DISTANCIA" in raw_sched.upper()
        modality = "a_distancia" if is_async else "presencial"

        blocks: list[ScheduleBlockInput] = []
        if days:
            for d in days:
                blocks.append(
                    ScheduleBlockInput(
                        day_of_week=d,
                        start_time=start_t,
                        end_time=end_t,
                        classroom=classroom,
                        block_type="class",
                        raw_schedule=raw_sched,
                    )
                )
        elif raw_sched or classroom:
            blocks.append(
                ScheduleBlockInput(
                    day_of_week=None,
                    start_time=start_t,
                    end_time=end_t,
                    classroom=classroom,
                    block_type="async" if is_async else "class",
                    raw_schedule=raw_sched or None,
                )
            )

        enrolled_str = clean_text(tds[6])
        seats_left_str = clean_text(tds[7])
        meter_match = METER_MAX_RE.search(tds[7])

        enrolled = int(enrolled_str) if enrolled_str.isdigit() else None
        seats_left = int(seats_left_str) if seats_left_str.isdigit() else None
        total_seats = int(meter_match.group(1)) if meter_match else (
            (enrolled + seats_left) if enrolled is not None and seats_left is not None else None
        )

        availability: AvailabilityInput | None = None
        if total_seats is not None or seats_left is not None or enrolled is not None:
            availability = AvailabilityInput(
                total_seats=total_seats,
                enrolled_seats=enrolled,
                seats_left=seats_left,
                is_live=True,
            )

        offerings.append(
            OfferingInput(
                subject_code=subject_code,
                subject_name=subject_name,
                group_code=group_code,
                instructors=instructors,
                schedule_blocks=tuple(blocks),
                availability=availability,
                modality=modality,
                career_code=area_code,
                career_name=area_name,
            )
        )

    return offerings


class FPoliticasScraper(BaseSchoolScraper):
    """Production scraper for Facultad de Ciencias Políticas y Sociales (UNAM)."""

    source_slug = "fpoliticas"
    rate_limit_rps = 2.0
    http_timeout = 45.0

    def discover_term(self) -> tuple[str, str | None]:
        try:
            _, sample_html = self.http.get_text(
                AREA_URL_TMPL.format(area="AP"), encoding="iso-8859-1"
            )
            m = re.search(r"20\d{2}\s*-\s*[12]", sample_html)
            if m:
                raw = m.group(0)
                return canonicalize_term(raw), raw
        except Exception as exc:
            self.logger.warning("Could not detect term from FPoliticas: %s", exc)
        return "2027-1", "2027-1"

    def iter_units(self, term_code: str, raw_term: str | None) -> Iterable[tuple[str, Any]]:
        for area_code, area_name in AREAS:
            yield area_code, area_name

    def scrape_unit(
        self, unit_key: str, unit_ctx: Any, term_code: str, raw_term: str | None
    ) -> list[OfferingInput]:
        _, page_html = self.http.get_text(
            AREA_URL_TMPL.format(area=unit_key), encoding="iso-8859-1"
        )
        return parse_area_html(page_html, area_code=unit_key, area_name=str(unit_ctx))


if __name__ == "__main__":
    raise SystemExit(FPoliticasScraper.run_cli())
