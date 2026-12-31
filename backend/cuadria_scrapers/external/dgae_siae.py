"""DGAE-SIAE official UNAM curriculum scraper & non-destructive DB enricher.

Fetches careers, active study plans, and semester-by-semester subject mappings
directly from DGAE-SIAE HTML endpoints using stdlib regex (no BeautifulSoup):
  1. https://www.dgae-siae.unam.mx/educacion/carreras.php?plt={plt}
  2. https://www.dgae-siae.unam.mx/educacion/planes.php?acc=pde&plt={plt}&crr={crr}
  3. https://www.dgae-siae.unam.mx/educacion/planes.php?plt={plt}&crr={crr}&pde={pde}&acc=est

Run:
  .venv/bin/python -m cuadria_scrapers.external.dgae_siae
"""

from __future__ import annotations

import html as html_lib
import json
import os
from pathlib import Path
import re
import time
import unicodedata
from typing import Any

import httpx
import psycopg
from dotenv import load_dotenv

BASE_URL = "https://www.dgae-siae.unam.mx/educacion"
CACHE_PATH = Path(__file__).resolve().parents[2] / ".cdata" / "dgae_siae_cache.json"

SCHOOL_PLANTELES: dict[str, list[str]] = {
    "fciencias": ["0003"],
    "fpoliticas": ["0004"],
    "ffilosofia": ["0010"],
    "fingenieria": ["0011"],
    "fsocial": ["0015"],
    "fes_aragon": ["0401", "0404", "0407", "0408", "0410", "0411", "0420"],
    "fes_acatlan": [
        "0201", "0202", "0203", "0204", "0207",
        "0208", "0210", "0211", "0240", "0241", "0243",
    ],
}

SEMESTER_WORDS: dict[str, int] = {
    "PRIMER": 1, "PRIMERO": 1, "1ER": 1, "1O": 1, "1": 1,
    "SEGUNDO": 2, "2DO": 2, "2O": 2, "2": 2,
    "TERCER": 3, "TERCERO": 3, "3ER": 3, "3O": 3, "3": 3,
    "CUARTO": 4, "4TO": 4, "4O": 4, "4": 4,
    "QUINTO": 5, "5TO": 5, "5O": 5, "5": 5,
    "SEXTO": 6, "6TO": 6, "6O": 6, "6": 6,
    "SEPTIMO": 7, "7MO": 7, "7O": 7, "7": 7,
    "OCTAVO": 8, "8VO": 8, "8O": 8, "8": 8,
    "NOVENO": 9, "9NO": 9, "9O": 9, "9": 9,
    "DECIMO": 10, "10MO": 10, "10O": 10, "10": 10,
    "DECIMOPRIMER": 11, "DECIMO PRIMER": 11, "UNDECIMO": 11, "11VO": 11, "11O": 11, "11": 11,
    "DECIMOSEGUNDO": 12, "DECIMO SEGUNDO": 12, "DUODECIMO": 12, "12VO": 12, "12O": 12, "12": 12,
}

SMALL_WORDS = {"de", "del", "la", "las", "el", "los", "y", "e", "en", "a", "al", "por", "para"}


def _clean_text(raw: str) -> str:
    txt = re.sub(r"<[^>]+>", " ", raw)
    txt = html_lib.unescape(txt).replace("\xa0", " ")
    return re.sub(r"\s+", " ", txt).strip()


def _strip_accents_upper(s: str) -> str:
    nfkd = unicodedata.normalize("NFKD", s)
    return re.sub(r"\s+", " ", "".join(c for c in nfkd if not unicodedata.combining(c))).strip().upper()


def _norm_code(code: str) -> str:
    c = code.strip().upper()
    if c.isdigit():
        return c.lstrip("0") or "0"
    return c


def _title_es(raw: str) -> str:
    words = raw.strip().lower().split()
    out = []
    for i, w in enumerate(words):
        if i > 0 and w in SMALL_WORDS:
            out.append(w)
        else:
            out.append(w.capitalize())
    return " ".join(out)


def _fetch_html(client: httpx.Client, url: str) -> str:
    for attempt in range(3):
        try:
            r = client.get(url)
            if r.status_code == 200:
                return r.content.decode("iso-8859-1", errors="replace")
        except httpx.HTTPError:
            if attempt == 2:
                raise
        time.sleep(0.4 * (attempt + 1))
    return ""


def parse_careers(html: str) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    pattern = re.compile(
        r'name="crr"\s+value="([^"]+)"[^>]*>.*?<td[^>]*>(.*?)</td>',
        re.S | re.I,
    )
    seen: set[str] = set()
    for code, raw_name in pattern.findall(html):
        c = code.strip()
        if not c or c in seen:
            continue
        seen.add(c)
        out.append({"code": c, "name": _clean_text(raw_name)})
    return out


