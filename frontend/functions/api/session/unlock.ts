/**
 * Cloudflare Pages Function: /api/session/unlock
 *
 * Production edge endpoint that validates a real Google Identity Services ID token
 * (and optional Cloudflare Turnstile token) before returning the AES-GCM key material
 * (`CUADRIA_DATA_KEY`) stored in Pages Secrets.
 *
 * Zero secrets are ever committed to source control.
 * Local development uses POST /api/dev/unlock (proxied by Vite to 127.0.0.1:8787)
 * or POST /api/session/unlock when VITE_GOOGLE_CLIENT_ID is configured.
 */

import {
  authenticateRequest,
  createSessionCookieHeader,
  verifyGoogleIdToken,
  withSessionCookie,
  type VerifiedGoogleClaims,
} from '../_googleAuth';

interface Env {
  CUADRIA_DATA_KEY?: string;
  CUADRIA_SESSION_SECRET?: string;
  CUADRIA_KEY_ID?: string;
  TURNSTILE_SECRET_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  VITE_GOOGLE_CLIENT_ID?: string;
  SEM4_WHITELIST_EMAILS?: string;
  CUADRIX_TUNNEL_URL?: string;
  CUADRIX_TUNNEL_SECRET?: string;
}

interface UnlockRequestBody {
  turnstileToken?: string;
  idToken?: string;
}

interface PagesContext {
  request: Request;
  env: Env;
  waitUntil?: (promise: Promise<unknown>) => void;
}

const DEFAULT_SEM4_WHITELIST = ['juxdeveloper@gmail.com'];

function isWhitelisted(email: string, envList?: string): boolean {
  const norm = email.trim().toLowerCase();
  const extras = (envList ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const allowed = new Set([...DEFAULT_SEM4_WHITELIST, ...extras]);
  return allowed.has(norm);
}

async function verifyTurnstile(secret: string, token: string): Promise<boolean> {
  const form = new URLSearchParams();
  form.set('secret', secret);
  form.set('response', token);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: form,
  });
  if (!res.ok) return false;
  const data = (await res.json()) as { success?: boolean };
  return data.success === true;
}

export async function onRequestPost(context: PagesContext): Promise<Response> {
  const { request, env } = context;

  let body: UnlockRequestBody = {};
  try {
    const raw = await request.text();
    body = raw ? (JSON.parse(raw) as UnlockRequestBody) : {};
  } catch {
    return jsonResponse({ error: 'Bad Request: invalid JSON body' }, 400);
  }

  const expectedClientId = (env.GOOGLE_CLIENT_ID ?? env.VITE_GOOGLE_CLIENT_ID ?? '').trim();
  if (!expectedClientId) {
    return jsonResponse(
      { error: 'Service Unavailable: GOOGLE_CLIENT_ID not configured' },
      503
    );
  }

  const authHeader = request.headers.get('Authorization') ?? '';
  const bearerToken = authHeader.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length).trim()
    : '';
  const idToken = bearerToken || (body.idToken ?? '').trim();

  let claims: VerifiedGoogleClaims | null = null;
  let setCookieHeader: string | null = null;

  if (idToken) {
    const verified = await verifyGoogleIdToken(idToken, expectedClientId);
    if (verified) {
      if (env.TURNSTILE_SECRET_KEY) {
        if (!body.turnstileToken) {
          return jsonResponse({ error: 'Forbidden: missing Turnstile token' }, 403);
        }
        const ok = await verifyTurnstile(env.TURNSTILE_SECRET_KEY, body.turnstileToken);
        if (!ok) {
          return jsonResponse({ error: 'Forbidden: invalid Turnstile token' }, 403);
        }
      }
      claims = verified;
      setCookieHeader = await createSessionCookieHeader(verified, request, env);
    }
  }

  // Fallback to persistent 30-day sliding HttpOnly session cookie (supports silent re-unlock)
  if (!claims) {
    const cookieAuth = await authenticateRequest(request, env);
    if (cookieAuth) {
      claims = cookieAuth.claims;
      setCookieHeader = cookieAuth.setCookieHeader;
    }
  }

  if (!claims || !claims.email) {
    return jsonResponse({ error: 'Unauthorized: invalid or expired Google ID token' }, 401);
  }

  if (!env.CUADRIA_DATA_KEY) {
    return jsonResponse({ error: 'Service Unavailable: key material not configured' }, 503);
  }

  const userName = claims.name ?? claims.email.split('@')[0];
  const tunnelUrl = (env.CUADRIX_TUNNEL_URL ?? '').trim().replace(/\/+$/, '');
  const tunnelSecret = (env.CUADRIX_TUNNEL_SECRET ?? '').trim();
  if (tunnelUrl && tunnelSecret && claims.sub) {
    const syncPromise = fetch(`${tunnelUrl}/api/users/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Cuadrix-Tunnel-Secret': tunnelSecret,
      },
      body: JSON.stringify({
        sub: claims.sub,
        email: claims.email,
      }),
    }).catch(() => undefined);
    if (typeof context.waitUntil === 'function') {
      context.waitUntil(syncPromise);
    }
  }

  return withSessionCookie(
    jsonResponse(
      {
        mode: 'google_oauth',
        kid: env.CUADRIA_KEY_ID ?? 'v1',
        key: env.CUADRIA_DATA_KEY,
        alg: 'A256GCM',
        user: {
          email: claims.email,
          name: userName,
          picture: claims.picture ?? null,
        },
        whitelistedSem4: isWhitelisted(claims.email, env.SEM4_WHITELIST_EMAILS),
      },
      200
    ),
    setCookieHeader
  );
}

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}
