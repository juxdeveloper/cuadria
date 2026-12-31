/**
 * Google Analytics 4 (GA4) seamless integration.
 *
 * - Activated only when `VITE_GA_MEASUREMENT_ID` is set (e.g. `G-XXXXXXXXXX`).
 * - Skips localhost/dev hosts unless `VITE_GA_DEBUG=true` so dev traffic never
 *   pollutes production metrics.
 * - Never sends PII (emails/names) to Google Analytics; optional user association
 *   uses a one-way SHA-256 hash prefix.
 */

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

const GA_ID = (import.meta.env.VITE_GA_MEASUREMENT_ID ?? '').trim();
const GA_DEBUG = String(import.meta.env.VITE_GA_DEBUG ?? '').trim() === 'true';

let initialized = false;

function isLocalhost(): boolean {
  if (typeof window === 'undefined') return true;
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

export function isAnalyticsEnabled(): boolean {
  if (!GA_ID || typeof window === 'undefined') return false;
  if (import.meta.env.DEV && !GA_DEBUG) return false;
  if (isLocalhost() && !GA_DEBUG) return false;
  return true;
}

export function initAnalytics(): void {
  if (initialized || !isAnalyticsEnabled()) return;
  initialized = true;

  window.dataLayer = window.dataLayer || [];
  window.gtag = function gtag(...args: unknown[]) {
    window.dataLayer?.push(args);
  };

  window.gtag('js', new Date());
  window.gtag('config', GA_ID, {
    send_page_view: false,
    anonymize_ip: true,
  });

  const existing = document.querySelector<HTMLScriptElement>(
    `script[src*="googletagmanager.com/gtag/js?id=${encodeURIComponent(GA_ID)}"]`
  );
  if (!existing) {
    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GA_ID)}`;
    document.head.appendChild(script);
  }
}

export function trackPageView(path: string, title?: string): void {
  if (!isAnalyticsEnabled()) return;
  initAnalytics();
  window.gtag?.('event', 'page_view', {
    page_path: path,
    page_title: title || document.title,
  });
}

export function trackEvent(
  eventName: string,
  params?: Record<string, string | number | boolean | undefined>
): void {
  if (!isAnalyticsEnabled()) return;
  initAnalytics();
  window.gtag?.('event', eventName, params ?? {});
}

export async function setAnalyticsUser(rawIdentifier: string | null | undefined): Promise<void> {
  if (!isAnalyticsEnabled()) return;
  initAnalytics();
  if (!rawIdentifier) {
    window.gtag?.('config', GA_ID, { user_id: undefined });
    return;
  }
  try {
    const bytes = new TextEncoder().encode(rawIdentifier.trim().toLowerCase());
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(digest))
      .slice(0, 12)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    window.gtag?.('config', GA_ID, { user_id: `u_${hex}` });
  } catch {
    // Ignore WebCrypto errors
  }
}
