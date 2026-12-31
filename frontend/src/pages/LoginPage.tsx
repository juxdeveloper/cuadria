import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Cloud, MessageSquare, SlidersHorizontal } from 'lucide-react';
import { CuadriaLogo } from '../components/ui/CuadriaLogo';
import { GlobalFooter } from '../components/chrome/GlobalFooter';
import {
  getGoogleClientId,
  isGoogleAuthConfigured,
  loadGoogleIdentityScript,
} from '../lib/googleAuth';
import { isLocalDevHost } from '../lib/auth';

declare global {
  interface Window {
    turnstile?: {
      render: (
        el: HTMLElement,
        opts: {
          sitekey: string;
          size?: 'normal' | 'compact' | 'invisible';
          callback?: (token: string) => void;
          'error-callback'?: () => void;
          'expired-callback'?: () => void;
        }
      ) => string;
      execute?: (widgetId?: string) => void;
      reset?: (widgetId?: string) => void;
    };
  }
}

export interface LoginPageProps {
  /** Called with a real Google ID token when GIS sign-in completes. */
  onGoogleCredential?: (idToken: string, turnstileToken?: string) => Promise<void> | void;
  /** Called when the user clicks the local dev fallback button. */
  onLogin?: () => Promise<void> | void;
  /** Optional external loading state. */
  loading?: boolean;
  /** Optional error message to show. */
  error?: string | null;
}

const GoogleIcon: React.FC<{ className?: string }> = ({ className = 'h-[18px] w-[18px]' }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
    <path
      fill="#4285F4"
      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
    />
    <path
      fill="#34A853"
      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
    />
    <path
      fill="#FBBC05"
      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"
    />
    <path
      fill="#EA4335"
      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
    />
  </svg>
);

const HIGHLIGHTS = [
  { icon: SlidersHorizontal, label: 'Horarios óptimos' },
  { icon: Cloud, label: 'Sync con Google' },
  { icon: MessageSquare, label: 'Cuadrix IA' },
];

function getTurnstileSiteKey(): string {
  const raw = import.meta.env.VITE_TURNSTILE_SITE_KEY;
  return typeof raw === 'string' ? raw.trim() : '';
}

