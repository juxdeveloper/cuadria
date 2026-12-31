"""Unit tests for chronos_scrapers.normalize."""

from datetime import date, time

from chronos_scrapers.normalize import (
    canonicalize_term,
    compute_review_hash,
    extract_licenciatura_profession,
    extract_title_and_name,
    is_unassigned_professor,
    normalize_key,
    parse_days,
    parse_time_range,
    split_mexican_name,
)


def test_extract_title_and_name():
    assert extract_title_and_name("DR. ERICK JAVIER LOPEZ SANCHEZ") == (
        "DR.",
        "ERICK JAVIER LOPEZ SANCHEZ",
    )
    assert extract_title_and_name("M.I. HUGO GERMAN SERRANO MIRANDA") == (
        "M.I.",
        "HUGO GERMAN SERRANO MIRANDA",
    )
    assert extract_title_and_name("AYDTE. LIC. PEREZ GOMEZ JUAN") == (
        "AYDTE. LIC.",
        "PEREZ GOMEZ JUAN",
    )
    assert extract_title_and_name("MI. NICOLAS RODRIGUEZ CARREON") == (
        "MI.",
        "NICOLAS RODRIGUEZ CARREON",
    )
    assert extract_title_and_name("MC. GEORGINA NIETO CASTAÑEDA") == (
        "MC.",
        "GEORGINA NIETO CASTAÑEDA",
    )
    # Must NOT strip 'MA' when used as a given name (no trailing period)
    assert extract_title_and_name("MA NIEVES HERRERA MUNDO") == (
        None,
        "MA NIEVES HERRERA MUNDO",
    )
    assert extract_title_and_name("-LOPEZ REYNOSO JORGE MANUEL") == (
        None,
        "LOPEZ REYNOSO JORGE MANUEL",
    )


def test_unassigned_professor_detection():
    assert is_unassigned_professor("POR ASIGNAR")
    assert is_unassigned_professor("* * PENDIENTE * *")
    assert is_unassigned_professor("PROFESOR PENDIENTE")
    assert not is_unassigned_professor("CARLOS ALBERTO ROSAS GUTIERREZ")


def test_parse_days_and_time_ranges():
    assert parse_days("Lun, Vie") == [1, 5]
    assert parse_days("LUNES Y JUEVES") == [1, 4]
    assert parse_days("Lunes Miercoles Sabado") == [1, 3, 6]
    assert parse_days("A DISTANCIA") == []

    assert parse_time_range("07:00 a 09:00") == (time(7, 0), time(9, 0))
    assert parse_time_range("10-12") == (time(10, 0), time(12, 0))
    assert parse_time_range("08:30<br />10:00") == (time(8, 30), time(10, 0))
    assert parse_time_range("14:00:00 - 16:00:00") == (time(14, 0), time(16, 0))
    assert parse_time_range("12:00 - 10:00") == (None, None)


def test_split_mexican_name_both_formats_and_particles():
    assert split_mexican_name("CARLOS ALBERTO ROSAS GUTIERREZ", "FIRST_LAST") == (
        "CARLOS ALBERTO",
        "ROSAS",
        "GUTIERREZ",
    )
    assert split_mexican_name("NAVARRETE BELTRAN DANIEL", "LAST_FIRST") == (
        "DANIEL",
        "NAVARRETE",
        "BELTRAN",
    )
    assert split_mexican_name("MARIA DE LA CRUZ LOPEZ", "FIRST_LAST") == (
        "MARIA",
        "DE LA CRUZ",
        "LOPEZ",
    )


def test_extract_licenciatura_profession():
    assert extract_licenciatura_profession("LICENCIATURA EN DERECHO") == (
        True,
        "LICENCIATURA",
        "DERECHO",
    )
    assert extract_licenciatura_profession(
        "LICENCIATURA COMO INGENIERO MECÁNICO ELECTRICISTA"
    ) == (
        True,
        "LICENCIATURA",
        "INGENIERO MECÁNICO ELECTRICISTA",
    )
    assert extract_licenciatura_profession("LICENCIATURA DE BIÓLOGO") == (
        True,
        "LICENCIATURA",
        "BIÓLOGO",
    )
    assert extract_licenciatura_profession("MAESTRÍA EN DERECHO") == (
        False,
        "MAESTRIA",
        "MAESTRÍA EN DERECHO",
    )
    assert extract_licenciatura_profession("DOCTORADO EN CIENCIAS") == (
        False,
        "DOCTORADO",
        "DOCTORADO EN CIENCIAS",
    )


def test_canonicalize_term_and_review_hash():
    assert canonicalize_term("20271") == "2027-1"
    assert canonicalize_term("Semestre 2027-2") == "2027-2"
    assert canonicalize_term("") == "unknown"

    h1 = compute_review_hash(date(2026, 5, 1), "Álgebra", 9.0, 8.0, "Excelente clase")
    h2 = compute_review_hash(date(2026, 5, 1), "ALGEBRA", 9.0, 8.0, "excelente  clase")
    assert h1 == h2 and len(h1) == 64
    assert normalize_key("Peñaloza") == "PENALOZA"
