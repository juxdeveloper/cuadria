#!/usr/bin/env python3
"""Unified, resumable scraper for misprofesores.com (Pipeline Steps 2 - 6).

Workflow:
  Step 2 (universities)      : Download all university listings (`/Universidades?pag=N`).
  Step 3 (link-institutions) : Fuzzy-match official UNAM institutions -> `augmented.mp_universities`.
  Step 4 (professors)        : Download professor listings ONLY for linked universities (`var dataSet`).
  Step 5 (link-professors)   : Fuzzy-match `official.instructors` -> `augmented.mp_professors`.
  Step 6 (profiles)          : Download full profiles + paginated reviews for linked professors and
                               merge duplicate profiles into `augmented.mp_merged_profiles` with source slugs.
"""

from __future__ import annotations

import argparse
from datetime import date
import json
import re
from typing import Any

from chronos_scrapers.base import BaseScraper, ProgressCallback
from chronos_scrapers.config import Settings, configure_logging
from chronos_scrapers.models import MPProfessorInput, MPReviewInput, MPUniversityInput
from chronos_scrapers.normalize import clean_text, compute_review_hash

BASE_URL = "https://www.misprofesores.com"

SPANISH_MONTHS = {
    "ene": 1, "feb": 2, "mar": 3, "abr": 4, "may": 5, "jun": 6,
    "jul": 7, "ago": 8, "sep": 9, "set": 9, "oct": 10, "nov": 11, "dic": 12,
    "jan": 1, "apr": 4, "aug": 8, "dec": 12,
}

INTEREST_MAP = {
    "alto": "high",
    "medio": "med",
    "med": "med",
    "regular": "med",
    "bajo": "low",
}

UNIV_TABLE_RE = re.compile(r'<table[^>]*class="main"[^>]*>(.*?)</table>', re.S)
UNIV_ROW_RE = re.compile(
    r'<tr[^>]*>\s*'
    r'<td[^>]*>.*?<a\s+href="([^"]*/escuelas/([^"]*)_(\d+))"[^>]*>(.*?)</a>.*?</td>\s*'
    r'<td[^>]*>(.*?)</td>\s*'
    r'<td[^>]*>(.*?)</td>\s*'
    r'<td[^>]*>(.*?)</td>',
    re.S,
)
DATASET_RE = re.compile(r"var\s+dataSet\s*=\s*(\[.*?\]);", re.S)
PROF_SLUG_RE = re.compile(r"/profesores/([^/?#]+)_(\d+)")


def _parse_float(raw: str | None) -> float | None:
    if not raw:
        return None
    m = re.search(r"-?\d+(?:\.\d+)?", raw.replace(",", "."))
    return float(m.group(0)) if m else None


def _parse_date(raw: str | None) -> date | None:
    if not raw:
        return None
    m = re.search(r"(\d{1,2})/([A-Za-z]+)/(\d{4})", raw.strip())
    if not m:
        return None
    day_s, month_s, year_s = m.groups()
    month = SPANISH_MONTHS.get(month_s.lower()[:3])
    if month is None:
        return None
    try:
        return date(int(year_s), month, int(day_s))
    except ValueError:
        return None


def extract_max_page(page_html: str) -> int:
    pages = [int(p) for p in re.findall(r"\?pag=(\d+)", page_html)]
    return max(pages, default=1)


def parse_universities_page(page_html: str) -> list[MPUniversityInput]:
    table_match = UNIV_TABLE_RE.search(page_html)
    if not table_match:
        return []
    results: list[MPUniversityInput] = []
    for url, slug, uid, name_html, city_html, state_html, count_html in UNIV_ROW_RE.findall(
        table_match.group(1)
    ):
        num_str = clean_text(count_html)
        full_url = url if url.startswith("http") else f"{BASE_URL}{url}"
        results.append(
            MPUniversityInput(
                mp_university_id=int(uid),
                slug=slug.strip(),
                name=clean_text(name_html),
                city=clean_text(city_html),
                state=clean_text(state_html),
                num_professors=int(num_str) if num_str.isdigit() else 0,
                url=full_url,
            )
        )
    return results


