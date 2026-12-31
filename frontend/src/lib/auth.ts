/**
 * Auth & session key unlock helper.
 *
 * - In local dev (`localhost` / `127.0.0.1`), calls `POST /api/dev/unlock`
 *   (proxied by Vite to `http://127.0.0.1:8787`).
 * - In production, calls `POST /api/session/unlock` with a Firebase ID Token
 *   and Cloudflare Turnstile token.
 *
 * Keys are never hardcoded and are always imported as non-extractable CryptoKeys.
 */

export interface UnlockResponse {
  mode?: string;
  kid: string;
  key?: string; // base64 or base64url encoded raw AES-256 key bytes
  key_b64?: string; // returned by chronos_export/serve.py
  alg?: string;
  user?: {
    email: string;
    name?: string;
    picture?: string | null;
  };
  whitelistedSem4?: boolean;
}

export function isLocalDevHost(): boolean {
  if (import.meta.env.DEV) return true;
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
  );
}

function base64ToUint8(b64: string): Uint8Array {
  const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const binary = atob(normalized + '='.repeat(padLen));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function importNonExtractableKey(keyBase64: string): Promise<CryptoKey> {
  const raw = base64ToUint8(keyBase64);
  const copy = new Uint8Array(raw.length);
  copy.set(raw);
  return crypto.subtle.importKey(
    'raw',
    copy,
    { name: 'AES-GCM', length: 256 },
    false, // non-extractable
    ['decrypt']
  );
}

export async function requestUnlockKey(options?: {
  firebaseIdToken?: string;
  turnstileToken?: string;
}): Promise<{ kid: string; key: CryptoKey; alg: string }> {
  const endpoint = isLocalDevHost() ? '/api/dev/unlock' : '/api/session/unlock';

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (options?.firebaseIdToken) {
    headers.Authorization = `Bearer ${options.firebaseIdToken}`;
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(
      options?.turnstileToken ? { turnstileToken: options.turnstileToken } : {}
    ),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(
      `No se pudo desbloquear la sesión (${res.status})${detail ? `: ${detail}` : ''}`
    );
  }

  const data = (await res.json()) as UnlockResponse;
  const rawKey = data.key_b64 ?? data.key;
  if (!rawKey || !data.kid) {
    throw new Error('Respuesta de desbloqueo inválida.');
  }

  const cryptoKey = await importNonExtractableKey(rawKey);
  return {
    kid: data.kid,
    key: cryptoKey,
    alg: data.alg ?? 'A256GCM',
  };
}
