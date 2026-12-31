"""External augmented-data scrapers (misprofesores.com and SEP Cédula Profesional)."""

from .cedula import CedulaScraper
from .misprofesores import MisProfesoresScraper

__all__ = ["MisProfesoresScraper", "CedulaScraper"]
