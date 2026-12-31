/**
 * Fast local Google ID token verification using cached Google JWKS + Web Crypto RS256,
 * plus 30-day sliding HMAC-SHA256 `HttpOnly` session cookies (`cuadria_session`).
 *
 * Why this exists:
 * Google Identity Services ID tokens always expire after 1 hour (3600s). Relying on
 * them directly caused Cuadrix, profile sync, and restricted endpoints to fail with
 * HTTP 401 an hour after login while the PWA remained unlocked.
 *
 * Solution:
 * - On any valid Google ID token (e.g., login or first call after upgrade), the edge
 *   mints a signed 30-day `HttpOnly; SameSite=Lax` cookie (`cuadria_session`) using a
 *   domain-separated HMAC-SHA256 key derived from existing server secrets.
 * - On subsequent requests, `authenticateRequest()` verifies the Google bearer token
 *   if present, and transparently falls back to `cuadria_session` if the bearer token
 *   is missing or expired.
 * - When a valid `cuadria_session` cookie has < 15 days left, it is silently renewed
 *   for another 30 days (sliding expiration), so active users never lose their session.
 */

export interface VerifiedGoogleClaims {
  sub: string;
  email: string;
  name?: string;
  picture?: string;
}

export interface SessionEnv {
  GOOGLE_CLIENT_ID?: string;
  VITE_GOOGLE_CLIENT_ID?: string;
  CUADRIA_SESSION_SECRET?: string;
  CUADRIA_DATA_KEY?: string;
  CUADRIX_TUNNEL_SECRET?: string;
}

export interface AuthResult {
  claims: VerifiedGoogleClaims;
  method: 'google_id_token' | 'session_cookie';
  setCookieHeader: string | null;
}

interface JwkEntry {
  kid: string;
  kty: string;
  n: string;
  e: string;
  alg?: string;
}

interface SessionPayload extends VerifiedGoogleClaims {
  iat: number;
  exp: number;
}

const VALID_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const DEFAULT_JWKS_TTL_MS = 60 * 60 * 1000; // 1 hour

export const SESSION_COOKIE_NAME = 'cuadria_session';
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const SESSION_RENEW_THRESHOLD_SECONDS = 15 * 24 * 60 * 60; // renew when < 15 days remain

let jwksCache: { keys: Map<string, CryptoKey>; expMs: number } | null = null;
let cachedHmac: { secretDigest: string; key: CryptoKey } | null = null;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str: string): Uint8Array<ArrayBuffer> {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function getRawSessionSecret(env: SessionEnv): string {
  return (
    env.CUADRIA_SESSION_SECRET ||
    env.CUADRIA_DATA_KEY ||
    env.CUADRIX_TUNNEL_SECRET ||
    ''
  ).trim();
}

async function getSessionHmacKey(env: SessionEnv): Promise<CryptoKey | null> {
  const raw = getRawSessionSecret(env);
  if (!raw) return null;

  // Domain separation ensures the HMAC signing key is distinct from CUADRIA_DATA_KEY.
  const material = new TextEncoder().encode(`cuadria-session-v1:${raw}`);
  const derived = new Uint8Array(await crypto.subtle.digest('SHA-256', material));
  const fingerprint = bytesToBase64Url(derived.subarray(0, 12));

  if (cachedHmac && cachedHmac.secretDigest === fingerprint) {
    return cachedHmac.key;
  }

  const key = await crypto.subtle.importKey(
    'raw',
    derived,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
  cachedHmac = { secretDigest: fingerprint, key };
  return key;
}

function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    if (trimmed.slice(0, eqIdx).trim() === name) {
      return trimmed.slice(eqIdx + 1).trim() || null;
    }
  }
  return null;
}

function isHttpsRequest(request: Request): boolean {
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return true;
  }
}

export async function mintSessionToken(
  claims: VerifiedGoogleClaims,
  env: SessionEnv
): Promise<string | null> {
  const key = await getSessionHmacKey(env);
  if (!key) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    sub: claims.sub,
    email: claims.email,
    name: claims.name,
    picture: claims.picture,
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
  };
  const encodedPayload = bytesToBase64Url(
    new TextEncoder().encode(JSON.stringify(payload))
  );
  const unsigned = `v1.${encodedPayload}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(unsigned))
  );
  return `${unsigned}.${bytesToBase64Url(sig)}`;
}

export async function verifySessionToken(
  token: string,
  env: SessionEnv
): Promise<SessionPayload | null> {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;

  const key = await getSessionHmacKey(env);
  if (!key) return null;

  try {
    const unsigned = `${parts[0]}.${parts[1]}`;
    const sig = base64UrlToBytes(parts[2]);
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      sig,
      new TextEncoder().encode(unsigned)
    );
    if (!valid) return null;

    const payload = JSON.parse(
      new TextDecoder().decode(base64UrlToBytes(parts[1]))
    ) as Partial<SessionPayload>;
    if (
      typeof payload.sub !== 'string' ||
      !payload.sub ||
      typeof payload.email !== 'string' ||
      !payload.email ||
      typeof payload.exp !== 'number' ||
      typeof payload.iat !== 'number'
    ) {
      return null;
    }
    if (payload.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload as SessionPayload;
  } catch {
    return null;
  }
}

export async function createSessionCookieHeader(
  claims: VerifiedGoogleClaims,
  request: Request,
  env: SessionEnv
): Promise<string | null> {
  const token = await mintSessionToken(claims, env);
  if (!token) return null;
  const secure = isHttpsRequest(request) ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; Path=/api; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secure}`;
}