def parse_active_plans(html: str) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    trs = re.findall(r"<tr[^>]*>.*?</tr>", html, re.S | re.I)
    for tr in trs:
        m = re.search(r'name="pde"\s+value="([^"]+)"', tr, re.I)
        if not m:
            continue
        pde = m.group(1).strip()
        tds = [_clean_text(x) for x in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S | re.I)]
        if len(tds) < 10:
            continue
        # Columns: [radio, CLAVE, NOMBRE, NIVEL, 1a. GEN, DURACION, CRED OBL, CRED OPT, LIMITE, VIGENCIA]
        name = tds[2]
        nivel = tds[3].upper()
        gen = tds[4]
        vigencia = tds[-1].upper()
        if "LICENCIATURA" not in nivel and nivel != "":
            continue
        if "PRIMER INGRESO" not in vigencia and "REINSCRIPCION" not in vigencia:
            continue
        out.append({
            "plan_code": pde,
            "name": name,
            "first_gen": gen,
            "vigencia": vigencia,
        })
    return out


def _detect_semester(header_text: str) -> int | None:
    norm = _strip_accents_upper(header_text)
    if "OPTATIV" in norm:
        return None
    m = re.match(r"^(PRIMER[OA]?|SEGUND[OA]|TERCER[OA]?|CUART[OA]|QUINT[OA]|SEXT[OA]|SEPTIM[OA]|OCTAV[OA]|NOVEN[OA]|DECIM[OA]\s*SEGUND[OA]|DECIM[OA]\s*PRIMER[OA]|DECIM[OA]|UNDECIM[OA]|DUODECIM[OA]|\d+(?:ER|DO|TO|MO|VO|NO|O)?)\s+SEMESTRE", norm)
    if not m:
        return None
    token = re.sub(r"\s+", " ", m.group(1)).strip()
    if token in SEMESTER_WORDS:
        return SEMESTER_WORDS[token]
    digits = re.match(r"^(\d+)", token)
    if digits:
        val = int(digits.group(1))
        if 1 <= val <= 14:
            return val
    return None


def _detect_modality(html: str) -> str | None:
    m = re.search(r"SISTEMA:\s*([^<\n]+)", html, re.I)
    if not m:
        return None
    txt = _strip_accents_upper(_clean_text(m.group(1)))
    if "DISTANCIA" in txt:
        return "a_distancia"
    if "ABIERTO" in txt:
        return "abierto"
    if "ESCOLARIZADO" in txt:
        return "escolarizado"
    return None


def parse_plan_structure(html: str) -> tuple[str | None, list[dict[str, Any]]]:
    modality = _detect_modality(html)
    current_sem: int | None = None
    subjects: list[dict[str, Any]] = []
    trs = re.findall(r"<tr[^>]*>.*?</tr>", html, re.S | re.I)
    for tr in trs:
        header = re.search(r'<td[^>]*class="CellSpa"[^>]*>(.*?)</td>', tr, re.S | re.I)
        if header:
            sem = _detect_semester(_clean_text(header.group(1)))
            if sem is not None:
                current_sem = sem
            else:
                txt = _strip_accents_upper(_clean_text(header.group(1)))
                if "OPTATIV" in txt:
                    current_sem = None
            continue
        m_asg = re.search(r'name="asg"\s+value="([^"]+)"', tr, re.I)
        if not m_asg:
            continue
        code = m_asg.group(1).strip()
        tds = [_clean_text(x) for x in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S | re.I)]
        name = tds[1] if len(tds) > 1 else ""
        subjects.append({
            "subject_code": code,
            "name": name,
            "semester_number": current_sem,
        })
    return modality, subjects


