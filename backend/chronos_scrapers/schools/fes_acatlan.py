#!/usr/bin/env python3
"""Unified scraper for FES Acatlán (UNAM — SIIUAE).

3-step ASP session flow (from scrap/schools/fes_acatlan/spec.yaml):
  1. GET  MenuGrupoSIsaturacionORDInarioAlumno.ASP     -> ASPSESSIONID cookie + career options
  2. POST MenuGrupoSIsaturacionORDInarioAlumno1.asp    -> select career in server session
  3. GET  ProcesoGRUpoSISaturacionORDINArioAlumno.asp  -> schedule HTML (strip NUL bytes)
"""

from __future__ import annotations

from html.parser import HTMLParser
import html as html_lib
import re
from typing import Any, Iterable

from chronos_scrapers.base import BaseSchoolScraper
from chronos_scrapers.models import InstructorInput, OfferingInput, ScheduleBlockInput
from chronos_scrapers.normalize import canonicalize_term, clean_text, parse_days, parse_time_range

BASE_URL = "https://escolares.acatlan.unam.mx/HISTORIA/"
ENTRY_URL = BASE_URL + "MenuGrupoSIsaturacionORDInarioAlumno.ASP"
STEP1_URL = BASE_URL + "MenuGrupoSIsaturacionORDInarioAlumno1.asp"
RESULT_URL = BASE_URL + "ProcesoGRUpoSISaturacionORDINArioAlumno.asp"

# Classic ASP omits closing </option> tags
OPTION_RE = re.compile(r'<option[^>]*value=["\']([^"\']+)["\'][^>]*>([^<\r\n]*)', re.I)


