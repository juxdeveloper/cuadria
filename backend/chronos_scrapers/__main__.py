"""Allow `python -m chronos_scrapers` execution."""

from .cli import main

if __name__ == "__main__":
    raise SystemExit(main())
