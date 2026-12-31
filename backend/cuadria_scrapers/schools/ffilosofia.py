#!/usr/bin/env python3
"""Unified scraper for Facultad de Filosofía y Letras (UNAM — CU).

Endpoints (from scrap/schools/ffilosofia/spec.yaml):
  1. GET https://servicios-galileo.filos.unam.mx/horarios/ordinarios             -> list plans
  2. GET https://servicios-galileo.filos.unam.mx/horarios/ordinarios/{plan_code} -> full plan schedules
"""

from __future__ import annotations

from html.parser import HTMLParser
import re
from typing import Any, Iterable

from cuadria_scrapers.base import BaseSchoolScraper
from cuadria_scrapers.models import InstructorInput, OfferingInput, ScheduleBlockInput
from cuadria_scrapers.normalize import canonicalize_term, clean_text, parse_time_range

BASE_URL = "https://servicios-galileo.filos.unam.mx"
ENTRY_URL = f"{BASE_URL}/horarios/ordinarios"
DAY_COLUMNS = [1, 2, 3, 4, 5, 6]  # LUN, MAR, MIE, JUE, VIE, SAB

BLOCK_RE = re.compile(
    r"<thead><tr>\s*<td colspan=['\"]9['\"]>\s*<b>(.*?)</b>\s*</td>\s*</tr></thead>\s*<tbody>(.*?)</tbody>",
    re.S | re.I,
)
ROW_RE = re.compile(r"<tr[^>]*>(.*?)</tr>", re.S | re.I)
TD_RE = re.compile(r"<td[^>]*>(.*?)</td>", re.S | re.I)
HREF_RE = re.compile(r"""href=['"]([^'"]+)['"]""", re.I)
EMAIL_RE = re.compile(r"[\w.+-]+@[\w.-]+\.\w+")


class _CellParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.parts: list[str] = []
        self.in_span = False
        self.span_parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "br":
            self.parts.append("\n")
        elif tag == "span":
            self.in_span = True

    def handle_endtag(self, tag: str) -> None:
        if tag == "span":
            self.in_span = False

    def handle_data(self, data: str) -> None:
        if self.in_span:
            self.span_parts.append(data)
        else:
            self.parts.append(data)


def _parse_person_cell(cell_html: str) -> tuple[str, str | None, str | None]:
    """Return (person_name, email, syllabus_url)."""
    parser = _CellParser()
    parser.feed(cell_html)
    lines = [clean_text(ln) for ln in "".join(parser.parts).splitlines() if clean_text(ln)]
    name = lines[0] if lines else ""
    email_match = EMAIL_RE.search(" ".join(lines[1:])) if len(lines) > 1 else None
    email = email_match.group(0).lower() if email_match else None

    href_match = HREF_RE.search(cell_html)
    syllabus_url = href_match.group(1) if href_match and ".pdf" in href_match.group(1).lower() else None
    return name, email, syllabus_url


def _parse_day_cell(cell_html: str) -> tuple[str, str | None]:
    parser = _CellParser()
    parser.feed(cell_html)
    hours_raw = clean_text("".join(parser.parts))
    classroom = clean_text("".join(parser.span_parts)) or None
    return hours_raw, classroom


def parse_plan_html(
    html_text: str, plan_code: str, plan_name: str | None = None
) -> list[OfferingInput]:
    """Parse one FFilosofia plan schedule page into OfferingInput records."""
    grouped: dict[tuple[str, str], dict[str, Any]] = {}

    for subj_raw, tbody_html in BLOCK_RE.findall(html_text):
        subj_clean = clean_text(subj_raw)
        if " - " in subj_clean:
            subject_code, subject_name = [p.strip() for p in subj_clean.split(" - ", 1)]
        else:
            subject_code, subject_name = subj_clean, subj_clean

        for row_html in ROW_RE.findall(tbody_html):
            tds = TD_RE.findall(row_html)
            if len(tds) < 3:
                continue
            group_code = clean_text(tds[1])
            if not group_code:
                continue

            person_name, email, syllabus_url = _parse_person_cell(tds[2])
            key = (subject_code, group_code)
            if key not in grouped:
                grouped[key] = {
                    "subject_code": subject_code,
                    "subject_name": subject_name,
                    "group_code": group_code,
                    "instructors": [],
                    "blocks": [],
                    "syllabus_url": syllabus_url,
                }
            rec = grouped[key]
            if syllabus_url and not rec["syllabus_url"]:
                rec["syllabus_url"] = syllabus_url

            if person_name:
                is_helper = person_name.upper().startswith("AYDTE")
                rec["instructors"].append(
                    InstructorInput(
                        raw_name=person_name,
                        role="helper" if is_helper else "professor",
                        raw_role_label="AYDTE." if is_helper else "Profesor",
                        name_format="LAST_FIRST",
                        email=email,
                    )
                )

            if len(tds) >= 9:
                for day_num, day_cell in zip(DAY_COLUMNS, tds[3:9]):
                    hours_raw, classroom = _parse_day_cell(day_cell)
                    if not hours_raw and not classroom:
                        continue
                    start_t, end_t = parse_time_range(hours_raw)
                    rec["blocks"].append(
                        ScheduleBlockInput(
                            day_of_week=day_num,
                            start_time=start_t,
                            end_time=end_t,
                            classroom=classroom,
                            block_type="class",
                            raw_schedule=hours_raw or None,
                        )
                    )

    return [
        OfferingInput(
            subject_code=r["subject_code"],
            subject_name=r["subject_name"],
            group_code=r["group_code"],
            instructors=tuple(r["instructors"]),
            schedule_blocks=tuple(r["blocks"]),
            availability=None,
            syllabus_url=r["syllabus_url"],
            plan_code=plan_code,
            plan_name=plan_name,
        )
        for r in grouped.values()
    ]


class FFilosofiaScraper(BaseSchoolScraper):
    """Production scraper for Facultad de Filosofía y Letras (UNAM)."""

    source_slug = "ffilosofia"
    rate_limit_rps = 2.0
    http_timeout = 60.0
    verify_tls = False  # Incomplete cert chain on servicios-galileo.filos.unam.mx

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._entry_html: str = ""

    def discover_term(self) -> tuple[str, str | None]:
        _, self._entry_html = self.http.get_text(ENTRY_URL, timeout=45.0)
        m = re.search(r"20\d{2}\s*-\s*[12]", self._entry_html)
        if m:
            raw = m.group(0)
            return canonicalize_term(raw), raw
        return "2027-1", "2027-1"

    def iter_units(self, term_code: str, raw_term: str | None) -> Iterable[tuple[str, Any]]:
        matches = re.findall(
            r'href="(/horarios/ordinarios/(\d+))"[^>]*>(.*?)</a>',
            self._entry_html,
            re.S | re.I,
        )
        seen: set[str] = set()
        for path, plan_code, label_html in matches:
            if plan_code in seen:
                continue
            seen.add(plan_code)
            yield plan_code, {"path": path, "plan_name": clean_text(label_html)}

    def scrape_unit(
        self, unit_key: str, unit_ctx: Any, term_code: str, raw_term: str | None
    ) -> list[OfferingInput]:
        _, plan_html = self.http.get_text(f"{BASE_URL}{unit_ctx['path']}", timeout=60.0)
        return parse_plan_html(plan_html, plan_code=unit_key, plan_name=unit_ctx.get("plan_name"))


if __name__ == "__main__":
    raise SystemExit(FFilosofiaScraper.run_cli())
