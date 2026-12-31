"""Security & integrity tests for tiered public + AES-256-GCM encrypted exports."""

from __future__ import annotations

import base64
import json
from pathlib import Path

from cryptography.exceptions import InvalidTag
import pytest

from chronos_export.crypto import (
    decrypt_envelope,
    encrypt_bytes,
    key_id_for,
    load_or_create_data_key,
)

DATA_DIR = Path(__file__).resolve().parent.parent / "frontend" / "data"
FORBIDDEN_PUBLIC_KEYS = {
    "real_score",
    "rating_count",
    "rating_mean",
    "rating_m2",
    "mp_by_instructor_id",
    "mp_profile",
    "cedulas",
    "cedulas_by_instructor_id",
    "ai_by_instructor_id",
    "advantages",
    "disadvantages",
    "email",
    "raw_schedule",
    "raw_payload",
    "text_review",
}
FORBIDDEN_ENC_PLAINTEXT_TOKENS = (
    '"scoring_by_instructor_id"',
    '"mp_by_instructor_id"',
    '"ai_by_instructor_id"',
    '"advantages"',
    '"disadvantages"',
    '"real_score"',
    '"raw_schedule"',
    '"email"',
)


def _walk_keys(obj: object) -> set[str]:
    found: set[str] = set()
    if isinstance(obj, dict):
        for k, v in obj.items():
            found.add(str(k))
            found |= _walk_keys(v)
    elif isinstance(obj, list):
        for item in obj:
            found |= _walk_keys(item)
    return found


def test_aes_gcm_roundtrip_and_wrong_key() -> None:
    key = b"\x01" * 32
    wrong_key = b"\x02" * 32
    pt = b'{"secret":"cuadria-test"}'

    env1 = encrypt_bytes(pt, key)
    env2 = encrypt_bytes(pt, key)
    assert env1["alg"] == "AES-256-GCM"
    assert env1["iv"] != env2["iv"]
    assert env1["kid"] == key_id_for(key)
    assert decrypt_envelope(env1, key) == pt

    with pytest.raises(InvalidTag):
        decrypt_envelope(env1, wrong_key)


def test_exported_manifest_and_zero_leaks() -> None:
    manifest_path = DATA_DIR / "schools.json"
    assert manifest_path.exists(), "Run `python -m chronos_export` first"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert manifest["schema_version"] == 3
    assert len(manifest["schools"]) >= 7

    key = load_or_create_data_key(create_if_missing=False)
    key_b64 = base64.b64encode(key).decode("ascii")

    # Ensure DEK never exists inside frontend/
    frontend_dir = DATA_DIR.parent
    for path in frontend_dir.rglob("*"):
        if path.is_file():
            raw = path.read_text(encoding="utf-8")
            assert key_b64 not in raw, f"Data key leaked into {path}!"

    for school in manifest["schools"]:
        slug = school["slug"]

        # Public official.json: zero forbidden fields
        pub_path = DATA_DIR / slug / "warm" / "official.json"
        pub_obj = json.loads(pub_path.read_text(encoding="utf-8"))
        leaked = _walk_keys(pub_obj) & FORBIDDEN_PUBLIC_KEYS
        assert not leaked, f"Leaked private keys in {pub_path}: {leaked}"

        # Public hot/quota.json: only when realtime supported
        hot_path = DATA_DIR / slug / "hot" / "quota.json"
        if school["quota_realtime_supported"]:
            assert hot_path.exists()
            hot_obj = json.loads(hot_path.read_text(encoding="utf-8"))
            assert not (_walk_keys(hot_obj) & FORBIDDEN_PUBLIC_KEYS)
        else:
            assert not hot_path.exists()

        # Legacy monolithic encrypted files must not exist
        assert not (DATA_DIR / slug / "warm" / "private.json.enc").exists()
        assert not (DATA_DIR / slug / "cold" / "ai.json.enc").exists()

        # 128 encrypted insight buckets: valid envelope, zero plaintext leakage
        insights_dir = DATA_DIR / slug / "insights"
        bucket_files = sorted(insights_dir.glob("b_*.json.enc"))
        assert len(bucket_files) == 128, f"Expected 128 insight buckets in {insights_dir}, got {len(bucket_files)}"
        total_scoring = 0
        total_ai = 0
        for enc_path in bucket_files:
            raw = enc_path.read_text(encoding="utf-8")
            for tok in FORBIDDEN_ENC_PLAINTEXT_TOKENS:
                assert tok not in raw, f"Plaintext token {tok} found in {enc_path}"
            env = json.loads(raw)
            assert set(env.keys()) == {"v", "alg", "kid", "iv", "ct"}
            assert env["alg"] == "AES-256-GCM"
            assert env["kid"] == key_id_for(key)

            decrypted = json.loads(decrypt_envelope(env, key).decode("utf-8"))
            scoring = decrypted["scoring_by_instructor_id"]
            total_scoring += len(scoring)
            for s in scoring.values():
                if not s["is_rated"]:
                    assert s["real_score"] is None
                else:
                    assert 0.0 <= s["real_score"] <= 10.0
            total_ai += len(decrypted["ai_by_instructor_id"])
        assert total_scoring == school["counts"]["instructors"]
        assert total_ai == school["counts"]["ai_insights"]
