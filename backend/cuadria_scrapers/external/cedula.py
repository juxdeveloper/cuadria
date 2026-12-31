#!/usr/bin/env python3
"""Unified SEP Cédula Profesional scraper (Pipeline Steps 7 - 8).

Queries https://cedulaprofesional.sep.gob.mx/ directly via stateless Bearer JWT,
filters strictly to 'LICENCIATURA EN...' undergraduate degrees, and selects the
best disambiguated earliest bachelor's license for every official instructor:
  1. Exact normalized full-name match preferred over partial Solr token hits
  2. UNAM / CDMX issuing institution preferred
  3. Earliest `year_issued`
  4. Flags `is_ambiguous=True` whenever multiple distinct people (CURPs) match
"""

from __future__ import annotations

import argparse
import base64
import json
import time
from typing import Any

from cuadria_scrapers.base import BaseScraper, ProgressCallback
from cuadria_scrapers.config import Settings, configure_logging
from cuadria_scrapers.http_client import HttpClientError
from cuadria_scrapers.models import CedulaInput
from cuadria_scrapers.normalize import (
    clean_text,
    extract_licenciatura_profession,
    normalize_key,
    split_mexican_name,
)

BASE_URL = "https://cedulaprofesional.sep.gob.mx"
TOKEN_ENDPOINT = f"{BASE_URL}/api/auth/token"
SEARCH_ENDPOINT = f"{BASE_URL}/api/rnp/solr/profesionista/consultar/byDetalle"

CLIENT_ID = "rnp-angular-app-prod"
API_KEY = "65da8s675f8s75fda675s8d76as87d5as675da"
GENERO_MAP = {"1": "MASCULINO", "2": "FEMENINO"}


def _decode_jwt_exp(token: str) -> int | None:
    try:
        parts = token.split(".")
        if len(parts) < 2:
            return None
        payload_b64 = parts[1] + "=" * (-len(parts[1]) % 4)
        claims = json.loads(base64.urlsafe_b64decode(payload_b64))
        return int(claims["exp"]) if "exp" in claims else None
    except Exception:
        return None


def parse_sep_record(payload: dict[str, Any]) -> CedulaInput:
    """Map one raw SEP JSON object into a standardized CedulaInput."""
    raw_prof = payload.get("profesion")
    is_undergrad, degree_level, clean_prof = extract_licenciatura_profession(raw_prof)

    year_raw = str(payload.get("anioRegistro") or "").strip()
    year_issued = int(year_raw) if year_raw.isdigit() and 1900 <= int(year_raw) <= 2100 else None

    g_raw = payload.get("genero")
    g_str = str(g_raw) if g_raw is not None else None

    return CedulaInput(
        cedula_number=str(payload.get("cedula") or "").strip(),
        institution=clean_text(payload.get("institucion")) or None,
        raw_profession=clean_text(raw_prof) or None,
        degree_level=degree_level,
        profession=clean_prof,
        is_undergraduate=is_undergrad,
        year_issued=year_issued,
        first_name=clean_text(payload.get("nombre")),
        primer_apellido=clean_text(payload.get("primerApellido")),
        segundo_apellido=clean_text(payload.get("segundoApellido")) or None,
        gender=GENERO_MAP.get(g_str, g_str) if g_str else None,
        tipo=clean_text(payload.get("tipo")) or None,
        raw_payload=dict(payload),
    )


