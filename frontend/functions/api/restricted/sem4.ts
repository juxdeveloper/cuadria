/**
 * Cloudflare Pages Function: GET /api/restricted/sem4
 *
 * Server-side impenetrable whitelist gate for FI Ingeniería en Computación
 * (Plan 2023, 4° semestre).
 *
 * - Verifies Google ID token cryptographically via Google tokeninfo.
 * - Strictly checks `email ∈ SEM4_WHITELIST_EMAILS` (includes juxdeveloper@gmail.com).
 * - Fetches the AES-256-GCM encrypted bundle from Firestore `restricted/fi_comp_2023_sem4`
 *   (NEVER stored in public static assets!) and returns it with the dedicated
 *   `CUADRIA_SEM4_KEY` ONLY to whitelisted users.
 * - Non-whitelisted callers always receive HTTP 403 with zero data.
 */

interface Env {
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
  GOOGLE_CLIENT_ID?: string;
  VITE_GOOGLE_CLIENT_ID?: string;
  CUADRIA_SEM4_KEY?: string;
  SEM4_WHITELIST_EMAILS?: string;
}

interface PagesContext {
  request: Request;
  env: Env;
}

interface GoogleTokenInfo {
  iss?: string;
  aud?: string;
  exp?: string;
  sub?: string;
  email?: string;
  email_verified?: string | boolean;
}

interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

const DEFAULT_WHITELIST = ['juxdeveloper@gmail.com'];
const VALID_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);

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

function isWhitelisted(email: string, envList?: string): boolean {
  const norm = email.trim().toLowerCase();
  const extras = (envList ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...DEFAULT_WHITELIST, ...extras]).has(norm);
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
  const form = new URLSearchParams();
  form.set('grant_type', 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  form.set('assertion', `${unsigned}.${toBase64Url(sig)}`);

  const res = await fetch(tokenUri, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`SA token exchange failed (${res.status})`);
  const data = (await res.json()) as { access_token: string; expires_in?: number };
  cachedSaToken = {
    token: data.access_token,
    expMs: now + (data.expires_in ?? 3600) * 1000,
  };
  return cachedSaToken.token;
}

export async function onRequestGet(context: PagesContext): Promise<Response> {
  const { request, env } = context;

  const authHeader = request.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return jsonResponse({ error: 'Unauthorized: missing Google ID token' }, 401);
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    return jsonResponse({ error: 'Unauthorized: empty Google ID token' }, 401);
  }

  const expectedCid = (env.GOOGLE_CLIENT_ID ?? env.VITE_GOOGLE_CLIENT_ID ?? '').trim();
  const verifyRes = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
  );
  if (!verifyRes.ok) {
    return jsonResponse({ error: 'Unauthorized: invalid Google ID token' }, 401);
  }
  const claims = (await verifyRes.json()) as GoogleTokenInfo;
  if (
    !claims.sub ||
    !claims.email ||
    !claims.iss ||
    !VALID_ISSUERS.has(claims.iss) ||
    (expectedCid && claims.aud !== expectedCid) ||
    (claims.email_verified !== true && claims.email_verified !== 'true') ||
    Number(claims.exp ?? '0') * 1000 <= Date.now()
  ) {
    return jsonResponse({ error: 'Unauthorized: invalid or expired Google ID token' }, 401);
  }

  if (!isWhitelisted(claims.email, env.SEM4_WHITELIST_EMAILS)) {
    return jsonResponse({ error: 'Forbidden: invite-only whitelist' }, 403);
  }

  if (!env.FIREBASE_PROJECT_ID || !env.FIREBASE_SERVICE_ACCOUNT_JSON || !env.CUADRIA_SEM4_KEY) {
    return jsonResponse({ error: 'Restricted bundle not configured' }, 503);
  }

  try {
    const accessToken = await getFirestoreAccessToken(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      env.FIREBASE_PROJECT_ID
    )}/databases/(default)/documents/restricted/fi_comp_2023_sem4`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      return jsonResponse({ error: `Bundle fetch failed (${res.status})` }, 502);
    }
    const doc = (await res.json()) as { fields?: { enc?: { stringValue?: string } } };
    const encRaw = doc.fields?.enc?.stringValue;
    if (!encRaw) {
      return jsonResponse({ error: 'Bundle missing in Firestore' }, 404);
    }
    const envelope = JSON.parse(encRaw) as { alg: string; kid: string; iv: string; ct: string };
    return jsonResponse(
      {
        alg: envelope.alg ?? 'AES-256-GCM',
        kid: envelope.kid,
        key_b64: env.CUADRIA_SEM4_KEY,
        envelope,
      },
      200
    );
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : 'Server error' },
      502
    );
  }
}
