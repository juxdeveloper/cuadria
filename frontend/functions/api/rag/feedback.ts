/**
 * Cloudflare Pages Function: POST /api/rag/feedback
 *
 * Forwards thumbs-up (1) / thumbs-down (-1) / clear (null) feedback for a
 * Cuadrix query to the private Oracle RAG backend via Cloudflare Tunnel.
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

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}

export async function onRequestPost(context: PagesContext): Promise<Response> {
  const { request, env } = context;

  const authHeader = request.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  const expectedCid = (env.GOOGLE_CLIENT_ID ?? env.VITE_GOOGLE_CLIENT_ID ?? '').trim();
  const claims = await verifyGoogleIdToken(idToken, expectedCid);
  if (!claims) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  let body: { queryId?: unknown; feedback?: unknown };
  try {
    body = (await request.json()) as { queryId?: unknown; feedback?: unknown };
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const queryId = typeof body.queryId === 'string' ? body.queryId.trim() : '';
  if (!queryId) {
    return jsonResponse({ error: 'Missing queryId' }, 400);
  }
  const feedback =
    body.feedback === 1 || body.feedback === -1 ? body.feedback : null;

  const tunnelUrl = (env.CUADRIX_TUNNEL_URL ?? '').trim().replace(/\/+$/, '');
  const tunnelSecret = (env.CUADRIX_TUNNEL_SECRET ?? '').trim();
  if (!tunnelUrl || !tunnelSecret) {
    return jsonResponse({ ok: false, skipped: true }, 200);
  }

  try {
    const upstream = await fetch(`${tunnelUrl}/api/rag/feedback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Cuadrix-Tunnel-Secret': tunnelSecret,
      },
      body: JSON.stringify({
        queryId,
        feedback,
        userSub: claims.sub,
      }),
    });
    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    return jsonResponse({ ok: false }, 502);
  }
}