def select_best_bachelor_cedula(
    records: list[CedulaInput],
    expected_full_name: str,
) -> tuple[CedulaInput | None, bool, float, str]:
    """Select the primary 'LICENCIATURA EN...' cedula using UNAM/CDMX + earliest year disambiguation.

    Returns (chosen_cedula, is_ambiguous, match_score, match_method).
    """
    undergrad = [r for r in records if r.is_undergraduate and r.cedula_number]
    if not undergrad:
        return None, False, 0.0, "no_licenciatura_found"

    expected_norm = normalize_key(expected_full_name)

    # Detect whether multiple distinct people (different CURPs or names) exist among candidates
    distinct_identities: set[str] = set()
    for r in undergrad:
        curp = normalize_key(str(r.raw_payload.get("curp") or ""))
        ident = curp if curp else normalize_key(f"{r.first_name} {r.primer_apellido} {r.segundo_apellido or ''}")
        if ident:
            distinct_identities.add(ident)
    is_ambiguous = len(distinct_identities) > 1

    def _rank_key(r: CedulaInput) -> tuple[int, int, int, int]:
        rec_name = normalize_key(f"{r.first_name} {r.primer_apellido} {r.segundo_apellido or ''}")
        exact_name = 0 if rec_name == expected_norm else 1

        inst_norm = normalize_key(r.institution)
        ent_norm = normalize_key(str(r.raw_payload.get("entidadInstitucion") or ""))
        if "UNIVERSIDAD NACIONAL AUTONOMA DE MEXICO" in inst_norm or "UNAM" in inst_norm:
            inst_rank = 0
        elif "CIUDAD DE MEXICO" in ent_norm or "DISTRITO FEDERAL" in ent_norm or "MEXICO" in ent_norm:
            inst_rank = 1
        else:
            inst_rank = 2

        year_rank = r.year_issued if r.year_issued is not None else 9999
        return (exact_name, inst_rank, year_rank, int(r.cedula_number) if r.cedula_number.isdigit() else 999999999)

    undergrad.sort(key=_rank_key)
    best = undergrad[0]
    exact_name, inst_rank, _, _ = _rank_key(best)

    if exact_name == 0 and inst_rank == 0 and not is_ambiguous:
        return best, False, 1.0, "sep_exact_unam_unique"
    if exact_name == 0 and inst_rank == 0 and is_ambiguous:
        return best, True, 0.85, "sep_exact_unam_disambiguated"
    if exact_name == 0 and not is_ambiguous:
        return best, False, 0.92, "sep_exact_earliest"
    if exact_name == 0 and is_ambiguous:
        return best, True, 0.72, "sep_exact_ambiguous_earliest"
    return best, True, 0.60, "sep_partial_earliest"