class _DespimpParser(HTMLParser):
    """Extract rows from `table#despimp`."""

    def __init__(self) -> None:
        super().__init__()
        self.in_table = False
        self.in_row = False
        self.in_cell = False
        self.current_row: list[tuple[str, str]] = []
        self.current_tag = ""
        self.current_text: list[str] = []
        self.rows: list[list[tuple[str, str]]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if t == "table" and attr_map.get("id", "").lower() == "despimp":
            self.in_table = True
            return
        if not self.in_table:
            return
        if t == "tr":
            if self.in_row and self.current_row:
                self.rows.append(self.current_row)
            self.in_row = True
            self.current_row = []
        elif t in ("td", "th") and self.in_row:
            self.in_cell = True
            self.current_tag = t
            self.current_text = []

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if not self.in_table:
            return
        if t in ("td", "th") and self.in_cell:
            self.current_row.append((self.current_tag, clean_text("".join(self.current_text))))
            self.in_cell = False
        elif t == "tr" and self.in_row:
            if self.current_row:
                self.rows.append(self.current_row)
            self.in_row = False
        elif t == "table":
            if self.in_row and self.current_row:
                self.rows.append(self.current_row)
            self.in_table = False
            self.in_row = False

    def handle_data(self, data: str) -> None:
        if self.in_cell:
            self.current_text.append(data)


def parse_acatlan_html(
    html_text: str,
    *,
    career_code: str | None = None,
    career_name: str | None = None,
) -> list[OfferingInput]:
    """Parse `table#despimp` HTML from FES Acatlán into standardized OfferingInput records."""
    parser = _DespimpParser()
    parser.feed(html_text.replace("\x00", ""))

    offerings: list[OfferingInput] = []
    current_group: str | None = None
    current_semester: int | None = None

    for row in parser.rows:
        if len(row) >= 3 and all(tag == "th" for tag, _ in row):
            for _, text in row:
                mg = re.search(r"GRUPO:\s*(\S+)", text, re.I)
                if mg:
                    current_group = mg.group(1).strip()
                ms = re.search(r"SEMESTRE:\s*(\d+)", text, re.I)
                if ms:
                    sem_v = int(ms.group(1))
                    current_semester = sem_v if 1 <= sem_v <= 14 else None
            continue

        if current_group and len(row) >= 6 and row[0][0] == "td":
            subject_code = row[1][1]
            subject_name = row[2][1]
            raw_horario = row[3][1]
            professor = row[4][1]
            raw_classrooms = row[5][1]

            if not subject_code or not subject_name:
                continue

            instructors = (
                (InstructorInput(raw_name=professor, role="professor", name_format="LAST_FIRST"),)
                if professor
                else ()
            )

            # Multi-block strings joined by ' y '; classrooms separated by ','
            sched_parts = [p.strip() for p in re.split(r"\s+y\s+", raw_horario) if p.strip()]
            room_parts = [c.strip() for c in raw_classrooms.split(",") if c.strip()]

            blocks: list[ScheduleBlockInput] = []
            for idx, part in enumerate(sched_parts):
                room = room_parts[idx] if idx < len(room_parts) else (room_parts[0] if room_parts else None)
                m = re.match(r"^([A-Z,]+)\s+(\d{1,2}:\d{2}\s+a\s+\d{1,2}:\d{2})$", part, re.I)
                if m:
                    days = parse_days(m.group(1))
                    start_t, end_t = parse_time_range(m.group(2))
                    for d in days:
                        blocks.append(
                            ScheduleBlockInput(
                                day_of_week=d,
                                start_time=start_t,
                                end_time=end_t,
                                classroom=room,
                                block_type="class",
                                raw_schedule=part,
                            )
                        )
                elif part:
                    blocks.append(
                        ScheduleBlockInput(
                            day_of_week=None,
                            start_time=None,
                            end_time=None,
                            classroom=room,
                            block_type="async",
                            raw_schedule=part,
                        )
                    )

            offerings.append(
                OfferingInput(
                    subject_code=subject_code,
                    subject_name=subject_name,
                    group_code=current_group,
                    instructors=instructors,
                    schedule_blocks=tuple(blocks),
                    availability=None,
                    semester_number=current_semester,
                    career_code=career_code,
                    career_name=career_name,
                )
            )

    return offerings


class FESAcatlanScraper(BaseSchoolScraper):
    """Production scraper for FES Acatlán (UNAM)."""

    source_slug = "fes_acatlan"
    rate_limit_rps = 1.5
    verify_tls = False  # Incomplete cert chain on escolares.acatlan.unam.mx
    use_cookies = True

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._entry_html: str = ""

    def discover_term(self) -> tuple[str, str | None]:
        _, self._entry_html = self.http.get_text(ENTRY_URL, strip_nul=True)
        m = re.search(r"20\d{2}\s*-\s*[12]", self._entry_html)
        if m:
            raw = m.group(0)
            return canonicalize_term(raw), raw
        return "2027-1", "2027-1"

    def iter_units(self, term_code: str, raw_term: str | None) -> Iterable[tuple[str, Any]]:
        seen: set[str] = set()
        for raw_val, label_html in OPTION_RE.findall(self._entry_html):
            val = html_lib.unescape(raw_val).strip()
            if not val or "," not in val:
                continue
            career_code, career_name_part = val.split(",", 1)
            career_code = career_code.strip()
            # Skip UI divider option: <option value="9999,0"><--Sistema de Universidad Abierta-->
            if (
                not career_code
                or career_code == "9999"
                or career_name_part.strip() == "0"
                or career_code in seen
            ):
                continue
            seen.add(career_code)
            yield career_code, {
                "form_value": val,
                "career_name": clean_text(label_html) or clean_text(career_name_part),
            }

    def scrape_unit(
        self, unit_key: str, unit_ctx: Any, term_code: str, raw_term: str | None
    ) -> list[OfferingInput]:
        # Refresh ASP session cookie & select career
        self.http.get_text(ENTRY_URL, strip_nul=True)
        self.http.post_form_text(
            STEP1_URL,
            {
                "Carreras": unit_ctx["form_value"],
                "control1": "UNO",
                "control2": "tres",
            },
        )
        _, result_html = self.http.get_text(RESULT_URL, strip_nul=True)
        return parse_acatlan_html(
            result_html,
            career_code=unit_key,
            career_name=unit_ctx["career_name"],
        )


if __name__ == "__main__":
    raise SystemExit(FESAcatlanScraper.run_cli())
