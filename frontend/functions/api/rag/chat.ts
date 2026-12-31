/**
 * Cloudflare Pages Function: POST /api/rag/chat
 *
 * Secure server-to-server proxy to the private Oracle RAG backend via an
 * outbound-only Cloudflare Tunnel (`cloudflared`).
 *
 * Upgrades:
 * - Fast local Google JWT RS256 verification via cached JWKS (`_googleAuth.ts`).
 * - True pass-through SSE streaming (`text/event-stream`) with zero buffering.
 * - Forwards verified `userScope: { sub, whitelistedSem4 }` for server-side
 *   quota enforcement and restricted `sem4` context isolation.
 */

import { verifyGoogleIdToken } from '../_googleAuth';

interface Env {
  GOOGLE_CLIENT_ID?: string;
  VITE_GOOGLE_CLIENT_ID?: string;
  CUADRIX_TUNNEL_URL?: string;
  CUADRIX_TUNNEL_SECRET?: string;
  SEM4_WHITELIST_EMAILS?: string;
}

interface PagesContext {
  request: Request;
  env: Env;
}

const DEFAULT_WHITELIST = ['juxdeveloper@gmail.com'];
const ADMIN_UNLIMITED_EMAIL = 'juxdeveloper@gmail.com';
const MAX_BODY_BYTES = 32_768;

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

export async function onRequestPost(context: PagesContext): Promise<Response> {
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
  const claims = await verifyGoogleIdToken(idToken, expectedCid);
  if (!claims) {
    return jsonResponse({ error: 'Unauthorized: invalid or expired Google ID token' }, 401);
  }

  const tunnelUrl = (env.CUADRIX_TUNNEL_URL ?? '').trim().replace(/\/+$/, '');
  const tunnelSecret = (env.CUADRIX_TUNNEL_SECRET ?? '').trim();
  if (!tunnelUrl || !tunnelSecret) {
    return jsonResponse({ error: 'Cuadrix tunnel not configured' }, 503);
  }

  const rawText = await request.text();
  if (rawText.length > MAX_BODY_BYTES) {
    return jsonResponse({ error: 'Payload too large' }, 413);
  }

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawText || '{}') as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) {
    return jsonResponse({ error: 'Mensaje vacío' }, 400);
  }

  const accept = (request.headers.get('Accept') ?? '').toLowerCase();
  const wantStream = Boolean(body.stream) || accept.includes('text/event-stream');
  const allowedSem4 = isWhitelisted(claims.email, env.SEM4_WHITELIST_EMAILS);
  const unlimitedQuota = claims.email.trim().toLowerCase() === ADMIN_UNLIMITED_EMAIL;

  const outboundPayload: Record<string, unknown> = {
    message,
    stream: wantStream,
    historyWindow: Array.isArray(body.historyWindow) ? body.historyWindow.slice(-8) : [],
    context: body.context && typeof body.context === 'object' ? body.context : {},
    userScope: {
      sub: claims.sub,
      email: claims.email,
      name: claims.name,
      whitelistedSem4: allowedSem4,
      unlimitedQuota,
    },
  };

  try {
    const upstreamHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Cuadrix-Tunnel-Secret': tunnelSecret,
    };
    if (wantStream) {
      upstreamHeaders.Accept = 'text/event-stream';
    }

    const upstream = await fetch(`${tunnelUrl}/api/rag/chat`, {
      method: 'POST',
      headers: upstreamHeaders,
      body: JSON.stringify(outboundPayload),
    });

    const upstreamCt = (upstream.headers.get('content-type') ?? '').toLowerCase();
    if (wantStream && upstream.ok && upstreamCt.includes('text/event-stream') && upstream.body) {
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'X-Accel-Buffering': 'no',
        },
      });
    }

    const upstreamText = await upstream.text();
    return new Response(upstreamText, {
      status: upstream.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    });
  } catch {
    return jsonResponse({ error: 'Upstream RAG tunnel unreachable' }, 502);
  }
}
