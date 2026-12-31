import { useCallback, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt: () => Promise<void>;
}

declare global {
  interface Window {
    __cuadriaDeferredPrompt?: BeforeInstallPromptEvent | null;
    __cuadriaInstalled?: boolean;
  }
}

export type InstallPlatform = 'ios' | 'macos-safari' | 'android' | 'other';

function getDeferredPrompt(): BeforeInstallPromptEvent | null {
  if (typeof window === 'undefined') return null;
  return window.__cuadriaDeferredPrompt ?? null;
}

function checkIsStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const mq = window.matchMedia?.('(display-mode: standalone)').matches;
  const iosStandalone = Boolean(
    (window.navigator as Navigator & { standalone?: boolean }).standalone
  );
  return Boolean(mq || iosStandalone || window.__cuadriaInstalled);
}

function detectPlatform(): InstallPlatform {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent;
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  const isSafari =
    /Safari/.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg|OPR|Android/.test(ua);
  if (isSafari) return 'macos-safari';
  return 'other';
}

export function usePwaInstall() {
  const [isInstalled, setIsInstalled] = useState<boolean>(() => checkIsStandalone());
  const [canPromptNatively, setCanPromptNatively] = useState<boolean>(() =>
    Boolean(getDeferredPrompt())
  );
  const platform = detectPlatform();

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const syncState = () => {
      setIsInstalled(checkIsStandalone());
      setCanPromptNatively(Boolean(getDeferredPrompt()));
    };

    syncState();

    const onReady = () => syncState();
    const onInstalled = () => {
      window.__cuadriaDeferredPrompt = null;
      window.__cuadriaInstalled = true;
      syncState();
    };
    const onNativePrompt = (e: Event) => {
      e.preventDefault();
      window.__cuadriaDeferredPrompt = e as BeforeInstallPromptEvent;
      syncState();
    };

    window.addEventListener('beforeinstallprompt', onNativePrompt);
    window.addEventListener('cuadria:installpromptready', onReady);
    window.addEventListener('appinstalled', onInstalled);
    window.addEventListener('cuadria:appinstalled', onInstalled);

    const mq = window.matchMedia?.('(display-mode: standalone)');
    mq?.addEventListener?.('change', syncState);

    return () => {
      window.removeEventListener('beforeinstallprompt', onNativePrompt);
      window.removeEventListener('cuadria:installpromptready', onReady);
      window.removeEventListener('appinstalled', onInstalled);
      window.removeEventListener('cuadria:appinstalled', onInstalled);
      mq?.removeEventListener?.('change', syncState);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'manual'> => {
    const promptEvent = getDeferredPrompt();
    if (!promptEvent) {
      return 'manual';
    }
    // Consume immediately before awaiting prompt() so repeated taps or event re-entry cannot stack dialogs.
    window.__cuadriaDeferredPrompt = null;
    setCanPromptNatively(false);
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice.outcome === 'accepted') {
        window.__cuadriaInstalled = true;
        setIsInstalled(true);
        return 'accepted';
      }
      return 'dismissed';
    } catch {
      return 'manual';
    }
  }, []);

  return {
    isInstalled,
    canPromptNatively,
    platform,
    promptInstall,
  };
}
