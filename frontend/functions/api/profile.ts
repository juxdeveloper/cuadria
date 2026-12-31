/**
 * Cloudflare Pages Function: /api/profile
 *
 * Stores and retrieves the ultra-compressed user profile (`v1.<deflate+base64url>`,
 * up to 64 KB) in Firebase Firestore (Spark free tier: 20k writes/day, 50k reads/day,
 * 1 GB storage), keyed strictly by the verified Google `sub` claim.
 *
 * Concurrency guarantee (Industry-standard Optimistic Concurrency Control / CAS):
 * - GET returns Firestore's native server-assigned `updateTime` as an atomic version token.
 * - PUT accepts optional `ifUpdateTime` and enforces `currentDocument.updateTime` in Firestore.
 * - If another device modified the document concurrently, Firestore rejects the write atomically;
 *   we return HTTP 409 Conflict with the latest `{ blob, updatedAt, updateTime }` so the client
 *   performs a deterministic union merge and retries. Zero lost updates.
 */

import { authenticateRequest, withSessionCookie } from './_googleAuth';

interface Env {
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
  GOOGLE_CLIENT_ID?: string;
  VITE_GOOGLE_CLIENT_ID?: string;
  CUADRIA_SESSION_SECRET?: string;
  CUADRIA_DATA_KEY?: string;
  CUADRIX_TUNNEL_SECRET?: string;
}

interface PagesContext {
  request: Request;
  env: Env;
}

interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

interface FirestoreDoc {
  updateTime?: string;
  fields?: {
    blob?: { stringValue?: string };
    updatedAt?: { integerValue?: string };
  };
}

const MAX_BLOB_LEN = 65_536; // 64 KB hard cap (well inside Firestore 1 MiB doc limit)
const COLLECTION = 'profiles';

let cachedSaToken: { token: string; expMs: number } | null = null;

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}

function toBase64Url(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function getFirestoreAccessToken(saJson: string): Promise<string> {
  const now = Date.now();
  if (cachedSaToken && cachedSaToken.expMs - 60_000 > now) {
    return cachedSaToken.token;
  }

  const sa = JSON.parse(saJson) as ServiceAccount;
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const iat = Math.floor(now / 1000);
  const exp = iat + 3600;

  const header = toBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = toBase64Url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: tokenUri,
      iat,
      exp,
    })
  );
  const unsigned = `${header}.${claim}`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, new TextEncoder().encode(unsigned))
  );
  const assertion = `${unsigned}.${toBase64Url(sig)}`;

  const form = new URLSearchParams();
  form.set('grant_type', 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  form.set('assertion', assertion);

  const res = await fetch(tokenUri, { method: 'POST', body: form });
  if (!res.ok) {
    throw new Error(`SA token exchange failed (${res.status})`);
  }
  const data = (await res.json()) as { access_token: string; expires_in?: number };
  cachedSaToken = {
    token: data.access_token,
    expMs: now + (data.expires_in ?? 3600) * 1000,
  };
  return cachedSaToken.token;
}

