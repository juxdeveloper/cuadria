#!/usr/bin/env python3
"""Unified scraper for Escuela Nacional de Trabajo Social (UNAM — CU).

Endpoint (from scrap/schools/fsocial/spec.yaml):
  1. GET https://siits.facts.unam.mx/avisos/ambosgrupos.php?tipo=O
     302-redirects to ../alumnado/grupos.php?tipo=O&todos=1 containing all
     Escolarizado, Abierta, and A distancia tables in one SSR HTML response.
"""

from __future__ import annotations

from html.parser import HTMLParser
import re
from typing import Any, Iterable

from cuadria_scrapers.base import BaseSchoolScraper
from cuadria_scrapers.models import InstructorInput, OfferingInput, ScheduleBlockInput
from cuadria_scrapers.normalize import canonicalize_term, clean_text, parse_days, parse_time_range

ENTRY_URL = "https://siits.facts.unam.mx/avisos/ambosgrupos.php?tipo=O"
EMAIL_RE = re.compile(r"[\w.+-]+@[\w.-]+\.\w+")
TIME_PAIR_RE = re.compile(r"\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}")

MODALITY_PREFIX_MAP = {
    "ESC": "escolarizado",
    "ABI": "abierta",
    "DIS": "a_distancia",
    "ECO": "a_distancia",
}


class _FSocialTableParser(HTMLParser):
    """Parse all `<table id='tbl-...' class='... ag-table ...'>` tables."""

    def __init__(self) -> None:
        super().__init__()
        self.rows: list[dict[str, Any]] = []
        self._in_table = False
        self._in_tbody = False
        self._in_tr = False
        self._in_td = False
        self._in_asig = False
        self._in_nom = False
        self._table_id = ""
        self._current_tds: list[str] = []
        self._current_td_parts: list[str] = []
        self._subject_code = ""
        self._subject_name = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_dict = dict(attrs)
        if tag == "table" and "ag-table" in (attr_dict.get("class") or ""):
            self._in_table = True
            self._table_id = attr_dict.get("id") or ""
        elif self._in_table and tag == "tbody":
            self._in_tbody = True
        elif self._in_tbody and tag == "tr":
            self._in_tr = True
            self._current_tds = []
            self._subject_code = ""
            self._subject_name = ""
        elif self._in_tr and tag == "td":
            self._in_td = True
            self._current_td_parts = []
        elif self._in_td and tag == "span":
            cls = attr_dict.get("class") or ""
            if "ag-asig" in cls:
                self._in_asig = True
            elif "ag-nom" in cls:
                self._in_nom = True

    def handle_endtag(self, tag: str) -> None:
        if tag == "table" and self._in_table:
            self._in_table = False
            self._in_tbody = False
        elif tag == "tbody" and self._in_tbody:
            self._in_tbody = False
        elif tag == "tr" and self._in_tr:
            self._in_tr = False
            if len(self._current_tds) >= 7:
                self.rows.append(
                    {
                        "table_id": self._table_id,
                        "group_raw": self._current_tds[0],
                        "subject_code": self._subject_code,
                        "subject_name": self._subject_name,
                        "plan_code": self._current_tds[2],
                        "prof_raw": self._current_tds[3],
                        "days_raw": self._current_tds[4],
                        "hours_raw": self._current_tds[5],
                        "classroom_raw": self._current_tds[6],
                    }
                )
        elif tag == "td" and self._in_td:
            self._in_td = False
            self._current_tds.append(clean_text("".join(self._current_td_parts)))
        elif tag == "span":
            self._in_asig = False
            self._in_nom = False

    def handle_data(self, data: str) -> None:
        if not self._in_td:
            return
        self._current_td_parts.append(data)
        if self._in_asig:
            self._subject_code = (self._subject_code + data).strip()
        elif self._in_nom:
            self._subject_name = clean_text(self._subject_name + " " + data)


