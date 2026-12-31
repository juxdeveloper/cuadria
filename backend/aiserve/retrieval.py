"""Read-only Hybrid Retrieval for Cuadrix: Exact SQL + pg_trgm (GIN) + pgvector(1024) HNSW + RRF."""

from __future__ import annotations

from collections import OrderedDict
import logging
import os
from pathlib import Path
import time
from typing import Any

from dotenv import load_dotenv
import httpx
import psycopg

from aiserve.config import PROJECT_ROOT

logger = logging.getLogger(__name__)

EMBEDDING_MODEL = os.getenv("RAGDATA_EMBEDDING_MODEL", "@cf/qwen/qwen3-embedding-0.6b")
EMBEDDING_DIM = 1024
_QUERY_VEC_CACHE: OrderedDict[str, tuple[float, list[float]]] = OrderedDict()
_QUERY_CACHE_TTL = 300.0
_QUERY_CACHE_MAX = 512
_ENV_LOADED = False
_HTTP_CLIENT: httpx.Client | None = None


def _ensure_env() -> None:
    global _ENV_LOADED
    if not _ENV_LOADED:
        load_dotenv(PROJECT_ROOT / ".env")
        load_dotenv(Path.home() / ".bifrost" / ".env")
        _ENV_LOADED = True


def _get_http_client() -> httpx.Client:
    global _HTTP_CLIENT
    if _HTTP_CLIENT is None or _HTTP_CLIENT.is_closed:
        _HTTP_CLIENT = httpx.Client(timeout=3.0)
    return _HTTP_CLIENT


def _vector_literal(vec: list[float]) -> str:
    return "[" + ",".join(f"{x:.6f}" for x in vec) + "]"


def embed_query(text: str) -> list[float] | None:
    """Compute (or LRU-cache) query embedding via Cloudflare Workers AI."""
    q = text.strip()
    if not q:
        return None
    key = q.lower()
    now = time.monotonic()
    hit = _QUERY_VEC_CACHE.get(key)
    if hit and (now - hit[0]) < _QUERY_CACHE_TTL:
        _QUERY_VEC_CACHE.move_to_end(key)
        return hit[1]

    _ensure_env()
    cf_key = (os.getenv("CLOUDFLARE_API_KEY") or "").strip()
    cf_acct = (os.getenv("CLOUDFLARE_ACCOUNT_ID") or "").strip()
    if not cf_key or not cf_acct:
        return None

    try:
        url = f"https://api.cloudflare.com/client/v4/accounts/{cf_acct}/ai/run/{EMBEDDING_MODEL}"
        resp = _get_http_client().post(
            url,
            headers={"Authorization": f"Bearer {cf_key}", "Content-Type": "application/json"},
            json={"text": [q[:1200]]},
            timeout=3.0,
        )
        if resp.status_code != 200:
            return None
        data = (resp.json().get("result") or {}).get("data") or []
        emb = data[0] if data else None
        if isinstance(emb, list) and len(emb) == EMBEDDING_DIM:
            _QUERY_VEC_CACHE[key] = (now, emb)
            _QUERY_VEC_CACHE.move_to_end(key)
            while len(_QUERY_VEC_CACHE) > _QUERY_CACHE_MAX:
                _QUERY_VEC_CACHE.popitem(last=False)
            return emb
    except Exception:
        pass
    return None


def hybrid_vector_search(
    conn: psycopg.Connection,
    query: str,
    school_slug: str | None = None,
    limit: int = 5,
    source_types: list[str] | None = None,
    query_vector: list[float] | None = None,
    score_out: list[float] | None = None,
) -> list[tuple[str, str]]:
    """Return top `(source_type, content)` rows fused with RRF across pgvector + pg_trgm."""
    vec_ranks: dict[tuple[str, str], tuple[int, str]] = {}
    txt_ranks: dict[tuple[str, str], tuple[int, str]] = {}

    with conn.cursor() as cur:
        inst_id: int | None = None
        if school_slug:
            cur.execute("SELECT id FROM official.institutions WHERE slug = %s LIMIT 1", (school_slug,))
            row = cur.fetchone()
            inst_id = row[0] if row else None

        # Multi-faculty safe institution filter: match either primary institution_id,
        # global docs (app_manual has institution_id IS NULL), or metadata->'slugs' JSON array.
        def _append_scope_filters(where_list: list[str], param_list: list[Any]) -> None:
            if school_slug and inst_id is not None:
                where_list.append(
                    "(institution_id = %s OR institution_id IS NULL OR (metadata ? 'slugs' AND metadata->'slugs' ? %s))"
                )
                param_list.extend([inst_id, str(school_slug)])
            elif school_slug:
                where_list.append("(institution_id IS NULL OR (metadata ? 'slugs' AND metadata->'slugs' ? %s))")
                param_list.append(str(school_slug))
            if source_types:
                where_list.append("source_type = ANY(%s)")
                param_list.append(source_types)

        # 1. pgvector HNSW search (uses precomputed query_vector when parallelized)
        q_vec = query_vector if query_vector is not None else embed_query(query)
        if q_vec is not None:
            vec_lit = _vector_literal(q_vec)
            where_v = ["embedding IS NOT NULL"]
            params_v: list[Any] = []
            _append_scope_filters(where_v, params_v)
            params_v.extend([vec_lit, limit * 2])
            cur.execute(
                f"""
                SELECT source_type, source_id, content
                FROM ai.rag_documents
                WHERE {' AND '.join(where_v)}
                ORDER BY embedding <=> %s::vector
                LIMIT %s
                """,
                params_v,
            )
            for rank, (st, sid, content) in enumerate(cur.fetchall(), start=1):
                vec_ranks[(st, sid)] = (rank, content)

        # 2. GIN-indexed pg_trgm similarity search (fast, accent-insensitive friendly)
        where_t = ["content %% %s"]
        params_t: list[Any] = [query]
        _append_scope_filters(where_t, params_t)
        params_t.extend([query, limit * 2])
        cur.execute("SET LOCAL pg_trgm.similarity_threshold = 0.08")
        cur.execute(
            f"""
            SELECT source_type, source_id, content
            FROM ai.rag_documents
            WHERE {' AND '.join(where_t)}
            ORDER BY similarity(content, %s) DESC
            LIMIT %s
            """,
            params_t,
        )
        for rank, (st, sid, content) in enumerate(cur.fetchall(), start=1):
            txt_ranks[(st, sid)] = (rank, content)

    # Reciprocal Rank Fusion (k = 60)
    fused: dict[tuple[str, str], tuple[float, str]] = {}
    all_keys = set(vec_ranks.keys()) | set(txt_ranks.keys())
    for k in all_keys:
        score = 0.0
        content = ""
        if k in vec_ranks:
            score += 1.0 / (60.0 + vec_ranks[k][0])
            content = vec_ranks[k][1]
        if k in txt_ranks:
            score += 1.0 / (60.0 + txt_ranks[k][0])
            content = content or txt_ranks[k][1]
        fused[k] = (score, content)

    ordered = sorted(fused.items(), key=lambda kv: kv[1][0], reverse=True)
    if score_out is not None and ordered:
        score_out.append(float(ordered[0][1][0]))
    return [(k[0], v[1]) for k, v in ordered[:limit]]
