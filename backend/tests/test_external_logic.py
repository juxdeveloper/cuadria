"""Unit tests for MisProfesores parsers and SEP Cédula disambiguation."""

from cuadria_scrapers.external.cedula import parse_sep_record, select_best_bachelor_cedula
from cuadria_scrapers.external.misprofesores import (
    parse_professors_dataset,
    parse_universities_page,
)


def test_sep_disambiguation_prefers_unam_and_earliest_licenciatura():
    raw_records = [
        # Postgraduate — must be ignored
        {
            "cedula": "12975800",
            "anioRegistro": "2022",
            "nombre": "ARACELI",
            "primerApellido": "SANTOS",
            "segundoApellido": "BARCELATA",
            "profesion": "MAESTRÍA EN DERECHO",
            "institucion": "UNIVERSIDAD NACIONAL AUTÓNOMA DE MÉXICO",
            "curp": "SABA771025MDFNRR08",
        },
        # Non-UNAM older person (different CURP -> triggers ambiguity flag)
        {
            "cedula": "2000001",
            "anioRegistro": "1998",
            "nombre": "ARACELI",
            "primerApellido": "SANTOS",
            "segundoApellido": "BARCELATA",
            "profesion": "LICENCIATURA EN CONTADURIA",
            "institucion": "UNIVERSIDAD DE GUADALAJARA",
            "curp": "SABA700101MJCNRR01",
        },
        # UNAM bachelor's (preferred over non-UNAM)
        {
            "cedula": "3831160",
            "anioRegistro": "2003",
            "nombre": "ARACELI",
            "primerApellido": "SANTOS",
            "segundoApellido": "BARCELATA",
            "profesion": "LICENCIATURA EN DERECHO",
            "institucion": "UNIVERSIDAD NACIONAL AUTÓNOMA DE MÉXICO",
            "curp": "SABA771025MDFNRR08",
        },
    ]
    parsed = [parse_sep_record(r) for r in raw_records]
    best, is_ambiguous, score, method = select_best_bachelor_cedula(
        parsed, "ARACELI SANTOS BARCELATA"
    )
    assert best is not None
    assert best.cedula_number == "3831160"
    assert best.profession == "DERECHO"
    assert best.year_issued == 2003
    assert is_ambiguous is True
    assert score >= 0.80
    assert method == "sep_exact_unam_disambiguated"


def test_sep_selects_earliest_licenciatura_como_engineering():
    raw_records = [
        {
            "cedula": "12940068",
            "anioRegistro": "2022",
            "nombre": "ADRIAN",
            "primerApellido": "ESPINOSA",
            "segundoApellido": "BAUTISTA",
            "profesion": "MAESTRÍA EN INGENIERÍA (MECÁNICA)",
            "institucion": "UNIVERSIDAD NACIONAL AUTÓNOMA DE MÉXICO",
            "curp": "EIBA680101HDF001",
        },
        {
            "cedula": "1367235",
            "anioRegistro": "1990",
            "nombre": "ADRIAN",
            "primerApellido": "ESPINOSA",
            "segundoApellido": "BAUTISTA",
            "profesion": "LICENCIATURA COMO INGENIERO MECÁNICO ELECTRICISTA",
            "institucion": "UNIVERSIDAD NACIONAL AUTÓNOMA DE MÉXICO",
            "curp": "EIBA680101HDF001",
        },
    ]
    parsed = [parse_sep_record(r) for r in raw_records]
    best, is_ambiguous, score, method = select_best_bachelor_cedula(
        parsed, "ADRIAN ESPINOSA BAUTISTA"
    )
    assert best is not None
    assert best.cedula_number == "1367235"
    assert best.profession == "INGENIERO MECÁNICO ELECTRICISTA"
    assert best.year_issued == 1990
    assert is_ambiguous is False
    assert score == 1.0
    assert method == "sep_exact_unam_unique"


def test_misprofesores_parsers():
    univ_html = """
    <table class="main">
      <tr>
        <td><a href="/escuelas/Facultad-de-Ingenieria-UNAM_1059">Facultad de Ingeniería UNAM</a></td>
        <td>Ciudad de México</td><td>CDMX</td><td>1200</td>
      </tr>
    </table>
    """
    univs = parse_universities_page(univ_html)
    assert len(univs) == 1
    assert univs[0].mp_university_id == 1059
    assert univs[0].num_professors == 1200

    prof_html = '<script>var dataSet = [{"i":"156013","n":"Carlos","a":"Rosas","d":"Ingenieria","m":"25","c":"9.1"}];</script>'
    profs = parse_professors_dataset(prof_html, 1059)
    assert len(profs) == 1
    assert profs[0].mp_professor_id == 156013
    assert profs[0].full_name == "Carlos Rosas"