def parse_fsocial_html(html_text: str) -> list[OfferingInput]:
    """Parse all SIITS ag-table rows into standardized OfferingInput records."""
    parser = _FSocialTableParser()
    parser.feed(html_text)
    offerings: list[OfferingInput] = []

    for row in parser.rows:
        # Table id format: e.g. tbl-ESC-1 -> modality='escolarizado', semester=1
        modality: str | None = None
        semester_num: int | None = None
        m_tid = re.match(r"tbl-([A-Za-z]+)-(\d+)", row["table_id"])
        if m_tid:
            modality = MODALITY_PREFIX_MAP.get(m_tid.group(1).upper(), m_tid.group(1).lower())
            sem_val = int(m_tid.group(2))
            if 1 <= sem_val <= 14:
                semester_num = sem_val

        # Group cell e.g. '1115 - MATUTINO' or '9911 - CIUDAD DE MEXICO'
        group_raw = row["group_raw"]
        shift: str | None = None
        if " - " in group_raw:
            group_code, suffix = [p.strip() for p in group_raw.split(" - ", 1)]
            suf_upper = suffix.upper()
            if "MATUTINO" in suf_upper:
                shift = "matutino"
            elif "VESPERTINO" in suf_upper:
                shift = "vespertino"
            elif "MIXTO" in suf_upper:
                shift = "mixto"
        else:
            group_code = group_raw

        prof_raw = row["prof_raw"]
        email_m = EMAIL_RE.search(prof_raw)
        email = email_m.group(0).lower() if email_m else None
        prof_clean = EMAIL_RE.sub("", prof_raw).strip()

        instructors = (
            (InstructorInput(raw_name=prof_clean, role="professor", name_format="FIRST_LAST", email=email),)
            if prof_clean
            else ()
        )

        days = parse_days(row["days_raw"])
        time_ranges = TIME_PAIR_RE.findall(row["hours_raw"])
        classroom = row["classroom_raw"] or None

        blocks: list[ScheduleBlockInput] = []
        if days and time_ranges:
            for idx, day_num in enumerate(days):
                h_str = time_ranges[idx] if idx < len(time_ranges) else time_ranges[-1]
                start_t, end_t = parse_time_range(h_str)
                blocks.append(
                    ScheduleBlockInput(
                        day_of_week=day_num,
                        start_time=start_t,
                        end_time=end_t,
                        classroom=classroom,
                        block_type="class",
                        raw_schedule=f"{row['days_raw']} {row['hours_raw']}".strip(),
                    )
                )
        elif days:
            start_t, end_t = parse_time_range(row["hours_raw"])
            for day_num in days:
                blocks.append(
                    ScheduleBlockInput(
                        day_of_week=day_num,
                        start_time=start_t,
                        end_time=end_t,
                        classroom=classroom,
                        block_type="class",
                        raw_schedule=f"{row['days_raw']} {row['hours_raw']}".strip(),
                    )
                )
        elif modality == "a_distancia" or classroom:
            blocks.append(
                ScheduleBlockInput(
                    day_of_week=None,
                    start_time=None,
                    end_time=None,
                    classroom=classroom,
                    block_type="async",
                    raw_schedule=f"{row['days_raw']} {row['hours_raw']}".strip() or None,
                )
            )

        offerings.append(
            OfferingInput(
                subject_code=row["subject_code"],
                subject_name=row["subject_name"],
                group_code=group_code,
                instructors=instructors,
                schedule_blocks=tuple(blocks),
                availability=None,
                modality=modality,
                shift=shift,
                semester_number=semester_num,
                plan_code=row["plan_code"] or None,
            )
        )

    return offerings


class FSocialScraper(BaseSchoolScraper):
    """Production scraper for Escuela Nacional de Trabajo Social (UNAM)."""

    source_slug = "fsocial"
    rate_limit_rps = 2.0

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._page_html: str = ""

    def discover_term(self) -> tuple[str, str | None]:
        _, self._page_html = self.http.get_text(ENTRY_URL)
        m = re.search(r"20\d{2}\s*-\s*[12]", self._page_html)
        if m:
            raw = m.group(0)
            return canonicalize_term(raw), raw
        return "2027-1", "2027-1"

    def iter_units(self, term_code: str, raw_term: str | None) -> Iterable[tuple[str, Any]]:
        yield "all_ordinary_groups", None

    def scrape_unit(
        self, unit_key: str, unit_ctx: Any, term_code: str, raw_term: str | None
    ) -> list[OfferingInput]:
        if not self._page_html:
            _, self._page_html = self.http.get_text(ENTRY_URL)
        return parse_fsocial_html(self._page_html)


if __name__ == "__main__":
    raise SystemExit(FSocialScraper.run_cli())
