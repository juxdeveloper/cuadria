import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Download, PlusSquare, Share, Smartphone, X } from 'lucide-react';
import { usePwaInstall } from '../../hooks/usePwaInstall';
import { cn } from '../../lib/utils';

export interface InstallAppButtonProps {
  variant?: 'header' | 'hero';
  className?: string;
}

/**
 * Consistent PWA install button across Chrome, Edge, Android, iOS Safari and macOS Safari.
 * - Triggers native `beforeinstallprompt` when supported (guarded against re-entrant taps).
 * - Opens a clean, portaled 2-step sheet on Safari/iOS or unsupported browsers.
 * - Hides automatically when already running as an installed standalone PWA.
 */
export const InstallAppButton: React.FC<InstallAppButtonProps> = ({
  variant = 'header',
  className,
}) => {
  const { isInstalled, platform, promptInstall } = usePwaInstall();
  const [showInstructions, setShowInstructions] = useState(false);
  const [touchActive, setTouchActive] = useState(false);
  const promptingRef = useRef(false);

  useEffect(() => {
    if (!showInstructions) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowInstructions(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showInstructions]);

  if (isInstalled) return null;

  const handleClick = async () => {
    if (promptingRef.current) return;
    promptingRef.current = true;
    try {
      const result = await promptInstall();
      if (result === 'manual') {
        setShowInstructions(true);
      }
    } finally {
      promptingRef.current = false;
    }
  };

  const handleTouchPulse = () => {
    setTouchActive(true);
    window.setTimeout(() => setTouchActive(false), 650);
  };

  const isHero = variant === 'hero';

  return (
    <>
      <motion.button
        type="button"
        onClick={() => void handleClick()}
        onTouchStart={handleTouchPulse}
        whileHover={{ y: -1.5, scale: 1.02 }}
        whileTap={{ scale: 0.96 }}
        transition={{ type: 'spring', stiffness: 420, damping: 24 }}
        aria-label="Instalar aplicación Cuadria"
        title="Instalar Cuadria como aplicación"
        className={cn(
          'group relative inline-flex cursor-pointer items-center justify-center overflow-hidden font-medium transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-gold)]/60',
          isHero
            ? 'h-10 w-full gap-2 rounded-b-lg border-x border-b border-[var(--accent-gold)]/45 bg-[var(--accent-gold-muted)] px-5 text-sm text-[var(--accent-gold)] hover:border-[var(--accent-gold)] hover:bg-[var(--accent-gold)]/20 sm:h-11 sm:px-6'
            : 'h-9 gap-1.5 rounded-lg border border-[var(--accent-gold)]/45 bg-[var(--accent-gold-muted)] px-3 text-xs text-[var(--accent-gold)] hover:border-[var(--accent-gold)] hover:bg-[var(--accent-gold)]/20',
          className
        )}
      >
        {/* Subtle sliding sheen on hover / touch */}
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-[var(--accent-ivory)]/20 to-transparent transition-transform duration-700 ease-out group-hover:translate-x-full',
            touchActive && 'translate-x-full'
          )}
        />
        <span
          className={cn(
            'relative inline-flex items-center justify-center transition-transform duration-300 ease-out group-hover:translate-y-0.5 group-hover:scale-110',
            touchActive && 'translate-y-0.5 scale-110'
          )}
        >
          <Download className={isHero ? 'h-4 w-4' : 'h-3.5 w-3.5'} strokeWidth={2} />
        </span>
        <span className="relative whitespace-nowrap">
          {isHero ? 'Instalar aplicación' : 'Instalar'}
        </span>
      </motion.button>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {showInstructions && (
              <motion.div
                key="pwa-install-backdrop"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
                onClick={() => setShowInstructions(false)}
                className="fixed inset-0 z-[130] flex items-center justify-center bg-black/70 px-4"
              >
                <motion.div
                  key="pwa-install-dialog"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="pwa-install-title"
                  initial={{ opacity: 0, scale: 0.94, y: 12 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: 8 }}
                  transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                  onClick={(e) => e.stopPropagation()}
                  className="relative w-full max-w-[360px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 text-[var(--text-primary)] shadow-2xl"
                >
                  <button
                    type="button"
                    onClick={() => setShowInstructions(false)}
                    aria-label="Cerrar instrucciones"
                    className="absolute top-3.5 right-3.5 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-4 w-4" strokeWidth={1.75} />
                  </button>

                  <div className="mb-3 flex items-center gap-3 pr-6">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--accent-gold)]/40 bg-[var(--accent-gold-muted)]">
                      <Smartphone className="h-5 w-5 text-[var(--accent-gold)]" strokeWidth={1.75} />
                    </div>
                    <div>
                      <h2 id="pwa-install-title" className="font-display text-lg font-semibold leading-tight">
                        Instalar Cuadria
                      </h2>
                      <p className="text-[11px] text-[var(--text-secondary)]">
                        {platform === 'ios'
                          ? '2 pasos en Safari'
                          : platform === 'macos-safari'
                            ? '2 pasos en macOS'
                            : platform === 'android'
                              ? '2 pasos en Android'
                              : '2 pasos rápidos'}
                      </p>
                    </div>
                  </div>

                  <ol className="mt-3 grid grid-cols-1 gap-2 text-xs">
                    {platform === 'ios' ? (
                      <>
                        <li className="flex items-center gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-gold-muted)] text-[var(--accent-gold)]">
                            <Share className="h-4 w-4" strokeWidth={2} />
                          </span>
                          <span className="text-[var(--text-primary)]">
                            <strong>1.</strong> Toca <strong>Compartir</strong>
                          </span>
                        </li>
                        <li className="flex items-center gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-gold-muted)] text-[var(--accent-gold)]">
                            <PlusSquare className="h-4 w-4" strokeWidth={2} />
                          </span>
                          <span className="text-[var(--text-primary)]">
                            <strong>2.</strong> Elige <strong>Agregar a inicio</strong>
                          </span>
                        </li>
                      </>
                    ) : platform === 'macos-safari' ? (
                      <>
                        <li className="flex items-center gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-gold-muted)] text-[var(--accent-gold)]">
                            <Share className="h-4 w-4" strokeWidth={2} />
                          </span>
                          <span className="text-[var(--text-primary)]">
                            <strong>1.</strong> Abre <strong>Archivo</strong> / Compartir
                          </span>
                        </li>
                        <li className="flex items-center gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-gold-muted)] text-[var(--accent-gold)]">
                            <PlusSquare className="h-4 w-4" strokeWidth={2} />
                          </span>
                          <span className="text-[var(--text-primary)]">
                            <strong>2.</strong> Pulsa <strong>Agregar al Dock</strong>
                          </span>
                        </li>
                      </>
                    ) : (
                      <>
                        <li className="flex items-center gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-gold-muted)] text-[var(--accent-gold)]">
                            <Download className="h-4 w-4" strokeWidth={2} />
                          </span>
                          <span className="text-[var(--text-primary)]">
                            <strong>1.</strong> Abre el menú del navegador (<strong>⋮</strong>)
                          </span>
                        </li>
                        <li className="flex items-center gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-gold-muted)] text-[var(--accent-gold)]">
                            <PlusSquare className="h-4 w-4" strokeWidth={2} />
                          </span>
                          <span className="text-[var(--text-primary)]">
                            <strong>2.</strong> Pulsa <strong>Instalar app</strong>
                          </span>
                        </li>
                      </>
                    )}
                  </ol>

                  <button
                    type="button"
                    onClick={() => setShowInstructions(false)}
                    className="mt-4 h-9 w-full cursor-pointer rounded-lg bg-[var(--accent-ivory)] text-xs font-semibold text-[var(--text-on-ivory)] hover:opacity-90"
                  >
                    Entendido
                  </button>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </>
  );
};
