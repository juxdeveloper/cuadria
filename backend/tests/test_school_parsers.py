"""Parser tests verifying all 8 UNAM school scrapers against real sample_response.raw files."""

import json
from pathlib import Path

from cuadria_scrapers.schools.fciencias import extract_drupal_settings, parse_subject_groups
from cuadria_scrapers.schools.fes_acatlan import parse_acatlan_html
from cuadria_scrapers.schools.fes_aragon import parse_aragon_rows
from cuadria_scrapers.schools.fes_zaragoza import extract_events_json, parse_zaragoza_events
from cuadria_scrapers.schools.ffilosofia import parse_plan_html
from cuadria_scrapers.schools.fingenieria import parse_subject_html
from cuadria_scrapers.schools.fpoliticas import parse_area_html
from cuadria_scrapers.schools.fsocial import parse_fsocial_html

SAMPLES_ROOT = Path(__file__).resolve().parent.parent / "scrap" / "schools"


def _read_sample(school: str, encoding: str = "utf-8") -> str:
    raw = (SAMPLES_ROOT / school / "sample_response.raw").read_bytes()
    return raw.replace(b"\x00", b"").decode(encoding, errors="replace")


def test_fingenieria_sample():
    offerings = parse_subject_html(_read_sample("fingenieria"), "1433", "HIDRÁULICA BÁSICA")
    assert len(offerings) >= 5
    first = offerings[0]
    assert first.subject_code == "1433"
    assert first.group_code == "1"
    assert first.modality == "presencial"
    assert len(first.schedule_blocks) == 2
    assert first.availability is not None and first.availability.is_live is True


def test_fciencias_sample():
    settings = extract_drupal_settings(_read_sample("fciencias"))
    offerings = parse_subject_groups(settings, "1125", plan_code="1556")
    assert len(offerings) >= 3
    assert any(i.role in ("helper", "lab_helper") for o in offerings for i in o.instructors)
    assert all(o.availability is not None for o in offerings)


def test_ffilosofia_sample():
    offerings = parse_plan_html(_read_sample("ffilosofia"), plan_code="2116")
    assert len(offerings) >= 5
    assert any(o.syllabus_url for o in offerings)
    assert any(i.email for o in offerings for i in o.instructors)


def test_fpoliticas_sample():
    offerings = parse_area_html(_read_sample("fpoliticas", encoding="iso-8859-1"), "AP", "Admin")
    assert len(offerings) >= 5
    assert all(o.availability is not None and o.availability.is_live for o in offerings)


def test_fsocial_sample():
    offerings = parse_fsocial_html(_read_sample("fsocial"))
    assert len(offerings) >= 5
    first = offerings[0]
    assert first.modality == "escolarizado"
    assert first.semester_number == 1
    assert first.shift == "matutino"
    assert len(first.schedule_blocks) >= 2


def test_fes_acatlan_sample():
    offerings = parse_acatlan_html(_read_sample("fes_acatlan"), career_code="24022", career_name="MAC")
    assert len(offerings) >= 3
    assert all(o.group_code for o in offerings)
    assert all(len(o.schedule_blocks) >= 1 for o in offerings)


def test_fes_aragon_sample():
    rows = json.loads(_read_sample("fes_aragon"))
    offerings = parse_aragon_rows(rows, career_code="12", career_name="ICO")
    assert len(offerings) == 5
    # Verify HTML entity unescaping (PE&Ntilde;ALOZA -> PEÑALOZA)
    assert any("PEÑALOZA" in i.raw_name for o in offerings for i in o.instructors)
    assert all(o.availability is not None and o.availability.is_live is False for o in offerings)


def test_fes_zaragoza_sample():
    events = extract_events_json(_read_sample("fes_zaragoza"))
    offerings = parse_zaragoza_events(events, default_group="3104", career_code="118")
    assert len(offerings) >= 5
    assert all(not i.raw_name.startswith("-") for o in offerings for i in o.instructors)
