"""Split FI Ingeniería en Computación (Plan 2023) 4th semester into a separate
server-gated AES-256-GCM encrypted bundle.

- Backs up original full `frontend/data/fingenieria/{warm,cold}` to `.cdata/fingenieria_full_backup/`.
- Strips the 6 restricted subjects, their offerings, and exclusive instructors from
  the public `frontend/data/fingenieria` files (`official.json`, `private.json.enc`, `ai.json.enc`).
- Writes the restricted bundle encrypted with a dedicated `CUADRIA_SEM4_KEY` to
  `.cdata/restricted/fi_comp_2023_sem4.enc` (NEVER inside public `web/dist/`).

Usage:
    .venv/bin/python -m chronos_export.split_sem4
"""

from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import shutil
from typing import Any

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from chronos_export.crypto import key_id_for, load_or_create_data_key

PROJECT_ROOT = Path(__file__).resolve().parent.parent
FI_DIR = PROJECT_ROOT / "frontend" / "data" / "fingenieria"
BACKUP_DIR = PROJECT_ROOT / ".cdata" / "fingenieria_full_backup"
RESTRICTED_DIR = PROJECT_ROOT / ".cdata" / "restricted"
SEM4_KEY_PATH = PROJECT_ROOT / ".cdata" / "sem4_key"
SEM4_BUNDLE_PATH = RESTRICTED_DIR / "fi_comp_2023_sem4.enc"

RESTRICTED_SUBJECT_IDS = {1305, 1802, 1819, 1847, 1859, 1996}


def load_or_create_sem4_key() -> bytes:
    if SEM4_KEY_PATH.exists():
        raw = base64.b64decode(SEM4_KEY_PATH.read_text(encoding="utf-8").strip())
        if len(raw) == 32:
            return raw
    key = os.urandom(32)
    SEM4_KEY_PATH.parent.mkdir(parents=True, exist_ok=True)
    SEM4_KEY_PATH.write_text(base64.b64encode(key).decode("ascii") + "\n", encoding="utf-8")
    os.chmod(SEM4_KEY_PATH, 0o600)
    return key


def decrypt_env(path: Path, key: bytes) -> dict[str, Any]:
    env = json.loads(path.read_text(encoding="utf-8"))
    iv = base64.b64decode(env["iv"])
    ct = base64.b64decode(env["ct"])
    plain = AESGCM(key).decrypt(iv, ct, None)
    return json.loads(plain.decode("utf-8"))


def encrypt_env(payload: dict[str, Any], key: bytes, alg: str = "AES-256-GCM") -> dict[str, Any]:
    iv = os.urandom(12)
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ct = AESGCM(key).encrypt(iv, raw, None)
    return {
        "alg": alg,
        "kid": key_id_for(key),
        "iv": base64.b64encode(iv).decode("ascii"),
        "ct": base64.b64encode(ct).decode("ascii"),
    }