class CedulaScraper(BaseScraper):
    """Production scraper for SEP Cédula Profesional (`cedulaprofesional.sep.gob.mx`)."""

    source_type = "cedula"
    source_slug = "sep_cedula"
    rate_limit_rps = 2.0
    default_headers = {
        "Accept": "application/json, text/plain, */*",
        "Referer": f"{BASE_URL}/",
    }

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._access_token: str | None = None
        self._token_exp: int | None = None

    def get_token(self, force_refresh: bool = False) -> str:
        now = int(time.time())
        if (
            not force_refresh
            and self._access_token is not None
            and (self._token_exp is None or now < self._token_exp - 60)
        ):
            return self._access_token

        data = self.http.request_json(
            TOKEN_ENDPOINT,
            method="GET",
            headers={"x-api-key": API_KEY, "x-client-id": CLIENT_ID},
        )
        token = data.get("access_token") if isinstance(data, dict) else None
        if not token:
            raise RuntimeError(f"Unexpected SEP token response: {data!r}")
        self._access_token = token
        self._token_exp = _decode_jwt_exp(token)
        return token

    def query_sep(
        self, nombre: str, primer_apellido: str, segundo_apellido: str = ""
    ) -> list[CedulaInput]:
        payload: dict[str, str] = {
            "nombre": normalize_key(nombre),
            "primerApellido": normalize_key(primer_apellido),
        }
        norm_seg = normalize_key(segundo_apellido)
        if norm_seg:
            payload["segundoApellido"] = norm_seg

        if not payload["nombre"] or not payload["primerApellido"]:
            return []

        token = self.get_token()
        headers = {"Authorization": f"Bearer {token}", "Origin": BASE_URL}
        try:
            raw_list = self.http.request_json(
                SEARCH_ENDPOINT, method="POST", headers=headers, body=payload
            )
        except HttpClientError as exc:
            if exc.status_code == 401:
                token = self.get_token(force_refresh=True)
                headers["Authorization"] = f"Bearer {token}"
                raw_list = self.http.request_json(
                    SEARCH_ENDPOINT, method="POST", headers=headers, body=payload
                )
            else:
                raise

        if not isinstance(raw_list, list):
            return []
        return [parse_sep_record(item) for item in raw_list if isinstance(item, dict)]

    def run(
        self,
        *,
        limit: int | None = None,
        resume: bool = True,
        progress_cb: ProgressCallback | None = None,
    ) -> dict[str, Any]:
        mode = "test" if limit else "full"
        prev_int, prev_term = self._install_signal_handlers()
        run_id = self.db.start_run(
            self.source_type, self.source_slug, mode=mode, metadata={"limit": limit}
        )
        if progress_cb:
            progress_cb({"run_id": run_id, "current_item": "querying pending instructors..."})
        scope = "global"
        step = "instructor_cedula"
        if not resume:
            self.db.clear_checkpoints(self.source_slug, scope, step)
            completed: set[str] = set()
        else:
            completed = self.db.get_done_or_skipped_checkpoints(self.source_slug, scope, step)

        processed = 0
        linked = 0
        errors = 0
        status = "completed"
        last_error: str | None = None

        try:
            pending = self.db.get_instructors_pending_cedula(limit=None)
            todo = [
                row for row in pending if not (resume and str(row[0]) in completed)
            ]
            if limit is not None:
                todo = todo[:limit]
            total = len(todo)
            if progress_cb:
                progress_cb({
                    "done": 0,
                    "total": total,
                    "upserted": 0,
                    "errors": 0,
                    "current_item": f"{total} instructor(s)" if total else "up to date",
                })

            for inst_id, full_name, name_format in todo:
                if self.stop_event.is_set():
                    status = "interrupted"
                    break
                item_key = str(inst_id)

                nombre, primer, segundo = split_mexican_name(full_name, name_format=name_format)
                if not nombre or not primer:
                    self.db.save_checkpoint(
                        self.source_slug, scope, step, item_key, "skipped", run_id=run_id
                    )
                    processed += 1
                    if progress_cb:
                        progress_cb({"done": processed, "total": total, "current_item": full_name[:48]})
                    continue

                if progress_cb:
                    progress_cb({"current_item": full_name[:48]})

                try:
                    records = self.query_sep(nombre, primer, segundo)
                    canonical_name = f"{nombre} {primer} {segundo}".strip()
                    best, is_ambiguous, score, method = select_best_bachelor_cedula(
                        records, canonical_name
                    )
                    if best is not None:
                        self.db.upsert_cedula_and_link(
                            inst_id,
                            best,
                            is_primary=True,
                            is_ambiguous=is_ambiguous,
                            match_score=score,
                            match_method=method,
                        )
                        linked += 1
                        self.db.save_checkpoint(
                            self.source_slug, scope, step, item_key, "completed", run_id=run_id
                        )
                        self.logger.info(
                            "[cedula] inst=%d (%s) -> cedula=%s (%s, %s, %s) ambiguous=%s",
                            inst_id,
                            full_name,
                            best.cedula_number,
                            best.profession,
                            best.year_issued,
                            best.institution,
                            is_ambiguous,
                        )
                    else:
                        self.db.save_checkpoint(
                            self.source_slug, scope, step, item_key, "skipped", run_id=run_id
                        )
                    processed += 1
                    if progress_cb:
                        progress_cb({
                            "done": processed,
                            "total": total,
                            "upserted": linked,
                            "errors": errors,
                            "current_item": full_name[:48],
                        })
                except KeyboardInterrupt:
                    status = "interrupted"
                    break
                except Exception as exc:
                    errors += 1
                    last_error = f"inst={inst_id}: {exc}"
                    if progress_cb:
                        progress_cb({
                            "done": processed,
                            "total": total,
                            "upserted": linked,
                            "errors": errors,
                            "last_error": last_error[:500],
                            "current_item": full_name[:48],
                        })
                    self.logger.error("[cedula] Failed %s", last_error)
                    self.db.save_checkpoint(
                        self.source_slug,
                        scope,
                        step,
                        item_key,
                        "failed",
                        run_id=run_id,
                        last_error=str(exc)[:500],
                    )
        except KeyboardInterrupt:
            status = "interrupted"
        except Exception as exc:
            status = "failed"
            errors += 1
            last_error = str(exc)
            raise
        finally:
            self.db.finish_run(
                run_id,
                status,
                items_processed=processed,
                items_upserted=linked,
                errors_count=errors,
                error_summary=last_error,
            )
            self._restore_signal_handlers(prev_int, prev_term)

        return {
            "run_id": run_id,
            "status": status,
            "instructors_processed": processed,
            "cedulas_linked": linked,
            "errors": errors,
        }

    @classmethod
    def run_cli(cls, argv: list[str] | None = None) -> int:
        parser = argparse.ArgumentParser(description="Cuadria SEP Cédula Profesional scraper (Steps 7-8)")
        parser.add_argument("--limit", type=int, default=None, help="Limit number of instructors to query.")
        parser.add_argument("--no-resume", action="store_true", help="Ignore prior skipped/completed checkpoints.")
        parser.add_argument("--dsn", default=None)
        parser.add_argument("--log-level", default=None)
        args = parser.parse_args(argv)

        settings = Settings.load(dsn_override=args.dsn)
        configure_logging(args.log_level or settings.log_level)
        scraper = cls(settings=settings)
        try:
            out = scraper.run(limit=args.limit, resume=not args.no_resume)
            print(out)
            return 0 if out["status"] == "completed" and out["errors"] == 0 else 1
        finally:
            scraper.close()


if __name__ == "__main__":
    raise SystemExit(CedulaScraper.run_cli())