def scrape_all(use_cache: bool = True) -> dict[str, Any]:
    if use_cache and CACHE_PATH.exists():
        print(f"Loading cached DGAE-SIAE data from {CACHE_PATH}")
        return json.loads(CACHE_PATH.read_text(encoding="utf-8"))

    result: dict[str, Any] = {}
    headers = {"User-Agent": "Mozilla/5.0 (compatible; CuadriaBot/1.0)"}

    with httpx.Client(headers=headers, timeout=25.0, follow_redirects=True) as client:
        for slug, planteles in SCHOOL_PLANTELES.items():
            careers_by_code: dict[str, dict[str, Any]] = {}
            print(f"[{slug}] Scraping {len(planteles)} plantel(es)...")
            for plt in planteles:
                c_html = _fetch_html(client, f"{BASE_URL}/carreras.php?plt={plt}")
                careers = parse_careers(c_html)
                for c in careers:
                    crr = c["code"]
                    if crr in careers_by_code:
                        continue
                    p_html = _fetch_html(client, f"{BASE_URL}/planes.php?acc=pde&plt={plt}&crr={crr}")
                    plans = parse_active_plans(p_html)
                    plan_details: list[dict[str, Any]] = []
                    # Prioritize newest plans first (up to 6 active plans per career for speed & coverage)
                    plans_sorted = sorted(
                        plans,
                        key=lambda p: (
                            0 if "PRIMER INGRESO" in p["vigencia"] else 1,
                            -(int(p["first_gen"]) if p["first_gen"].isdigit() else 0),
                        ),
                    )
                    for p in plans_sorted[:8]:
                        e_html = _fetch_html(
                            client,
                            f"{BASE_URL}/planes.php?plt={plt}&crr={crr}&pde={p['plan_code']}&acc=est",
                        )
                        modality, subjects = parse_plan_structure(e_html)
                        plan_details.append({
                            **p,
                            "modality": modality,
                            "subjects": subjects,
                        })
                    careers_by_code[crr] = {
                        "career_code": crr,
                        "name": c["name"],
                        "plans": plan_details,
                    }
                    print(f"  [{slug}] {crr} {c['name']}: {len(plan_details)} active plan(s)")
            result[slug] = list(careers_by_code.values())

    CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    CACHE_PATH.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    print(f"Saved DGAE-SIAE cache to {CACHE_PATH}")
    return result


