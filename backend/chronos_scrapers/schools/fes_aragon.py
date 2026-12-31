#!/usr/bin/env python3
"""Unified scraper for FES Aragón (UNAM).

Direct JSON API (from scrap/schools/fes_aragon/spec.yaml):
  1. GET queysA.php?tipo=0                         -> semesters
  2. GET queysA.php?tipo=1                         -> careers
  3. GET queysA.php?tipo=4&sem={sem}&carr={carr}   -> groups
  4. GET queysA.php?tipo=2&sem={sem}&carr={carr}&grupo={grupo} -> schedule rows
"""

from __future__ import annotations

from typing import Any, Iterable
import urllib.parse

from chronos_scrapers.base import BaseSchoolScraper
from chronos_scrapers.models import (
    AvailabilityInput,
    InstructorInput,
    OfferingInput,
    ScheduleBlockInput,
)
from chronos_scrapers.normalize import canonicalize_term, clean_text, parse_time_range

BASE_API = "https://www.aragon.unam.mx/horarios/horarios/index_archivos/php/queysA.php"
REFERER_URL = "https://www.aragon.unam.mx/horarios/horarios/horarios/"
DAY_FIELDS = [
    (1, "LU"),
    (2, "MA"),
    (3, "MI"),
    (4, "JU"),
    (5, "VI"),
    (6, "SA"),
]


def parse_aragon_rows(
    rows: list[dict[str, Any]],
    *,
    career_code: str | None = None,
    career_name: str | None = None,
) -> list[OfferingInput]:
    """Parse FES Aragón `queysA.php?tipo=2` JSON rows into OfferingInput records."""
    offerings: list[OfferingInput] = []

    for row in rows:
        subject_code = clean_text(str(row.get("clv_materia") or ""))
        subject_name = clean_text(str(row.get("nomb_cmateria") or ""))
        group_code = clean_text(str(row.get("grupo") or ""))
        if not subject_code or not group_code:
            continue

        prof_raw = clean_text(str(row.get("nomb_prof") or ""))
        instructors = (
            (InstructorInput(raw_name=prof_raw, role="professor", name_format="LAST_FIRST"),)
            if prof_raw
            else ()
        )

        classroom_raw = clean_text(str(row.get("clv_salon") or ""))
        classroom = None if not classroom_raw or classroom_raw.upper() == "SINDEF" else classroom_raw

        blocks: list[ScheduleBlockInput] = []
        for day_num, api_key in DAY_FIELDS:
            raw_time = (row.get(api_key) or "").strip()
            if not raw_time:
                continue
            start_t, end_t = parse_time_range(raw_time)
            blocks.append(
                ScheduleBlockInput(
                    day_of_week=day_num,
                    start_time=start_t,
                    end_time=end_t,
                    classroom=classroom,
                    block_type="class",
                    raw_schedule=clean_text(raw_time),
                )
            )

        cupo_raw = clean_text(str(row.get("cupo") or ""))
        availability = (
            AvailabilityInput(total_seats=int(cupo_raw), is_live=False)
            if cupo_raw.isdigit()
            else None
        )

        offering_type = clean_text(str(row.get("tipoclase") or "")) or "P"

        offerings.append(
            OfferingInput(
                subject_code=subject_code,
                subject_name=subject_name or subject_code,
                group_code=group_code,
                instructors=instructors,
                schedule_blocks=tuple(blocks),
                availability=availability,
                offering_type=offering_type,
                career_code=career_code,
                career_name=career_name,
            )
        )

    return offerings


class FESAragonScraper(BaseSchoolScraper):
    """Production scraper for FES Aragón (UNAM)."""

    source_slug = "fes_aragon"
    rate_limit_rps = 2.0
    default_headers = {"Referer": REFERER_URL}

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._sem_id: str = ""

    def _api_get(self, params: dict[str, str]) -> Any:
        url = f"{BASE_API}?{urllib.parse.urlencode(params)}"
        return self.http.request_json(url)

    def discover_term(self) -> tuple[str, str | None]:
        semesters = self._api_get({"tipo": "0"})
        if not semesters:
            raise RuntimeError("FES Aragón returned empty semester list")
        latest = semesters[-1]
        self._sem_id = str(latest["id_semestre"])
        term_label = clean_text(str(latest.get("nombre") or self._sem_id))
        return canonicalize_term(term_label), self._sem_id

    def iter_units(self, term_code: str, raw_term: str | None) -> Iterable[tuple[str, Any]]:
        sem_id = raw_term or self._sem_id
        careers = self._api_get({"tipo": "1"}) or []
        for carr in careers:
            carr_id = str(carr.get("id_area") or "")
            carr_name = clean_text(str(carr.get("nombre") or ""))
            if not carr_id:
                continue
            groups = self._api_get({"tipo": "4", "sem": sem_id, "carr": carr_id}) or []
            for grp in groups:
                group_code = clean_text(str(grp.get("grupo") or ""))
                if not group_code:
                    continue
                yield f"{carr_id}:{group_code}", {
                    "sem_id": sem_id,
                    "career_code": carr_id,
                    "career_name": carr_name,
                    "group_code": group_code,
                }

    def scrape_unit(
        self, unit_key: str, unit_ctx: Any, term_code: str, raw_term: str | None
    ) -> list[OfferingInput]:
        rows = self._api_get(
            {
                "tipo": "2",
                "sem": unit_ctx["sem_id"],
                "carr": unit_ctx["career_code"],
                "grupo": unit_ctx["group_code"],
            }
        )
        if not isinstance(rows, list):
            return []
        return parse_aragon_rows(
            rows,
            career_code=unit_ctx["career_code"],
            career_name=unit_ctx["career_name"],
        )


if __name__ == "__main__":
    raise SystemExit(FESAragonScraper.run_cli())
