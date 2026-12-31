"""Entrypoint for `python -m aiserve`."""

from __future__ import annotations

from aiserve.cli import main

if __name__ == "__main__":
    raise SystemExit(main())