def parse_professors_dataset(page_html: str, mp_university_id: int) -> list[MPProfessorInput]:
    match = DATASET_RE.search(page_html)
    if not match:
        return []
    raw_items: list[dict[str, Any]] = json.loads(match.group(1))
    professors: list[MPProfessorInput] = []
    for item in raw_items:
        pid = int(item["i"])
        first_name = " ".join(str(item.get("n") or "").split())
        last_name = " ".join(str(item.get("a") or "").split())
        full_name = " ".join(p for p in (first_name, last_name) if p)
        faculty = " ".join(str(item.get("d") or "").split())
        num_ratings = int(item["m"]) if item.get("m") is not None else 0
        avg_score = float(item["c"]) if item.get("c") is not None else None
        professors.append(
            MPProfessorInput(
                mp_professor_id=pid,
                mp_university_id=mp_university_id,
                first_name=first_name,
                last_name=last_name,
                full_name=full_name,
                faculty=faculty,
                url=f"{BASE_URL}/profesores/x_{pid}",
                global_score=avg_score,
                total_ratings=max(0, num_ratings),
            )
        )
    return professors


def parse_professor_profile(page_html: str) -> dict[str, Any]:
    name_m = re.search(r"<h2[^>]*>.*?<span[^>]*>(.*?)</span>.*?</h2>", page_html, re.S)
    qual_m = re.search(
        r'breakdown-container\s+quality.*?<div[^>]*class="grade"[^>]*>(.*?)</div>', page_html, re.S
    )
    rec_m = re.search(
        r'breakdown-section\s+takeAgain.*?<div[^>]*class="grade"[^>]*>(.*?)</div>', page_html, re.S
    )
    diff_m = re.search(
        r'breakdown-section\s+difficulty.*?<div[^>]*class="grade"[^>]*>(.*?)</div>', page_html, re.S
    )
    cnt_m = re.search(r"rating-count[^>]*>(.*?)</div>", page_html, re.S)

    tags: dict[str, int] = {}
    tag_box = re.search(r'<div[^>]*class="tag-box"[^>]*>(.*?)</div>', page_html, re.S)
    if tag_box:
        for raw_tag in re.findall(
            r'<span[^>]*class="tag-box-choosetags"[^>]*>(.*?)</span>', tag_box.group(1), re.S
        ):
            text = clean_text(raw_tag)
            tm = re.match(r"^(.*?)\s*\((\d+)\)$", text)
            if tm:
                tags[tm.group(1).strip()] = int(tm.group(2))
            elif text:
                tags[text] = 1

    total_str = clean_text(cnt_m.group(1)) if cnt_m else ""
    total_m = re.search(r"\d+", total_str)
    rec_pct = _parse_float(clean_text(rec_m.group(1))) if rec_m else None
    if rec_pct is not None:
        rec_pct = max(0.0, min(100.0, rec_pct))

    return {
        "full_name": clean_text(name_m.group(1)) if name_m else "",
        "global_score": _parse_float(clean_text(qual_m.group(1))) if qual_m else None,
        "recommendation_percentage": rec_pct,
        "difficulty_level": _parse_float(clean_text(diff_m.group(1))) if diff_m else None,
        "tags": tags,
        "total_ratings": int(total_m.group(0)) if total_m else 0,
    }


