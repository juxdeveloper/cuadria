/**
 * Cloudflare Pages Function: GET /api/rag/quota
 *
 * Returns the caller's real CDMX daily Cuadrix quota from PostgreSQL on Oracle
 * (never trusts client state). Strictly marks `unlimited: true` ONLY for
 * `juxdeveloper@gmail.com` after cryptographic Google ID token verification.
 */

import { verifyGoogleIdToken } from '../_googleAuth';

interface Env {
  GOOGLE_CLIENT_ID?: string;
  VITE_GOOGLE_CLIENT_ID?: string;
  CUADRIX_TUNNEL_URL?: string;
  CUADRIX_TUNNEL_SECRET?: string;
}

interface PagesContext {
  request: Request;
  env: Env;
}

const ADMIN_UNLIMITED_EMAIL = 'juxdeveloper@gmail.com';

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}

export async function onRequestGet(context: PagesContext): Promise<Response> {
  const { request, env } = context;

  const authHeader = request.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken) return jsonResponse({ error: 'Unauthorized' }, 401);

  const expectedCid = (env.GOOGLE_CLIENT_ID ?? env.VITE_GOOGLE_CLIENT_ID ?? '').trim();
  const claims = await verifyGoogleIdToken(idToken, expectedCid);
  if (!claims) return jsonResponse({ error: 'Unauthorized' }, 401);

  const tunnelUrl = (env.CUADRIX_TUNNEL_URL ?? '').trim().replace(/\/+$/, '');
  const tunnelSecret = (env.CUADRIX_TUNNEL_SECRET ?? '').trim();
  if (!tunnelUrl || !tunnelSecret) {
    return jsonResponse({ error: 'Cuadrix tunnel not configured' }, 503);
  }

  const unlimited = claims.email.trim().toLowerCase() === ADMIN_UNLIMITED_EMAIL;
  try {
    const qs = new URLSearchParams({
      sub: claims.sub,
      unlimited: unlimited ? '1' : '0',
    });
    const upstream = await fetch(`${tunnelUrl}/api/rag/quota?${qs.toString()}`, {
      method: 'GET',
      headers: {
        'X-Cuadrix-Tunnel-Secret': tunnelSecret,
      },
    });
    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    });
  } catch {
    return jsonResponse({ error: 'Upstream quota unavailable' }, 502);
  }
}