function docUrl(projectId: string, sub: string): string {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/(default)/documents/${COLLECTION}/u_${encodeURIComponent(sub)}`;
}

async function readProfileDoc(
  projectId: string,
  sub: string,
  accessToken: string
): Promise<{ blob: string | null; updatedAt: number; updateTime: string | null }> {
  const res = await fetch(docUrl(projectId, sub), {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 404) {
    return { blob: null, updatedAt: 0, updateTime: null };
  }
  if (!res.ok) {
    throw new Error(`Firestore read failed (${res.status})`);
  }
  const doc = (await res.json()) as FirestoreDoc;
  return {
    blob: doc.fields?.blob?.stringValue ?? null,
    updatedAt: Number(doc.fields?.updatedAt?.integerValue ?? '0'),
    updateTime: doc.updateTime ?? null,
  };
}

export async function onRequestGet(context: PagesContext): Promise<Response> {
  const { request, env } = context;
  if (!env.FIREBASE_PROJECT_ID || !env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return jsonResponse({ error: 'Firestore not configured' }, 503);
  }
  const auth = await authenticateRequest(request, env);
  if (!auth) return jsonResponse({ error: 'Unauthorized', code: 'SESSION_EXPIRED' }, 401);
  const sub = auth.claims.sub;

  try {
    const accessToken = await getFirestoreAccessToken(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    const { blob, updatedAt, updateTime } = await readProfileDoc(
      env.FIREBASE_PROJECT_ID,
      sub,
      accessToken
    );
    return withSessionCookie(
      jsonResponse({ blob, updatedAt, updateTime, bytes: blob ? blob.length : 0 }, 200),
      auth.setCookieHeader
    );
  } catch (err) {
    return withSessionCookie(
      jsonResponse({ error: err instanceof Error ? err.message : 'Firestore error' }, 502),
      auth.setCookieHeader
    );
  }
}

export async function onRequestPut(context: PagesContext): Promise<Response> {
  const { request, env } = context;
  if (!env.FIREBASE_PROJECT_ID || !env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return jsonResponse({ error: 'Firestore not configured' }, 503);
  }
  const auth = await authenticateRequest(request, env);
  if (!auth) return jsonResponse({ error: 'Unauthorized', code: 'SESSION_EXPIRED' }, 401);
  const sub = auth.claims.sub;

  let body: { blob?: unknown; updatedAt?: unknown; ifUpdateTime?: unknown };
  try {
    body = (await request.json()) as { blob?: unknown; updatedAt?: unknown; ifUpdateTime?: unknown };
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }
  if (typeof body.blob !== 'string' || !body.blob.startsWith('v1.')) {
    return jsonResponse({ error: 'Invalid compressed profile blob' }, 400);
  }
  if (body.blob.length > MAX_BLOB_LEN) {
    return jsonResponse({ error: 'Profile payload too large' }, 413);
  }

  const updatedAt =
    typeof body.updatedAt === 'number' && Number.isFinite(body.updatedAt)
      ? Math.round(body.updatedAt)
      : Date.now();
  const ifUpdateTime =
    typeof body.ifUpdateTime === 'string' && body.ifUpdateTime.trim().length > 0
      ? body.ifUpdateTime.trim()
      : null;

  try {
    const accessToken = await getFirestoreAccessToken(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    const params = new URLSearchParams();
    params.append('updateMask.fieldPaths', 'blob');
    params.append('updateMask.fieldPaths', 'updatedAt');
    if (ifUpdateTime) {
      params.append('currentDocument.updateTime', ifUpdateTime);
    }

    const res = await fetch(`${docUrl(env.FIREBASE_PROJECT_ID, sub)}?${params.toString()}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fields: {
          blob: { stringValue: body.blob },
          updatedAt: { integerValue: String(updatedAt) },
        },
      }),
    });

    if (res.status === 400 || res.status === 409) {
      const errText = await res.text().catch(() => '');
      if (errText.includes('FAILED_PRECONDITION') || res.status === 409) {
        const latest = await readProfileDoc(env.FIREBASE_PROJECT_ID, sub, accessToken);
        return withSessionCookie(
          jsonResponse(
            {
              conflict: true,
              blob: latest.blob,
              updatedAt: latest.updatedAt,
              updateTime: latest.updateTime,
            },
            409
          ),
          auth.setCookieHeader
        );
      }
      return withSessionCookie(
        jsonResponse({ error: `Firestore bad request (${res.status})` }, 400),
        auth.setCookieHeader
      );
    }
    if (!res.ok) {
      return withSessionCookie(
        jsonResponse({ error: `Firestore write failed (${res.status})` }, 502),
        auth.setCookieHeader
      );
    }
    const saved = (await res.json()) as FirestoreDoc;
    return withSessionCookie(
      jsonResponse(
        {
          ok: true,
          updatedAt,
          updateTime: saved.updateTime ?? null,
          bytes: body.blob.length,
        },
        200
      ),
      auth.setCookieHeader
    );
  } catch (err) {
    return withSessionCookie(
      jsonResponse({ error: err instanceof Error ? err.message : 'Firestore error' }, 502),
      auth.setCookieHeader
    );
  }
}