export const LoginPage: React.FC<LoginPageProps> = ({
  onGoogleCredential,
  onLogin,
  loading = false,
  error,
}) => {
  const [internalLoading, setInternalLoading] = useState(false);
  const [gsiError, setGsiError] = useState<string | null>(null);
  const [gsiReady, setGsiReady] = useState(false);
  const googleBtnRef = useRef<HTMLDivElement>(null);
  const turnstileRef = useRef<HTMLDivElement>(null);
  const turnstileTokenRef = useRef<string | undefined>(undefined);
  const credentialHandlerRef = useRef(onGoogleCredential);
  credentialHandlerRef.current = onGoogleCredential;

  const googleConfigured = isGoogleAuthConfigured();
  const turnstileSiteKey = getTurnstileSiteKey();
  const localDev = isLocalDevHost();
  const busy = loading || internalLoading;

  // Seamless invisible Turnstile (zero UI noise, activates automatically when VITE_TURNSTILE_SITE_KEY is set)
  useEffect(() => {
    if (!turnstileSiteKey || !turnstileRef.current) return;
    let cancelled = false;
    const scriptId = 'cf-turnstile-script';

    const renderWidget = () => {
      if (cancelled || !turnstileRef.current || !window.turnstile) return;
      turnstileRef.current.innerHTML = '';
      window.turnstile.render(turnstileRef.current, {
        sitekey: turnstileSiteKey,
        size: 'invisible',
        callback: (token: string) => {
          turnstileTokenRef.current = token;
        },
        'expired-callback': () => {
          turnstileTokenRef.current = undefined;
        },
        'error-callback': () => {
          turnstileTokenRef.current = undefined;
        },
      });
    };

    const existing = document.getElementById(scriptId) as HTMLScriptElement | null;
    if (existing) {
      if (window.turnstile) renderWidget();
      else existing.addEventListener('load', renderWidget, { once: true });
    } else {
      const s = document.createElement('script');
      s.id = scriptId;
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.defer = true;
      s.onload = renderWidget;
      document.head.appendChild(s);
    }

    return () => {
      cancelled = true;
    };
  }, [turnstileSiteKey]);

  useEffect(() => {
    if (!googleConfigured || !googleBtnRef.current) return;
    let cancelled = false;

    const clientId = getGoogleClientId();
    loadGoogleIdentityScript()
      .then(() => {
        if (cancelled || !googleBtnRef.current || !window.google?.accounts?.id) return;
        window.google.accounts.id.initialize({
          client_id: clientId,
          auto_select: false,
          cancel_on_tap_outside: true,
          context: 'signin',
          callback: async (res) => {
            if (!res.credential || !credentialHandlerRef.current) return;
            setGsiError(null);
            setInternalLoading(true);
            try {
              await credentialHandlerRef.current(res.credential, turnstileTokenRef.current);
            } catch (err) {
              setGsiError(
                err instanceof Error ? err.message : 'No se pudo verificar tu sesión de Google.'
              );
            } finally {
              setInternalLoading(false);
            }
          },
        });

        googleBtnRef.current.innerHTML = '';
        const containerWidth = Math.min(400, Math.max(240, googleBtnRef.current.clientWidth || 320));
        window.google.accounts.id.renderButton(googleBtnRef.current, {
          type: 'standard',
          theme: 'filled_black',
          size: 'large',
          text: 'continue_with',
          shape: 'rectangular',
          logo_alignment: 'left',
          width: containerWidth,
          locale: 'es_MX',
        });
        setGsiReady(true);
      })
      .catch((err) => {
        if (!cancelled) {
          setGsiError(err instanceof Error ? err.message : 'No se pudo cargar Google Sign-In.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [googleConfigured]);

  const handleClick = async () => {
    if (!onLogin || busy) return;
    setInternalLoading(true);
    try {
      await onLogin();
    } finally {
      setInternalLoading(false);
    }
  };

  const displayError = error || gsiError;

  return (
    <div className="flex min-h-[100dvh] flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <main className="flex flex-1 items-center justify-center px-4 py-6 sm:py-10">
        <div className="w-full max-w-[380px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-5 py-6 sm:px-7 sm:py-7 shadow-[0_18px_50px_rgba(0,0,0,0.45)]">
          <div className="flex flex-col items-center text-center">
            <CuadriaLogo size="md" />
            <h1 className="mt-4 font-display text-2xl sm:text-[26px] font-semibold leading-tight tracking-tight text-[var(--text-primary)]">
              Inicia sesión en Cuadria
            </h1>
            <p className="mt-1.5 text-[13px] text-[var(--text-secondary)]">
              Accede a tus facultades y sincroniza tus horarios.
            </p>
          </div>

          {/* Invisible Turnstile mount point (no visible chrome) */}
          {turnstileSiteKey && <div ref={turnstileRef} className="hidden" aria-hidden="true" />}

          {displayError && (
            <p className="mt-4 rounded-lg border border-[var(--status-conflict)]/40 bg-[var(--status-conflict)]/10 px-3 py-2 text-center text-xs text-[var(--text-primary)]">
              {displayError}
            </p>
          )}

          {googleConfigured ? (
            <div className="mt-5 flex flex-col items-center gap-2">
              <div
                className={
                  busy || !gsiReady
                    ? 'group relative h-11 w-full overflow-hidden rounded-xl opacity-75 transition'
                    : 'group relative h-11 w-full overflow-hidden rounded-xl transition active:scale-[0.985]'
                }
              >
                {/* Botón visual nativo integrado con el sistema de diseño de Cuadria */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none flex h-full w-full items-center justify-center gap-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 text-sm font-medium text-[var(--text-primary)] shadow-[0_2px_10px_rgba(0,0,0,0.22)] transition-colors duration-200 group-hover:border-[var(--accent-gold)]/55 group-hover:bg-[#2d2d32]"
                >
                  <GoogleIcon className="h-[18px] w-[18px] shrink-0" />
                  <span className="tracking-[0.005em]">
                    {busy
                      ? 'Verificando cuenta…'
                      : !gsiReady && !displayError
                        ? 'Cargando Google…'
                        : 'Continuar con Google'}
                  </span>
                </div>

                {/* Overlay oficial de Google Identity Services (mantiene el flujo OAuth/popup seguro) */}
                <div
                  ref={googleBtnRef}
                  className={
                    busy
                      ? 'pointer-events-none absolute inset-0 z-10 flex items-center justify-center opacity-[0.001]'
                      : 'absolute inset-0 z-10 flex cursor-pointer items-center justify-center opacity-[0.001]'
                  }
                />
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleClick}
              disabled={busy || !localDev}
              className="mt-5 inline-flex h-11 w-full items-center justify-center gap-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 text-sm font-medium text-[var(--text-primary)] shadow-[0_2px_10px_rgba(0,0,0,0.22)] transition duration-200 hover:border-[var(--accent-gold)]/55 hover:bg-[#2d2d32] active:scale-[0.985] disabled:opacity-60"
            >
              <GoogleIcon className="h-[18px] w-[18px] shrink-0" />
              <span className="tracking-[0.005em]">
                {busy
                  ? 'Conectando…'
                  : localDev
                    ? 'Continuar con Google (Dev local)'
                    : 'Google Login no disponible'}
              </span>
            </button>
          )}

          <div className="mt-5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 border-t border-[var(--border-hairline)] pt-4">
            {HIGHLIGHTS.map(({ icon: Icon, label }) => (
              <span
                key={label}
                className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]"
              >
                <Icon className="h-3.5 w-3.5 text-[var(--accent-gold)]" strokeWidth={1.6} />
                {label}
              </span>
            ))}
          </div>

          <p className="mt-4 text-center text-[11px] leading-relaxed text-[var(--text-muted)]">
            Al continuar aceptas los{' '}
            <Link to="/terminos" className="underline hover:text-[var(--text-primary)]">
              Términos
            </Link>{' '}
            y{' '}
            <Link to="/privacidad" className="underline hover:text-[var(--text-primary)]">
              Privacidad
            </Link>
            .
          </p>
        </div>
      </main>
      <GlobalFooter />
    </div>
  );
};
