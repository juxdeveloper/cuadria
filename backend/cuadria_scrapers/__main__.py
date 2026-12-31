"""Allow `python -m cuadria_scrapers` execution."""

from .cli import main

if __name__ == "__main__":
    raise SystemExit(main())