def parse_professor_reviews(page_html: str, mp_professor_id: int) -> list[MPReviewInput]:
    table_m = re.search(r'<table[^>]*class="tftable"[^>]*>(.*?)</table>', page_html, re.S)
    if not table_m:
        return []

    reviews: list[MPReviewInput] = []
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", table_m.group(1), re.S):
        if '<td class="rating">' not in row:
            continue

        date_m = re.search(r'<div[^>]*class="date"[^>]*>(.*?)</div>', row, re.S)
        scores = re.findall(r'<span[^>]*class="score[^"]*"[^>]*>(.*?)</span>', row, re.S)
        subj_m = re.search(
            r'<span[^>]*class="name[^"]*"[^>]*>\s*<span[^>]*class="response"[^>]*>(.*?)</span>',
            row,
            re.S,
        )
        att_m = re.search(
            r'<span[^>]*class="attendance[^"]*"[^>]*>.*?<span[^>]*class="response"[^>]*>(.*?)</span>',
            row,
            re.S,
        )
        grade_m = re.search(
            r'Calificaci[oó]n\s+Recibida:\s*<span[^>]*class="response"[^>]*>(.*?)</span>',
            row,
            re.S | re.I,
        )
        int_m = re.search(
            r'Inter[eé]s\s+en\s+la\s+Clase:\s*<span[^>]*class="response"[^>]*>(.*?)</span>',
            row,
            re.S | re.I,
        )
        comm_m = re.search(r'<p[^>]*class="commentsParagraph"[^>]*>(.*?)</p>', row, re.S)

        rev_tags: dict[str, int] = {}
        tagbox = re.search(r'<div[^>]*class="tagbox"[^>]*>(.*?)</div>', row, re.S)
        if tagbox:
            for raw_tag in re.findall(r"<span[^>]*>(.*?)</span>", tagbox.group(1), re.S):
                t_name = clean_text(raw_tag)
                if t_name:
                    rev_tags[t_name] = rev_tags.get(t_name, 0) + 1

        att_text = clean_text(att_m.group(1)).lower() if att_m else ""
        if "no obligatoria" in att_text:
            mandatory_att: bool | None = False
        elif "obligatoria" in att_text:
            mandatory_att = True
        else:
            mandatory_att = None

        int_text = clean_text(int_m.group(1)).lower() if int_m else ""
        class_interest = INTEREST_MAP.get(int_text)

        score = _parse_float(clean_text(scores[0])) if len(scores) >= 1 else None
        easiness = _parse_float(clean_text(scores[1])) if len(scores) >= 2 else None
        addition_date = _parse_date(clean_text(date_m.group(1))) if date_m else None
        text_review = clean_text(comm_m.group(1)) if comm_m else ""
        subject = clean_text(subj_m.group(1)) if subj_m else None
        given_grade = _parse_float(clean_text(grade_m.group(1))) if grade_m else None

        reviews.append(
            MPReviewInput(
                mp_professor_id=mp_professor_id,
                content_hash=compute_review_hash(addition_date, subject, score, easiness, text_review),
                score=score,
                easiness=easiness,
                tags=rev_tags,
                addition_date=addition_date,
                text_review=text_review,
                subject=subject,
                mandatory_attendance=mandatory_att,
                given_grade=given_grade,
                class_interest=class_interest,
            )
        )
    return reviews


