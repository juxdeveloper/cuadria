"""Registry of all 8 active UNAM school scrapers."""

from __future__ import annotations

from cuadria_scrapers.base import BaseSchoolScraper

from .fciencias import FCienciasScraper
from .fes_acatlan import FESAcatlanScraper
from .fes_aragon import FESAragonScraper
from .fes_zaragoza import FESZaragozaScraper
from .ffilosofia import FFilosofiaScraper
from .fingenieria import FIngenieriaScraper
from .fpoliticas import FPoliticasScraper
from .fsocial import FSocialScraper

SCHOOL_SCRAPERS: dict[str, type[BaseSchoolScraper]] = {
    "fingenieria": FIngenieriaScraper,
    "fciencias": FCienciasScraper,
    "ffilosofia": FFilosofiaScraper,
    "fpoliticas": FPoliticasScraper,
    "fsocial": FSocialScraper,
    "fes_acatlan": FESAcatlanScraper,
    "fes_aragon": FESAragonScraper,
    "fes_zaragoza": FESZaragozaScraper,
}

__all__ = [
    "SCHOOL_SCRAPERS",
    "FIngenieriaScraper",
    "FCienciasScraper",
    "FFilosofiaScraper",
    "FPoliticasScraper",
    "FSocialScraper",
    "FESAcatlanScraper",
    "FESAragonScraper",
    "FESZaragozaScraper",
]
