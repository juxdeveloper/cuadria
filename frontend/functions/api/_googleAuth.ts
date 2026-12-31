/**
 * Fast local Google ID token verification using cached Google JWKS + Web Crypto RS256.
 * Eliminates the ~80–250ms remote `oauth2.googleapis.com/tokeninfo` round-trip per request.
 * Falls back safely to `tokeninfo` if JWKS fetch or subtle crypto verification is unavailable.
 */

export interface VerifiedGoogleClaims {
  sub: string;
  email: string;
  name?: string;
  picture?: string;
}

interface JwkEntry {
  kid: string;
  kty: string;
  n: string;
  e: string;
  alg?: string;
}

const VALID_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);
const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const DEFAULT_JWKS_TTL_MS = 60 * 60 * 1000; // 1 hour

let jwksCache: { keys: Map<string, CryptoKey>; expMs: number } | null = null;

function base64UrlToBytes(str: string): Uint8Array {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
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
  const ttlMs = maxAgeMatch ? Math.max(60_000, Number(maxAgeMatch[1]) * 1000) : DEFAULT_JWKS_TTL_MS;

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