def main() -> int:
    data_key = load_or_create_data_key(create_if_missing=False)
    sem4_key = load_or_create_sem4_key()

    # 1. One-time backup of full original fingenieria export (idempotent source)
    if not (BACKUP_DIR / "warm" / "official.json").exists():
        (BACKUP_DIR / "warm").mkdir(parents=True, exist_ok=True)
        (BACKUP_DIR / "cold").mkdir(parents=True, exist_ok=True)
        shutil.copy2(FI_DIR / "warm" / "official.json", BACKUP_DIR / "warm" / "official.json")
        shutil.copy2(FI_DIR / "warm" / "private.json.enc", BACKUP_DIR / "warm" / "private.json.enc")
        shutil.copy2(FI_DIR / "cold" / "ai.json.enc", BACKUP_DIR / "cold" / "ai.json.enc")
        os.chmod(BACKUP_DIR, 0o700)
        print(f"Backed up full fingenieria export to {BACKUP_DIR}")

    official = json.loads((BACKUP_DIR / "warm" / "official.json").read_text(encoding="utf-8"))
    private = decrypt_env(BACKUP_DIR / "warm" / "private.json.enc", data_key)
    ai = decrypt_env(BACKUP_DIR / "cold" / "ai.json.enc", data_key)

    # 2. Partition subjects & offerings
    pub_subjects = []
    sem4_subjects = []
    for s in official["subjects"]:
        if int(s["id"]) in RESTRICTED_SUBJECT_IDS:
            sem4_subjects.append(s)
        else:
            pub_subjects.append(s)

    pub_offerings = []
    sem4_offerings = []
    pub_inst_ids: set[int] = set()
    sem4_inst_ids: set[int] = set()

    for o in official["offerings"]:
        is_sem4 = int(o["subject_id"]) in RESTRICTED_SUBJECT_IDS
        if is_sem4:
            sem4_offerings.append(o)
        else:
            pub_offerings.append(o)
        for inst in o.get("instructors") or []:
            iid = inst.get("instructor_id")
            if iid is not None:
                (sem4_inst_ids if is_sem4 else pub_inst_ids).add(int(iid))
        for sb in o.get("schedule_blocks") or []:
            iid = sb.get("instructor_id")
            if iid is not None:
                (sem4_inst_ids if is_sem4 else pub_inst_ids).add(int(iid))

    # Instructors in public bundle: ONLY those who teach at least 1 non-restricted offering
    # (or have no offerings at all? Safer: exclude anyone who teaches ONLY restricted subjects!)
    sem4_only_inst_ids = sem4_inst_ids - pub_inst_ids
    pub_inst_str = {str(i) for i in pub_inst_ids}
    sem4_inst_str = {str(i) for i in sem4_inst_ids}

    pub_instructors = [i for i in official["instructors"] if int(i["id"]) not in sem4_only_inst_ids]
    sem4_instructors = [i for i in official["instructors"] if int(i["id"]) in sem4_inst_ids]

    # 3. Partition private & ai dicts
    def filter_dict(src: dict[str, Any], keep_keys: set[str]) -> dict[str, Any]:
        return {k: v for k, v in src.items() if str(k) in keep_keys}

    pub_keep_str = {str(i["id"]) for i in pub_instructors}

    pub_official = {
        **official,
        "subjects": pub_subjects,
        "instructors": pub_instructors,
        "offerings": pub_offerings,
    }
    pub_private = {
        **private,
        "scoring_by_instructor_id": filter_dict(private["scoring_by_instructor_id"], pub_keep_str),
        "mp_by_instructor_id": filter_dict(private["mp_by_instructor_id"], pub_keep_str),
        "cedulas_by_instructor_id": filter_dict(private["cedulas_by_instructor_id"], pub_keep_str),
    }
    pub_ai = {
        **ai,
        "ai_by_instructor_id": filter_dict(ai["ai_by_instructor_id"], pub_keep_str),
    }

    sem4_bundle = {
        "bundle_id": "fi_comp_2023_sem4",
        "school_slug": "fingenieria",
        "restricted_subject_ids": sorted(RESTRICTED_SUBJECT_IDS),
        "subjects": sem4_subjects,
        "instructors": sem4_instructors,
        "offerings": sem4_offerings,
        "scoring_by_instructor_id": filter_dict(private["scoring_by_instructor_id"], sem4_inst_str),
        "mp_by_instructor_id": filter_dict(private["mp_by_instructor_id"], sem4_inst_str),
        "cedulas_by_instructor_id": filter_dict(private["cedulas_by_instructor_id"], sem4_inst_str),
        "ai_by_instructor_id": filter_dict(ai["ai_by_instructor_id"], sem4_inst_str),
    }

    # 4. Write clean public files
    (FI_DIR / "warm" / "official.json").write_text(
        json.dumps(pub_official, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    (FI_DIR / "warm" / "private.json.enc").write_text(
        json.dumps(encrypt_env(pub_private, data_key), separators=(",", ":")),
        encoding="utf-8",
    )
    (FI_DIR / "cold" / "ai.json.enc").write_text(
        json.dumps(encrypt_env(pub_ai, data_key), separators=(",", ":")),
        encoding="utf-8",
    )

    # 5. Write server-gated restricted encrypted bundle (outside public static dir!)
    RESTRICTED_DIR.mkdir(parents=True, exist_ok=True)
    enc_sem4 = encrypt_env(sem4_bundle, sem4_key)
    SEM4_BUNDLE_PATH.write_text(json.dumps(enc_sem4, separators=(",", ":")), encoding="utf-8")
    os.chmod(SEM4_BUNDLE_PATH, 0o600)

    print("PUBLIC fingenieria:")
    print(f"  subjects:    {len(official['subjects'])} -> {len(pub_subjects)} (removed {len(sem4_subjects)})")
    print(f"  offerings:   {len(official['offerings'])} -> {len(pub_offerings)} (removed {len(sem4_offerings)})")
    print(f"  instructors: {len(official['instructors'])} -> {len(pub_instructors)} (removed {len(sem4_only_inst_ids)} exclusive)")
    print(f"RESTRICTED bundle: {SEM4_BUNDLE_PATH} ({SEM4_BUNDLE_PATH.stat().st_size:,} bytes, kid={enc_sem4['kid']})")
    print(f"  subjects={len(sem4_subjects)}, offerings={len(sem4_offerings)}, instructors={len(sem4_instructors)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