def ingest_into_db(data: dict[str, Any], dsn: str) -> None:
    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT slug, id FROM official.institutions")
            inst_ids = dict(cur.fetchall())

            for slug, careers in data.items():
                inst_id = inst_ids.get(slug)
                if not inst_id:
                    continue

                # Load existing careers
                cur.execute(
                    "SELECT career_code, id, name FROM official.careers WHERE institution_id = %s",
                    (inst_id,),
                )
                career_by_code: dict[str, int] = {}
                career_by_norm_name: dict[str, int] = {}
                for cc, cid, cname in cur.fetchall():
                    career_by_code[cc.strip()] = cid
                    career_by_code[_norm_code(cc)] = cid
                    career_by_norm_name[_strip_accents_upper(cname)] = cid

                # Load existing plans
                cur.execute(
                    "SELECT plan_code, id, career_id, name, modality FROM official.study_plans WHERE institution_id = %s",
                    (inst_id,),
                )
                plan_by_code: dict[str, tuple[int, int | None, str | None, str | None]] = {}
                for pc, pid, cid, pname, pmod in cur.fetchall():
                    plan_by_code[pc.strip()] = (pid, cid, pname, pmod)
                    plan_by_code[_norm_code(pc)] = (pid, cid, pname, pmod)

                # Load existing subjects (code + normalized_name)
                cur.execute(
                    "SELECT id, subject_code, normalized_name FROM official.subjects WHERE institution_id = %s",
                    (inst_id,),
                )
                subj_by_code: dict[str, int] = {}
                subj_by_name: dict[str, list[int]] = {}
                for sid, scode, sname in cur.fetchall():
                    subj_by_code[scode.strip()] = sid
                    subj_by_code[_norm_code(scode)] = sid
                    subj_by_name.setdefault(sname, []).append(sid)

                # Load active offerings grouped by subject_id
                cur.execute(
                    "SELECT id, subject_id, semester_number FROM official.course_offerings WHERE institution_id = %s AND is_active = true",
                    (inst_id,),
                )
                offs_by_subj: dict[int, list[tuple[int, int | None]]] = {}
                for oid, sid, sem in cur.fetchall():
                    offs_by_subj.setdefault(sid, []).append((oid, sem))

                stats = {
                    "careers_added": 0,
                    "plans_added": 0,
                    "plans_updated": 0,
                    "sem_updated": 0,
                    "links_added": 0,
                }

                # Track inferred semester per subject (only fill where NULL)
                sem_votes: dict[int, list[int]] = {}
                # Track (offering_id, plan_id, career_id) links to insert
                links_to_add: set[tuple[int, int, int]] = set()

                for c in careers:
                    crr_code = c["career_code"].strip()
                    crr_name = _title_es(c["name"])
                    crr_norm_name = _strip_accents_upper(c["name"])

                    career_id = (
                        career_by_code.get(crr_code)
                        or career_by_code.get(_norm_code(crr_code))
                        or career_by_norm_name.get(crr_norm_name)
                    )
                    if career_id is None:
                        cur.execute(
                            """
                            INSERT INTO official.careers (institution_id, career_code, name)
                            VALUES (%s, %s, %s)
                            ON CONFLICT (institution_id, career_code) DO UPDATE SET name = EXCLUDED.name
                            RETURNING id
                            """,
                            (inst_id, crr_code, crr_name),
                        )
                        career_id = cur.fetchone()[0]
                        career_by_code[crr_code] = career_id
                        career_by_code[_norm_code(crr_code)] = career_id
                        career_by_norm_name[crr_norm_name] = career_id
                        stats["careers_added"] += 1

                    for p in c["plans"]:
                        p_code = p["plan_code"].strip()
                        p_gen = p.get("first_gen", "").strip()
                        p_mod = p.get("modality")
                        p_label = f"{crr_name} (plan {p_gen})" if p_gen else _title_es(p["name"])

                        existing_plan = (
                            plan_by_code.get(p_code) or plan_by_code.get(_norm_code(p_code))
                        )
                        if existing_plan is None:
                            # Only create study plans if they match at least one subject in our DB
                            matched_any = False
                            for sub in p["subjects"]:
                                sc = sub["subject_code"]
                                if sc in subj_by_code or _norm_code(sc) in subj_by_code:
                                    matched_any = True
                                    break
                            if not matched_any:
                                continue
                            cur.execute(
                                """
                                INSERT INTO official.study_plans (institution_id, career_id, plan_code, name, modality)
                                VALUES (%s, %s, %s, %s, %s)
                                ON CONFLICT (institution_id, plan_code) DO UPDATE
                                  SET career_id = COALESCE(official.study_plans.career_id, EXCLUDED.career_id),
                                      name = COALESCE(NULLIF(official.study_plans.name, ''), EXCLUDED.name),
                                      modality = COALESCE(official.study_plans.modality, EXCLUDED.modality)
                                RETURNING id
                                """,
                                (inst_id, career_id, p_code, p_label, p_mod),
                            )
                            plan_id = cur.fetchone()[0]
                            plan_by_code[p_code] = (plan_id, career_id, p_label, p_mod)
                            plan_by_code[_norm_code(p_code)] = (plan_id, career_id, p_label, p_mod)
                            stats["plans_added"] += 1
                        else:
                            plan_id, cur_cid, cur_name, cur_mod = existing_plan
                            new_cid = cur_cid if cur_cid is not None else career_id
                            new_name = cur_name if (cur_name and cur_name.strip()) else p_label
                            new_mod = cur_mod if cur_mod else p_mod
                            if (new_cid, new_name, new_mod) != (cur_cid, cur_name, cur_mod):
                                cur.execute(
                                    """
                                    UPDATE official.study_plans
                                    SET career_id = %s, name = %s, modality = %s
                                    WHERE id = %s
                                    """,
                                    (new_cid, new_name, new_mod, plan_id),
                                )
                                plan_by_code[p_code] = (plan_id, new_cid, new_name, new_mod)
                                plan_by_code[_norm_code(p_code)] = (plan_id, new_cid, new_name, new_mod)
                                stats["plans_updated"] += 1

                        for sub in p["subjects"]:
                            sc = sub["subject_code"]
                            sid = subj_by_code.get(sc) or subj_by_code.get(_norm_code(sc))
                            if sid is None:
                                norm_n = _strip_accents_upper(sub["name"])
                                matches = subj_by_name.get(norm_n)
                                if matches and len(matches) == 1:
                                    sid = matches[0]
                            if sid is None:
                                continue

                            sem = sub.get("semester_number")
                            if isinstance(sem, int) and 1 <= sem <= 14:
                                sem_votes.setdefault(sid, []).append(sem)

                            for oid, _cur_sem in offs_by_subj.get(sid, []):
                                links_to_add.add((oid, plan_id, career_id))

                # Update semester_number ONLY where currently NULL (uses minimum/earliest semester vote)
                sem_updates: list[tuple[int, int, int]] = []
                for sid, votes in sem_votes.items():
                    best_sem = min(votes)
                    for oid, cur_sem in offs_by_subj.get(sid, []):
                        if cur_sem is None:
                            sem_updates.append((best_sem, oid, inst_id))

                if sem_updates:
                    cur.executemany(
                        """
                        UPDATE official.course_offerings
                        SET semester_number = %s
                        WHERE id = %s AND institution_id = %s AND semester_number IS NULL
                        """,
                        sem_updates,
                    )
                    stats["sem_updated"] = len(sem_updates)

                # Insert missing offering_plans links (non-destructive)
                if links_to_add:
                    # Only bulk-insert links for faculties that lacked complete links or for career/plan enrichment
                    cur.executemany(
                        """
                        INSERT INTO official.offering_plans (offering_id, plan_id, career_id)
                        VALUES (%s, %s, %s)
                        ON CONFLICT DO NOTHING
                        """,
                        list(links_to_add),
                    )
                    stats["links_added"] = len(links_to_add)

                print(f"[{slug}] DB enrichment stats: {stats}")
        conn.commit()


def main() -> int:
    load_dotenv(".env")
    dsn = os.environ["DATABASE_URL"]
    data = scrape_all(use_cache=True)
    ingest_into_db(data, dsn)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
