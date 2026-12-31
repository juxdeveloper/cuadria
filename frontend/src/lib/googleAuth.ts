/**
 * Lightweight Google Identity Services (GIS) helper for Cuadria.
 * Zero npm dependencies — loads `https://accounts.google.com/gsi/client` on demand.
 */

export interface GoogleUserClaims {
  sub: string;
  email: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

export interface GoogleCredentialResponse {
  credential: string;
  select_by?: string;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (config: {
            client_id: string;
            callback: (response: GoogleCredentialResponse) => void;
            auto_select?: boolean;
            cancel_on_tap_outside?: boolean;
            context?: 'signin' | 'signup' | 'use';
          }) => void;
          renderButton: (
            parent: HTMLElement,
            options: {
              type?: 'standard' | 'icon';
              theme?: 'outline' | 'filled_blue' | 'filled_black';
              size?: 'large' | 'medium' | 'small';
              text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
              shape?: 'rectangular' | 'pill' | 'circle' | 'square';
              logo_alignment?: 'left' | 'center';
              width?: number;
              locale?: string;
            }
          ) => void;
          disableAutoSelect?: () => void;
          prompt?: (
            notification?: (n: {
              isNotDisplayed?: () => boolean;
              isSkippedMoment?: () => boolean;
            }) => void
          ) => void;
        };
      };
    };
  }
}

const GSI_SCRIPT_BASE = 'https://accounts.google.com/gsi/client';
const GSI_SCRIPT_SRC = `${GSI_SCRIPT_BASE}?hl=es-MX`;
let gsiLoadPromise: Promise<void> | null = null;

export function getGoogleClientId(): string {
  const raw = import.meta.env.VITE_GOOGLE_CLIENT_ID;
  return typeof raw === 'string' ? raw.trim() : '';
}

export function isGoogleAuthConfigured(): boolean {
  return getGoogleClientId().length > 0;
}

export function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.google?.accounts?.id) return Promise.resolve();
  if (gsiLoadPromise) return gsiLoadPromise;

  gsiLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src^="${GSI_SCRIPT_BASE}"]`
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('No se pudo cargar Google Sign-In.')), {
        once: true,
      });
      return;
    }
    const script = document.createElement('script');
    script.src = GSI_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gsiLoadPromise = null;
      reject(new Error('No se pudo cargar Google Sign-In.'));
    };
    document.head.appendChild(script);
  });

  return gsiLoadPromise;
}

/**
 * Decode JWT payload strictly for UI display (actual cryptographic verification
 * always happens on the server in `/api/session/unlock`).
 */
export function decodeGoogleIdTokenPayload(idToken: string): GoogleUserClaims {
  const parts = idToken.split('.');
  if (parts.length < 2) {
    throw new Error('Token de Google inválido.');
  }
  const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const json = new TextDecoder().decode(bytes);
  const parsed = JSON.parse(json) as Partial<GoogleUserClaims>;
  if (!parsed.email || !parsed.sub) {
    throw new Error('El token de Google no contiene correo válido.');
  }
  return {
    sub: parsed.sub,
    email: parsed.email,
    email_verified: parsed.email_verified,
    name: parsed.name,
    picture: parsed.picture,
  };
}

let silentRefreshInFlight: Promise<string | null> | null = null;

/**
 * Best-effort silent Google Identity Services token renewal (`auto_select: true`).
 * Used only as a fallback when both the 1h Google ID token AND the 30-day
 * server session cookie are absent/expired. Never throws or hangs.
 */
export function silentRefreshGoogleIdToken(timeoutMs = 4500): Promise<string | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  const clientId = getGoogleClientId();
  if (!clientId) return Promise.resolve(null);
  if (silentRefreshInFlight) return silentRefreshInFlight;

  silentRefreshInFlight = (async () => {
    try {
      await loadGoogleIdentityScript();
      const gsi = window.google?.accounts?.id;
      if (!gsi) return null;

      return await new Promise<string | null>((resolve) => {
        let settled = false;
        const done = (tok: string | null) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          resolve(tok);
        };
        const timer = window.setTimeout(() => done(null), timeoutMs);

        try {
          gsi.initialize({
            client_id: clientId,
            auto_select: true,
            cancel_on_tap_outside: true,
            context: 'use',
            callback: (resp: GoogleCredentialResponse) => {
              done(resp?.credential || null);
            },
          });
          gsi.prompt?.((notification) => {
            if (notification.isNotDisplayed?.() || notification.isSkippedMoment?.()) {
              done(null);
            }
          });
        } catch {
          done(null);
        }
      });
    } catch {
      return null;
    }
  })().finally(() => {
    silentRefreshInFlight = null;
  });

  return silentRefreshInFlight;
}