export function clearSessionCookieHeader(request: Request): string {
  const secure = isHttpsRequest(request) ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=; HttpOnly; Path=/api; SameSite=Lax; Max-Age=0${secure}`;
}

export function withSessionCookie(
  response: Response,
  setCookieHeader: string | null
): Response {
  if (!setCookieHeader) return response;
  const headers = new Headers(response.headers);
  headers.append('Set-Cookie', setCookieHeader);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function getGoogleJwks(): Promise<Map<string, CryptoKey>> {
  const now = Date.now();
  if (jwksCache && jwksCache.expMs > now) {
    return jwksCache.keys;
  }

  const res = await fetch(JWKS_URL);
  if (!res.ok) {
    throw new Error(`JWKS fetch failed (${res.status})`);
  }
  const cc = res.headers.get('cache-control') || '';
  const maxAgeMatch = /max-age=(\d+)/i.exec(cc);
  const ttlMs = maxAgeMatch
    ? Math.max(60_000, Number(maxAgeMatch[1]) * 1000)
    : DEFAULT_JWKS_TTL_MS;

  const data = (await res.json()) as { keys?: JwkEntry[] };
  const map = new Map<string, CryptoKey>();
  for (const jwk of data.keys ?? []) {
    if (!jwk.kid || jwk.kty !== 'RSA' || !jwk.n || !jwk.e) continue;
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    map.set(jwk.kid, key);
  }
  jwksCache = { keys: map, expMs: now + ttlMs };
  return map;
}

function validateClaims(
  claims: Record<string, unknown>,
  expectedClientId: string
): VerifiedGoogleClaims | null {
  const sub = typeof claims.sub === 'string' ? claims.sub : '';
  const email = typeof claims.email === 'string' ? claims.email : '';
  const iss = typeof claims.iss === 'string' ? claims.iss : '';
  const aud = typeof claims.aud === 'string' ? claims.aud : '';
  const emailVerified = claims.email_verified === true || claims.email_verified === 'true';
  const exp = Number(claims.exp ?? 0);

  if (!sub || !email || !VALID_ISSUERS.has(iss) || !emailVerified) return null;
  if (expectedClientId && aud !== expectedClientId) return null;
  if (!Number.isFinite(exp) || exp * 1000 <= Date.now()) return null;

  return {
    sub,
    email,
    name: typeof claims.name === 'string' ? claims.name : undefined,
    picture: typeof claims.picture === 'string' ? claims.picture : undefined,
  };
}

export async function verifyGoogleIdToken(
  idToken: string,
  expectedClientId: string
): Promise<VerifiedGoogleClaims | null> {
  if (!idToken) return null;

  // 1. Fast path: local RS256 verification against cached Google JWKS
  try {
    const parts = idToken.split('.');
    if (parts.length === 3) {
      const dec = new TextDecoder();
      const header = JSON.parse(dec.decode(base64UrlToBytes(parts[0]))) as {
        alg?: string;
        kid?: string;
      };
      if (header.alg === 'RS256' && header.kid) {
        const jwks = await getGoogleJwks();
        const key = jwks.get(header.kid);
        if (key) {
          const signedData = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
          const sig = base64UrlToBytes(parts[2]);
          const valid = await crypto.subtle.verify(
            { name: 'RSASSA-PKCS1-v1_5' },
            key,
            sig,
            signedData
          );
          if (!valid) return null;
          const payload = JSON.parse(dec.decode(base64UrlToBytes(parts[1]))) as Record<
            string,
            unknown
          >;
          return validateClaims(payload, expectedClientId);
        }
      }
    }
  } catch {
    // Fall back to tokeninfo below
  }

  // 2. Fallback: Google tokeninfo endpoint
  try {
    const verifyRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
    );
    if (!verifyRes.ok) return null;
    const payload = (await verifyRes.json()) as Record<string, unknown>;
    return validateClaims(payload, expectedClientId);
  } catch {
    return null;
  }
}

/**
 * Authenticate an incoming API request using either:
 *   1. `Authorization: Bearer <google_id_token>` (mints a 30-day `cuadria_session` cookie), or
 *   2. `Cookie: cuadria_session=<signed_token>` (auto-renews when < 15 days remain).
 *
 * Falling through from a stale/expired Bearer token to a valid `cuadria_session` cookie
 * guarantees zero false 401 errors when a cached 1-hour Google ID token expires.
 */
export async function authenticateRequest(
  request: Request,
  env: SessionEnv
): Promise<AuthResult | null> {
  const expectedCid = (env.GOOGLE_CLIENT_ID ?? env.VITE_GOOGLE_CLIENT_ID ?? '').trim();

  // 1. Check Bearer Google ID token if present
  const authHeader = request.headers.get('Authorization') ?? '';
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) {
      const claims = await verifyGoogleIdToken(bearer, expectedCid);
      if (claims) {
        const setCookieHeader = await createSessionCookieHeader(claims, request, env);
        return { claims, method: 'google_id_token', setCookieHeader };
      }
    }
  }

  // 2. Check persistent 30-day signed HttpOnly session cookie
  const cookieToken = parseCookieValue(request.headers.get('Cookie'), SESSION_COOKIE_NAME);
  if (cookieToken) {
    const payload = await verifySessionToken(cookieToken, env);
    if (payload) {
      const claims: VerifiedGoogleClaims = {
        sub: payload.sub,
        email: payload.email,
        name: payload.name,
        picture: payload.picture,
      };
      const remainingSec = payload.exp - Math.floor(Date.now() / 1000);
      const setCookieHeader =
        remainingSec < SESSION_RENEW_THRESHOLD_SECONDS
          ? await createSessionCookieHeader(claims, request, env)
          : null;
      return { claims, method: 'session_cookie', setCookieHeader };
    }
  }

  return null;
}
