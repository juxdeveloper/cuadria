"""AES-256-GCM envelope encryption compatible with browser Web Crypto API.

Envelope JSON format:
  {
    "v": 1,
    "alg": "AES-256-GCM",
    "kid": "<first 8 hex chars of SHA-256(key)>",
    "iv": "<base64 of 12-byte random nonce>",
    "ct": "<base64 of ciphertext || 16-byte GCM tag>"
  }

The 256-bit Data Encryption Key (DEK) is stored ONLY server-side in `.env`
under `CUADRIA_DATA_KEY` (base64-encoded 32 bytes). In production it is only
released by an authenticated endpoint verifying the user's Google ID token.
"""

from __future__ import annotations

import base64
import hashlib
import os
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from dotenv import load_dotenv

ENV_KEY_NAME = "CUADRIA_DATA_KEY"
DEFAULT_ENV_PATH = Path(__file__).resolve().parent.parent / ".env"
KEY_BYTES = 32
NONCE_BYTES = 12
ENVELOPE_VERSION = 1


def key_id_for(key: bytes) -> str:
    """Return a short non-secret fingerprint for key rotation & verification."""
    return hashlib.sha256(key).hexdigest()[:8]


def decode_data_key(key_b64: str) -> bytes:
    key = base64.b64decode(key_b64.strip(), validate=True)
    if len(key) != KEY_BYTES:
        raise ValueError(f"{ENV_KEY_NAME} must decode to exactly {KEY_BYTES} bytes, got {len(key)}")
    return key


def load_or_create_data_key(env_path: Path = DEFAULT_ENV_PATH, *, create_if_missing: bool = True) -> bytes:
    """Load CUADRIA_DATA_KEY from environment or .env; optionally generate it."""
    if env_path.exists():
        load_dotenv(env_path, override=False)

    existing = os.getenv(ENV_KEY_NAME)
    if existing:
        return decode_data_key(existing)

    if not create_if_missing:
        raise RuntimeError(f"{ENV_KEY_NAME} is not set in environment or {env_path}")

    new_key = os.urandom(KEY_BYTES)
    new_b64 = base64.b64encode(new_key).decode("ascii")
    line = f"\n{ENV_KEY_NAME}={new_b64}\n"

    env_path.parent.mkdir(parents=True, exist_ok=True)
    if env_path.exists():
        content = env_path.read_text(encoding="utf-8")
        if content and not content.endswith("\n"):
            content += "\n"
        env_path.write_text(content + f"{ENV_KEY_NAME}={new_b64}\n", encoding="utf-8")
    else:
        env_path.write_text(line.lstrip("\n"), encoding="utf-8")
    try:
        os.chmod(env_path, 0o600)
    except OSError:
        pass
    os.environ[ENV_KEY_NAME] = new_b64
    return new_key


def encrypt_bytes(plaintext: bytes, key: bytes) -> dict[str, Any]:
    """Encrypt raw bytes with AES-256-GCM and a fresh 12-byte random nonce."""
    if len(key) != KEY_BYTES:
        raise ValueError(f"Key must be {KEY_BYTES} bytes, got {len(key)}")
    iv = os.urandom(NONCE_BYTES)
    aesgcm = AESGCM(key)
    ct = aesgcm.encrypt(iv, plaintext, None)
    return {
        "v": ENVELOPE_VERSION,
        "alg": "AES-256-GCM",
        "kid": key_id_for(key),
        "iv": base64.b64encode(iv).decode("ascii"),
        "ct": base64.b64encode(ct).decode("ascii"),
    }


def decrypt_envelope(envelope: dict[str, Any], key: bytes) -> bytes:
    """Decrypt an AES-256-GCM envelope dictionary back to raw plaintext bytes."""
    if envelope.get("alg") != "AES-256-GCM":
        raise ValueError(f"Unsupported algorithm: {envelope.get('alg')!r}")
    if len(key) != KEY_BYTES:
        raise ValueError(f"Key must be {KEY_BYTES} bytes, got {len(key)}")
    iv = base64.b64decode(envelope["iv"], validate=True)
    ct = base64.b64decode(envelope["ct"], validate=True)
    aesgcm = AESGCM(key)
    return aesgcm.decrypt(iv, ct, None)