class MisProfesoresScraper(BaseScraper):
    """Production scraper for the 5-step misprofesores.com pipeline."""

    source_type = "misprofesores"
    source_slug = "misprofesores"
    min_delay = 0.35
    max_delay = 0.85
    use_cookies = True
    default_headers = {
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-MX,es;q=0.9,en;q=0.8",
        "Referer": BASE_URL,
    }

    def step_universities(
        self,
        *,
        max_pages: int | None = None,
        resume: bool = True,
        run_id: int | None = None,
        progress_cb: ProgressCallback | None = None,
    ) -> int:
        """Step 2: Download university listings into augmented.mp_universities."""
        scope = "global"
        step = "universities_page"
        if not resume:
            self.db.clear_checkpoints(self.source_slug, scope, step)
            completed: set[str] = set()
        else:
            completed = self.db.get_completed_checkpoints(self.source_slug, scope, step)

        _, first_html = self.http.get_text(f"{BASE_URL}/Universidades?pag=1")
        total_pages = extract_max_page(first_html)
        target_pages = min(total_pages, max_pages) if max_pages else total_pages
        pending_pages = [p for p in range(1, target_pages + 1) if str(p) not in completed]
        done = 0
        saved = 0

        if progress_cb:
            progress_cb({"done": 0, "total": len(pending_pages), "upserted": 0, "current_item": "universities index"})

        for page in pending_pages:
            if self.stop_event.is_set():
                break
            page_key = str(page)
            page_html = first_html if page == 1 else self.http.get_text(f"{BASE_URL}/Universidades?pag={page}")[1]
            rows = parse_universities_page(page_html)
            saved += self.db.upsert_mp_universities(rows)
            self.db.save_checkpoint(self.source_slug, scope, step, page_key, "completed", run_id=run_id)
            done += 1
            if progress_cb:
                progress_cb({
                    "done": done,
                    "total": len(pending_pages),
                    "upserted": saved,
                    "current_item": f"page {page}/{target_pages}",
                })
            if page % 10 == 0 or page == target_pages:
                self.logger.info("[Step 2] Universities page %d/%d (upserted=%d)", page, target_pages, saved)

        return saved

    def step_link_institutions(
        self, *, min_score: float = 0.42, progress_cb: ProgressCallback | None = None
    ) -> int:
        """Step 3: Fuzzy-match official UNAM institutions -> augmented.mp_universities."""
        if progress_cb:
            progress_cb({"done": 0, "total": 1, "current_item": "pg_trgm institution match"})
        linked = self.db.fuzzy_link_institutions_to_mp(min_score=min_score)
        if progress_cb:
            progress_cb({"done": 1, "total": 1, "upserted": linked, "current_item": f"{linked} linked"})
        self.logger.info("[Step 3] Linked %d institution <-> misprofesores university pairs", linked)
        return linked

    def step_professors(
        self,
        *,
        limit: int | None = None,
        resume: bool = True,
        run_id: int | None = None,
        progress_cb: ProgressCallback | None = None,
    ) -> int:
        """Step 4: Download professor listings ONLY for linked universities."""
        univs = self.db.get_linked_mp_universities(only_unfetched=resume)
        if limit is not None:
            univs = univs[:limit]
        saved = 0
        total = len(univs)

        if progress_cb:
            progress_cb({"done": 0, "total": total, "upserted": 0, "current_item": f"{total} linked universities"})

        for idx, (uid, slug, name, num_profs) in enumerate(univs, start=1):
            if self.stop_event.is_set():
                break
            path = f"/escuelas/{slug}_{uid}" if slug else f"/escuelas/x_{uid}"
            _, school_html = self.http.get_text(f"{BASE_URL}{path}")
            profs = parse_professors_dataset(school_html, uid)
            saved += self.db.upsert_mp_professors(uid, profs)
            self.db.save_checkpoint(
                self.source_slug, "global", "university_professors", str(uid), "completed", run_id=run_id
            )
            if progress_cb:
                progress_cb({
                    "done": idx,
                    "total": total,
                    "upserted": saved,
                    "current_item": name[:48],
                })
            self.logger.info("[Step 4] (%d/%d) %s -> %d professors", idx, total, name, len(profs))

        return saved

    def step_link_professors(
        self, *, min_score: float = 0.68, progress_cb: ProgressCallback | None = None
    ) -> int:
        """Step 5: Fuzzy-match official.instructors -> augmented.mp_professors."""
        if progress_cb:
            progress_cb({"done": 0, "total": 1, "current_item": "pg_trgm professor match"})
        linked = self.db.fuzzy_link_instructors_to_mp(min_score=min_score)
        if progress_cb:
            progress_cb({"done": 1, "total": 1, "upserted": linked, "current_item": f"{linked} linked"})
        self.logger.info("[Step 5] Linked %d instructor <-> misprofesores profile pairs", linked)
        return linked

    def step_profiles_and_merge(
        self,
        *,
        limit: int | None = None,
        max_review_pages: int | None = None,
        resume: bool = True,
        run_id: int | None = None,
        progress_cb: ProgressCallback | None = None,
    ) -> dict[str, int]:
        """Step 6: Download full profiles + reviews for linked professors and rebuild merged profiles."""
        targets = self.db.get_linked_mp_professors_for_fetch(only_unfetched=resume, limit=limit)
        total = len(targets)
        profiles_done = 0
        reviews_saved = 0

        if progress_cb:
            progress_cb({"done": 0, "total": total, "upserted": 0, "current_item": f"{total} linked profiles"})

        for idx, (mp_pid, url) in enumerate(targets, start=1):
            if self.stop_event.is_set():
                break
            base_url = url.split("?")[0]
            canonical_url, first_html = self.http.get_text(base_url)
            canonical_base = canonical_url.split("?")[0]

            slug_m = PROF_SLUG_RE.search(canonical_base)
            slug = f"{slug_m.group(1)}_{slug_m.group(2)}" if slug_m else f"x_{mp_pid}"

            profile = parse_professor_profile(first_html)
            reviews = parse_professor_reviews(first_html, mp_pid)

            total_pages = extract_max_page(first_html)
            if max_review_pages is not None:
                total_pages = min(total_pages, max_review_pages)

            for page in range(2, total_pages + 1):
                if self.stop_event.is_set():
                    break
                _, p_html = self.http.get_text(f"{canonical_base}?pag={page}")
                reviews.extend(parse_professor_reviews(p_html, mp_pid))

            rev_cnt = self.db.upsert_mp_profile_and_reviews(
                mp_pid,
                slug=slug,
                canonical_url=canonical_base,
                full_name=profile["full_name"],
                global_score=profile["global_score"],
                recommendation_percentage=profile["recommendation_percentage"],
                difficulty_level=profile["difficulty_level"],
                tags=profile["tags"],
                total_ratings=profile["total_ratings"],
                reviews=reviews,
            )
            self.db.save_checkpoint(
                self.source_slug, "global", "professor_profile", str(mp_pid), "completed", run_id=run_id
            )
            profiles_done += 1
            reviews_saved += rev_cnt
            if progress_cb:
                progress_cb({
                    "done": profiles_done,
                    "total": total,
                    "upserted": reviews_saved,
                    "current_item": slug[:48],
                })
            self.logger.info(
                "[Step 6] (%d/%d) mp_id=%d (%s) -> %d reviews", idx, total, mp_pid, slug, rev_cnt
            )

        if progress_cb:
            progress_cb({"current_item": "merging duplicate profiles..."})
        merged = self.db.rebuild_mp_merged_profiles()
        self.logger.info("[Step 6] Rebuilt %d merged professor profiles", merged)
        return {"profiles_fetched": profiles_done, "reviews_upserted": reviews_saved, "merged_profiles": merged}

    def run(
        self,
        *,
        step: str = "all",
        limit: int | None = None,
        max_pages: int | None = None,
        max_review_pages: int | None = None,
        resume: bool = True,
        inst_min_score: float = 0.42,
        prof_min_score: float = 0.68,
        progress_cb: ProgressCallback | None = None,
    ) -> dict[str, Any]:
        mode = "test" if (limit or max_pages) else "full"
        prev_int, prev_term = self._install_signal_handlers()
        run_id = self.db.start_run(
            self.source_type,
            self.source_slug,
            mode=mode,
            metadata={"step": step, "limit": limit, "max_pages": max_pages},
        )
        if progress_cb:
            progress_cb({"run_id": run_id, "current_item": f"starting {step}..."})
        results: dict[str, Any] = {"run_id": run_id, "step": step}
        status = "completed"
        error_summary: str | None = None

        try:
            if step in ("all", "universities"):
                results["universities_upserted"] = self.step_universities(
                    max_pages=max_pages, resume=resume, run_id=run_id, progress_cb=progress_cb
                )
            if step in ("all", "link-institutions") and not self.stop_event.is_set():
                results["institutions_linked"] = self.step_link_institutions(
                    min_score=inst_min_score, progress_cb=progress_cb
                )
            if step in ("all", "professors") and not self.stop_event.is_set():
                results["professors_upserted"] = self.step_professors(
                    limit=limit, resume=resume, run_id=run_id, progress_cb=progress_cb
                )
            if step in ("all", "link-professors") and not self.stop_event.is_set():
                results["professors_linked"] = self.step_link_professors(
                    min_score=prof_min_score, progress_cb=progress_cb
                )
            if step in ("all", "profiles") and not self.stop_event.is_set():
                results.update(
                    self.step_profiles_and_merge(
                        limit=limit,
                        max_review_pages=max_review_pages,
                        resume=resume,
                        run_id=run_id,
                        progress_cb=progress_cb,
                    )
                )
            if self.stop_event.is_set():
                status = "interrupted"
        except KeyboardInterrupt:
            status = "interrupted"
        except Exception as exc:
            status = "failed"
            error_summary = str(exc)
            raise
        finally:
            total_upserted = sum(v for v in results.values() if isinstance(v, int) and v >= 0)
            self.db.finish_run(
                run_id,
                status,
                items_processed=total_upserted,
                items_upserted=total_upserted,
                errors_count=1 if status == "failed" else 0,
                error_summary=error_summary,
            )
            self._restore_signal_handlers(prev_int, prev_term)

        results["status"] = status
        return results

    @classmethod
    def run_cli(cls, argv: list[str] | None = None) -> int:
        parser = argparse.ArgumentParser(description="Chronos misprofesores.com pipeline (Steps 2-6)")
        parser.add_argument(
            "--step",
            choices=["all", "universities", "link-institutions", "professors", "link-professors", "profiles"],
            default="all",
        )
        parser.add_argument("--limit", type=int, default=None, help="Limit universities/profiles fetched.")
        parser.add_argument("--max-pages", type=int, default=None, help="Limit university index pages.")
        parser.add_argument("--max-review-pages", type=int, default=None, help="Limit review pages per professor.")
        parser.add_argument("--no-resume", action="store_true", help="Re-fetch already completed items.")
        parser.add_argument("--dsn", default=None)
        parser.add_argument("--log-level", default=None)
        args = parser.parse_args(argv)

        settings = Settings.load(dsn_override=args.dsn)
        configure_logging(args.log_level or settings.log_level)
        scraper = cls(settings=settings)
        try:
            out = scraper.run(
                step=args.step,
                limit=args.limit,
                max_pages=args.max_pages,
                max_review_pages=args.max_review_pages,
                resume=not args.no_resume,
            )
            print(out)
            return 0 if out["status"] == "completed" else 1
        finally:
            scraper.close()


if __name__ == "__main__":
    raise SystemExit(MisProfesoresScraper.run_cli())
