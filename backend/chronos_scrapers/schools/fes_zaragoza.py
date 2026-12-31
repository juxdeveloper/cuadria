#!/usr/bin/env python3
"""Unified scraper for FES Zaragoza (UNAM — SAEF).

Endpoints (from scrap/schools/fes_zaragoza/spec.yaml):
  1. GET /ef/?mod=xgrupo&opt=ro                                     -> list areas (in_area)
  2. GET /ef/index.php?mod=xgrupo&opt=ro&in_area={area}             -> list groups (in_grupo)
  3. GET /ef/?mod=shorario&opt=ro&in_area={area}&in_grupo={grupo}   -> inline FullCalendar events JSON
"""

from __future__ import annotations

from datetime import datetime
import json
import re
from typing import Any, Iterable

from chronos_scrapers.base import BaseSchoolScraper
from chronos_scrapers.models import InstructorInput, OfferingInput, ScheduleBlockInput
from chronos_scrapers.normalize import clean_text, parse_time_range

ENTRY_URL = "https://ocelote.zaragoza.unam.mx/ef/?mod=xgrupo&opt=ro"
AREA_URL_TMPL = "https://ocelote.zaragoza.unam.mx/ef/index.php?mod=xgrupo&opt=ro&in_area={area}"
SCHEDULE_URL_TMPL = (
    "https://ocelote.zaragoza.unam.mx/ef/?mod=shorario&opt=ro&in_area={area}&in_grupo={grupo}"
)

AREA_ITEM_RE = re.compile(r'<div class="item" data-value="([^"]+)">([^<]+)</div>')
GROUP_MENU_RE = re.compile(r'name="in_grupo".*?<div class="menu">(.*?)</div>\s*</div>', re.S)
DATA_VALUE_RE = re.compile(r'data-value="([^"]+)"')
TITLE_SUBJ_RE = re.compile(r"^--\s*(\d+)\s*,\s*([^,\n\r]+)")
SECTION_RE = re.compile(r"secc\.?\s*([A-Za-z0-9_-]+)", re.I)
GUILLEMET_RE = re.compile(r"«([^»]+)»")


def extract_events_json(sched_html: str) -> list[dict[str, Any]]:
    """Extract the `events: [...]` array from inline SAEF FullCalendar JS."""
    m = re.search(r"events:\s*", sched_html)
    if not m:
        return []
    events, _ = json.JSONDecoder().raw_decode(sched_html, m.end())
    return events if isinstance(events, list) else []


def parse_zaragoza_events(
    events: list[dict[str, Any]],
    *,
    default_group: str,
    career_code: str | None = None,
    career_name: str | None = None,
) -> list[OfferingInput]:
    """Parse SAEF FullCalendar event dicts into standardized OfferingInput records."""
    grouped: dict[tuple[str, str, str], dict[str, Any]] = {}

    for ev in events:
        title = str(ev.get("title") or "")
        dm = ev.get("dataModel") or {}
        group_code = clean_text(str(dm.get("grp_clave") or default_group))

        m_subj = TITLE_SUBJ_RE.match(title)
        subject_code = m_subj.group(1).strip() if m_subj else ""
        subject_name = clean_text(m_subj.group(2)) if m_subj else clean_text(title)
        if not subject_code or not group_code:
            continue

        sec_match = SECTION_RE.search(title)
        section_code = sec_match.group(1).strip() if sec_match else ""

        guillemets = GUILLEMET_RE.findall(title)
        activity_type = clean_text(guillemets[0]).lower() if guillemets else ""
        classrooms = [clean_text(c) for c in guillemets[1:] if clean_text(c)]
        classroom = " / ".join(classrooms) if classrooms else None
        is_lab = "lab" in activity_type or "taller" in activity_type

        start_str = str(ev.get("start") or "")
        end_str = str(ev.get("end") or "")
        day_num: int | None = None
        start_t = end_t = None
        if len(start_str) >= 16 and len(end_str) >= 16:
            try:
                dt = datetime.strptime(start_str[:10], "%Y-%m-%d")
                day_num = dt.weekday() + 1  # ISO 1=Mon..7=Sun
            except ValueError:
                day_num = None
            start_t, end_t = parse_time_range(f"{start_str[11:16]} - {end_str[11:16]}")

        key = (subject_code, group_code, section_code)
        if key not in grouped:
            grouped[key] = {
                "subject_code": subject_code,
                "subject_name": subject_name,
                "group_code": group_code,
                "section_code": section_code,
                "offering_type": "L" if is_lab else "T",
                "instructors": [],
                "seen_profs": set(),
                "blocks": [],
            }
        rec = grouped[key]

        for raw_p in dm.get("prfs") or []:
            p_clean = clean_text(str(raw_p)).lstrip("-").strip()
            if p_clean and p_clean not in rec["seen_profs"]:
                rec["seen_profs"].add(p_clean)
                rec["instructors"].append(
                    InstructorInput(raw_name=p_clean, role="professor", name_format="LAST_FIRST")
                )

        rec["blocks"].append(
            ScheduleBlockInput(
                day_of_week=day_num,
                start_time=start_t,
                end_time=end_t,
                classroom=classroom,
                block_type="lab" if is_lab else "class",
                raw_schedule=f"{start_str}..{end_str}".strip(),
            )
        )

    return [
        OfferingInput(
            subject_code=r["subject_code"],
            subject_name=r["subject_name"],
            group_code=r["group_code"],
            section_code=r["section_code"],
            offering_type=r["offering_type"],
            instructors=tuple(r["instructors"]),
            schedule_blocks=tuple(r["blocks"]),
            availability=None,
            career_code=career_code,
            career_name=career_name,
        )
        for r in grouped.values()
    ]


class FESZaragozaScraper(BaseSchoolScraper):
    """Production scraper for FES Zaragoza (UNAM)."""

    source_slug = "fes_zaragoza"
    rate_limit_rps = 2.0

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._entry_html: str = ""

    def discover_term(self) -> tuple[str, str | None]:
        _, self._entry_html = self.http.get_text(ENTRY_URL)
        # SAEF does not render an explicit term label in HTML
        return "unknown", None

    def iter_units(self, term_code: str, raw_term: str | None) -> Iterable[tuple[str, Any]]:
        areas = AREA_ITEM_RE.findall(self._entry_html)
        for area_code, area_name_raw in areas:
            area_name = clean_text(area_name_raw)
            _, area_html = self.http.get_text(AREA_URL_TMPL.format(area=area_code))
            m_menu = GROUP_MENU_RE.search(area_html)
            groups = DATA_VALUE_RE.findall(m_menu.group(1)) if m_menu else []
            for grp in groups:
                yield f"{area_code}:{grp}", {
                    "career_code": area_code,
                    "career_name": area_name,
                    "group_code": grp,
                }

    def scrape_unit(
        self, unit_key: str, unit_ctx: Any, term_code: str, raw_term: str | None
    ) -> list[OfferingInput]:
        _, sched_html = self.http.get_text(
            SCHEDULE_URL_TMPL.format(
                area=unit_ctx["career_code"],
                grupo=unit_ctx["group_code"],
            )
        )
        events = extract_events_json(sched_html)
        return parse_zaragoza_events(
            events,
            default_group=unit_ctx["group_code"],
            career_code=unit_ctx["career_code"],
            career_name=unit_ctx["career_name"],
        )


if __name__ == "__main__":
    raise SystemExit(FESZaragozaScraper.run_cli())
