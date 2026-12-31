/**
 * Cloudflare Pages Function: POST /api/session/logout
 * Clears the 30-day HttpOnly `cuadria_session` cookie cleanly.
 */

import { clearSessionCookieHeader } from '../_googleAuth';

interface PagesContext {
  request: Request;
}

export async function onRequestPost(context: PagesContext): Promise<Response> {
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Set-Cookie': clearSessionCookieHeader(context.request),
    },
  });
}
