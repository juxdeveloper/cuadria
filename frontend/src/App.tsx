import React, { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { Toaster, toast } from 'sonner';
import { useAppStore } from './store/useAppStore';
import { vaultClient } from './lib/vaultClient';
import { isLocalDevHost, type UnlockResponse } from './lib/auth';
import {
  decodeGoogleIdTokenPayload,
  silentRefreshGoogleIdToken,
} from './lib/googleAuth';
import {
  chatsSignature,
  flushProfilePush,
  getGoogleIdToken,
  mergeCuadrixChats,
  mergeTombstones,
  pullRemoteProfile,
  pullRemoteProfileIfStale,
  saveGoogleIdToken,
  scheduleProfilePush,
  setProfileConflictHandler,
  type SyncableProfileState,
} from './lib/profileSync';
import { cn, getSchoolShortName, isStandalonePWA } from './lib/utils';
import { isEmailWhitelisted } from './lib/whitelist';
import type { SchoolSlug } from './types/schema';

import { GlobalHeader, MobileBottomNav } from './components/chrome/GlobalHeader';
import { CompactFooter } from './components/chrome/CompactFooter';
import { FirstOpenModal } from './components/chrome/FirstOpenModal';
import { CuadrixWidget } from './components/cuadrix/CuadrixWidget';
import { initAnalytics, setAnalyticsUser, trackPageView } from './lib/analytics';

import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/LoginPage';
import { CreditsPage } from './pages/CreditsPage';
import { PrivacyPage, TermsPage } from './pages/LegalPage';
import { GeneratorPage } from './pages/GeneratorPage';
import { CatalogPage } from './pages/CatalogPage';
import { ProfessorProfilePage } from './pages/ProfessorProfilePage';
import { SavedPage } from './pages/SavedPage';
import { OpenLinkPage } from './pages/OpenLinkPage';

interface UnlockPayload {
  kid: string;
  key_b64?: string;
  key?: string;
}

async function fetchDevUnlock(): Promise<UnlockPayload> {
  const res = await fetch('/api/dev/unlock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    throw new Error(`Error al desbloquear (${res.status})`);
  }
  return (await res.json()) as UnlockPayload;
}

/**
 * Mounts CompactFooter globally across all app & public routes.
 * LandingPage already renders its own <CompactFooter hidden={footerVisible} />,
 * so skip rendering a duplicate there.
 */
const GlobalCompactFooter: React.FC = () => {
  const location = useLocation();
  const isUnlocked = useAppStore((s) => s.isUnlocked);

  const rendersLandingPage =
    location.pathname === '/welcome' ||
    (location.pathname === '/' && !isUnlocked && !isStandalonePWA());

  if (rendersLandingPage) return null;
  const isAppRoute = location.pathname.startsWith('/app');
  return <CompactFooter className={isAppRoute ? 'hidden md:inline-flex' : undefined} />;
};

const AppShell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    userEmail,
    userName,
    userPhoto,
    activeSchoolSlug,
    activeCareerId,
    activePlanId,
    activeSemester,
    selectedSubjectIds,
    generator,
    catalogFilters,
    compareProfessorIds,
    compareScheduleIds,
    savedSchedules,
    scheduleFolders,
    firstOpenSeen,
    syncStatus,
    cuadrixContext,
    cuadrixChats,
    activeCuadrixChatId,
    setSyncStatus,
    triggerSyncPulse,
    setUnlocked,
    setAuthUser,
    markFirstOpenSeen,
    createCuadrixChat,
    selectCuadrixChat,
    renameCuadrixChat,
    deleteCuadrixChat,
    appendCuadrixMessage,
    updateCuadrixMessage,
    updateCuadrixContextLog,
  } = useAppStore();

  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [cuadrixOpen, setCuadrixOpen] = useState(false);

  // Cross-device chat sync: pull -> tombstone-aware union merge -> push back if local had changes.
  // Optimized for Firestore Spark free tier:
  // - 0 polling
  // - Cuadrix open: cooldown 30s
  // - Tab return: only pull if tab was hidden >60s (avoids wasted reads on Alt+Tab)
  // - Same-browser tabs sync in 0ms & 0 requests via BroadcastChannel
  useEffect(() => {
    if (!userEmail) return;
    let cancelled = false;
    let hiddenAt = 0;

    const applyMergedFromRemote = (
      remoteChats: typeof cuadrixChats,
      remoteDeleted: Record<string, number> | undefined
    ) => {
      const s = useAppStore.getState();
      const mergedDeleted = mergeTombstones(s.deletedCuadrixChatIds, remoteDeleted);
      const merged = mergeCuadrixChats(s.cuadrixChats, remoteChats, mergedDeleted);
      const localSig = chatsSignature(s.cuadrixChats);
      const remoteSig = chatsSignature(remoteChats);
      const mergedSig = chatsSignature(merged);
      const delChanged =
        Object.keys(mergedDeleted).length !== Object.keys(s.deletedCuadrixChatIds ?? {}).length;
      const remoteDelChanged =
        Object.keys(mergedDeleted).length !== Object.keys(remoteDeleted ?? {}).length;

      if (mergedSig !== localSig || delChanged) {
        useAppStore.getState().hydrateFromProfile({
          cuadrixChats: merged,
          deletedCuadrixChatIds: mergedDeleted,
        });
      }
      if ((mergedSig !== remoteSig || remoteDelChanged) && (merged.length > 0 || Object.keys(mergedDeleted).length > 0)) {
        const cur = useAppStore.getState();
        scheduleProfilePush(
          {
            activeSchoolSlug: cur.activeSchoolSlug,
            activeCareerId: cur.activeCareerId,
            activePlanId: cur.activePlanId,
            activeSemester: cur.activeSemester,
            firstOpenSeen: cur.firstOpenSeen,
            selectedSubjectIds: cur.selectedSubjectIds,
            subjectTiers: cur.subjectTiers,
            subjectColors: cur.subjectColors,
            generator: cur.generator as unknown as SyncableProfileState['generator'],
            catalogFilters: cur.catalogFilters as unknown as Record<string, unknown>,
            catalogSortBy: cur.catalogSortBy,
            catalogSortDir: cur.catalogSortDir,
            scheduleFolders: cur.scheduleFolders,
            savedSchedules: cur.savedSchedules,
            savedLists: cur.savedLists,
            lastUsedListId: cur.lastUsedListId,
            savedPresets: cur.savedPresets,
            historySettings: cur.historySettings as unknown as Record<string, unknown>,
            history: cur.history,
            profileWidgetOrder: cur.profileWidgetOrder,
            cuadrixChats: merged,
            deletedCuadrixChatIds: mergedDeleted,
            activeCuadrixChatId: cur.activeCuadrixChatId,
            compareScheduleIds: cur.compareScheduleIds,
            compareProfessorIds: cur.compareProfessorIds,
          },
          userEmail
        );
      }
    };

    const syncChats = async (maxAgeMs = 30_000) => {
      if (!userEmail) return;
      const remote = await pullRemoteProfileIfStale(userEmail, maxAgeMs);
      if (cancelled || !remote) return;
      applyMergedFromRemote(remote.state.cuadrixChats ?? [], remote.state.deletedCuadrixChatIds);
    };

    if (cuadrixOpen) {
      void syncChats(30_000);
    }

    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
      } else if (hiddenAt > 0 && Date.now() - hiddenAt >= 60_000) {
        hiddenAt = 0;
        void syncChats(30_000);
      }
    };

    // Instant 0-request sync between tabs of the same browser
    let bc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      bc = new BroadcastChannel('cuadria-sync');
      bc.onmessage = (ev) => {
        const msg = ev.data as {
          type?: string;
          chats?: typeof cuadrixChats;
          deleted?: Record<string, number>;
        };
        if (msg?.type === 'chats' && Array.isArray(msg.chats)) {
          const s = useAppStore.getState();
          const mergedDeleted = mergeTombstones(s.deletedCuadrixChatIds, msg.deleted);
          const merged = mergeCuadrixChats(s.cuadrixChats, msg.chats, mergedDeleted);
          if (chatsSignature(merged) !== chatsSignature(s.cuadrixChats)) {
            useAppStore.getState().hydrateFromProfile({
              cuadrixChats: merged,
              deletedCuadrixChatIds: mergedDeleted,
            });
          }
        }
      };
    }

    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      bc?.close();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [userEmail, cuadrixOpen]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      triggerSyncPulse();
    };
    const onOffline = () => {
      setIsOnline(false);
      setSyncStatus('offline');
    };
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setSyncStatus('offline');
    }
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [setSyncStatus, triggerSyncPulse]);

  const handleLogout = () => {
    void vaultClient.clearRestrictedSem4Bundle();
    saveGoogleIdToken(null);
    window.google?.accounts?.id?.disableAutoSelect?.();
    void fetch('/api/session/logout', {
      method: 'POST',
      credentials: 'same-origin',
    }).catch(() => undefined);
    setUnlocked(false);
    setAuthUser(null);
    navigate('/welcome');
  };

  const handleSilentReauth = useCallback(async (): Promise<string | null> => {
    const existing = getGoogleIdToken();
    if (existing) {
      // Upgrade existing bearer token to a 30-day HttpOnly cookie silently
      void fetch('/api/session/unlock', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${existing}`,
        },
        body: JSON.stringify({ idToken: existing }),
      }).catch(() => undefined);
      return existing;
    }
    const fresh = await silentRefreshGoogleIdToken();
    if (!fresh) return null;
    saveGoogleIdToken(fresh);
    try {
      const unlockRes = await fetch('/api/session/unlock', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fresh}`,
        },
        body: JSON.stringify({ idToken: fresh }),
      });
      if (!unlockRes.ok) return null;
      return fresh;
    } catch {
      return fresh;
    }
  }, []);

  const handleReconnectLogin = useCallback(() => {
    // Preserve all chats, schedules, presets, and IndexedDB cache; just open /login.
    saveGoogleIdToken(null);
    setUnlocked(false);
    navigate('/login');
  }, [navigate, setUnlocked]);

  const activeSchoolName = activeSchoolSlug
    ? getSchoolShortName(activeSchoolSlug)
    : 'Facultad';

  const academicSummary = activeSemester ? `Semestre ${activeSemester}` : undefined;

  const isResultsRoute = location.pathname.startsWith('/app/generador/resultados');

  useEffect(() => {
    if (!isResultsRoute) {
      document.documentElement.classList.remove('results-no-scroll');
      document.body.classList.remove('results-no-scroll');
      return;
    }
    document.documentElement.classList.add('results-no-scroll');
    document.body.classList.add('results-no-scroll');
    return () => {
      document.documentElement.classList.remove('results-no-scroll');
      document.body.classList.remove('results-no-scroll');
    };
  }, [isResultsRoute]);

  return (
    <div
      className={cn(
        'flex h-[100dvh] overflow-hidden flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]',
        !isResultsRoute && 'md:h-auto md:min-h-screen md:overflow-visible'
      )}
    >
      <GlobalHeader
        variant="app"
        user={{
          displayName: userName,
          email: userEmail,
          photoURL: userPhoto,
        }}
        activeSchoolSlug={activeSchoolSlug}
        activeSchoolName={activeSchoolName}
        academicSummary={academicSummary}
        isOnline={isOnline}
        syncStatus={syncStatus}
        onOpenSchoolSwitcher={() => navigate('/app/generador/facultad')}
        onLogout={handleLogout}
      />

      <main
        className={cn(
          'flex-1 min-h-0 overflow-hidden',
          !isResultsRoute && 'md:overflow-visible'
        )}
      >
        {children}
      </main>

      <MobileBottomNav
        cuadrixOpen={cuadrixOpen}
        onOpenCuadrix={() => setCuadrixOpen((prev) => !prev)}
      />

      <CuadrixWidget
        open={cuadrixOpen}
        onOpenChange={setCuadrixOpen}
        context={(() => {
          const p = location.pathname;
          const schoolSlug = cuadrixContext?.schoolSlug ?? activeSchoolSlug ?? undefined;
          const baseSnap: Record<string, unknown> = {
            schoolSlug,
            careerId: activeCareerId,
            planId: activePlanId,
            semester: activeSemester,
            selectedSubjectsCount: selectedSubjectIds.length,
          };

          if (p.startsWith('/app/profesor/')) {
            const id = p.replace(/^\/app\/profesor\/?/, '').split('/')[0] || undefined;
            return {
              view: 'professor' as const,
              label: id ? `Profesor #${id}` : 'Perfil de profesor',
              route: p,
              schoolSlug,
              instructorId: id,
              screenSnapshot: {
                ...baseSnap,
                instructorId: id,
                isForced: id ? generator.whitelistInstructorIds.includes(id) : false,
                isBlocked: id ? generator.blacklistInstructorIds.includes(id) : false,
              },
            };
          }
          if (p.startsWith('/app/generador/resultados')) {
            const isMatchingCtx = cuadrixContext?.route === '/app/generador/resultados';
            const activeOfferingIds = isMatchingCtx ? (cuadrixContext?.offeringIds ?? []) : [];
            const snapFromResults = isMatchingCtx ? (cuadrixContext?.screenSnapshot ?? {}) : {};
            return {
              view: 'schedule' as const,
              label: 'Horario actual',
              route: p,
              schoolSlug,
              offeringIds: activeOfferingIds,
              screenSnapshot: {
                ...baseSnap,
                scopedSubjectIds: selectedSubjectIds.slice(0, 14),
                comparingSchedules: compareScheduleIds.length >= 2,
                compareScheduleIds: compareScheduleIds.slice(0, 2),
                onlyWithQuota: generator.onlyWithQuota,
                ...snapFromResults,
              },
            };
          }
          if (p.startsWith('/app/generador/opciones')) {
            return {
              view: 'general' as const,
              label: 'Ajustes del generador',
              route: p,
              schoolSlug,
              screenSnapshot: {
                ...baseSnap,
                onlyWithQuota: generator.onlyWithQuota,
                considerHelpers: generator.considerHelpers,
                systemWeight: generator.systemWeight,
                maxFreeBlocks: generator.maxFreeBlocks,
                minClassesPerDay: generator.minClassesPerDay,
                maxClassesPerDay: generator.maxClassesPerDay,
                forcedProfessors: generator.whitelistInstructorIds.length,
                blockedProfessors: generator.blacklistInstructorIds.length,
              },
            };
          }
          if (p.startsWith('/app/catalogo')) {
            return {
              view: 'catalog' as const,
              label: 'Catálogo de profesores',
              route: p,
              schoolSlug,
              subjectId: cuadrixContext?.subjectId ?? undefined,
              screenSnapshot: {
                ...baseSnap,
                ...(cuadrixContext?.route === '/app/catalogo' ? cuadrixContext.screenSnapshot : {}),
                query: catalogFilters.query || undefined,
                onlyWithCedula: catalogFilters.onlyWithCedula,
                onlyWithQuota: catalogFilters.onlyWithQuota,
                excludeHelpers: catalogFilters.excludeHelpers,
                comparingProfessors: compareProfessorIds.length >= 2,
                compareProfessorIds: compareProfessorIds.slice(0, 2),
              },
            };
          }
          if (p.startsWith('/app/colecciones')) {
            return {
              view: 'general' as const,
              label: 'Colecciones e historial',
              route: p,
              schoolSlug,
              screenSnapshot: {
                ...baseSnap,
                foldersCount: scheduleFolders.length,
                savedSchedulesCount: savedSchedules.length,
              },
            };
          }
          return {
            view: 'general' as const,
            label: cuadrixContext?.route || p || 'General',
            route: cuadrixContext?.route || p,
            schoolSlug,
            offeringIds: cuadrixContext?.offeringIds ?? [],
            screenSnapshot: baseSnap,
          };
        })()}
        chats={cuadrixChats}
        activeChatId={activeCuadrixChatId}
        onCreateChat={(title) => createCuadrixChat(title).id}
        onSelectChat={selectCuadrixChat}
        onRenameChat={renameCuadrixChat}
        onDeleteChat={deleteCuadrixChat}
        onAppendMessage={appendCuadrixMessage}
        onUpdateMessage={updateCuadrixMessage}
        onUpdateContextLog={updateCuadrixContextLog}
        getAuthToken={() => Promise.resolve(getGoogleIdToken())}
        onSilentReauth={handleSilentReauth}
        onReconnectLogin={handleReconnectLogin}
        userPhoto={userPhoto}
        userName={userName}
      />

      <FirstOpenModal open={!firstOpenSeen} onDismiss={markFirstOpenSeen} />
    </div>
  );
};

const AppRoutes: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    isUnlocked,
    userEmail,
    activeSchoolSlug,
    schoolMeta,
    schools,
    setAuthUser,
    setUnlocked,
    setSchools,
    setActiveSchoolSlug,
    setSchoolMeta,
    setLoadingSchool,
    setLastQuotaPoll,
    triggerSyncPulse,
  } = useAppStore();

  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [workerReady, setWorkerReady] = useState(false);
  const [hydrateError, setHydrateError] = useState<string | null>(null);
  const [hydrateRetry, setHydrateRetry] = useState(0);

  // Google Analytics 4 initialization & SPA route tracking
  useEffect(() => {
    initAnalytics();
  }, []);

  useEffect(() => {
    trackPageView(`${location.pathname}${location.search}`);
  }, [location.pathname, location.search]);

  useEffect(() => {
    void setAnalyticsUser(isUnlocked ? userEmail : null);
  }, [isUnlocked, userEmail]);

  // Restore key & school on mount before ANY app tab mounts (eliminates cold-start worker race)
  useEffect(() => {
    if (!isUnlocked) {
      setWorkerReady(false);
      setHydrateError(null);
      return;
    }
    let cancelled = false;

    const hydrate = async () => {
      setHydrateError(null);
      let lastErr: unknown = null;

      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const manifest = await vaultClient.fetchSchoolsManifest();
          if (cancelled) return;
          setSchools(manifest);

          const defaultSlug = (activeSchoolSlug ||
            manifest[0]?.slug ||
            'fingenieria') as SchoolSlug;

          let restored = false;
          const savedKid = localStorage.getItem('cuadria_data_kid');
          if (savedKid) {
            restored = await vaultClient.restoreKeyFromDb(savedKid);
          }
          if (!restored) {
            restored = await vaultClient.restoreLatestKeyFromDb();
          }
          if (!restored) {
            const validToken = getGoogleIdToken();
            if (validToken || !isLocalDevHost()) {
              const unlockHeaders: Record<string, string> = {
                'Content-Type': 'application/json',
              };
              if (validToken) {
                unlockHeaders.Authorization = `Bearer ${validToken}`;
              }
              const unlockRes = await fetch('/api/session/unlock', {
                method: 'POST',
                credentials: 'same-origin',
                headers: unlockHeaders,
                body: JSON.stringify(validToken ? { idToken: validToken } : {}),
              });
              if (unlockRes.ok) {
                const unlock = (await unlockRes.json()) as UnlockPayload;
                const rawKey = unlock.key_b64 ?? unlock.key;
                if (rawKey && unlock.kid) {
                  restored = await vaultClient.setUnlockKey(unlock.kid, rawKey);
                  localStorage.setItem('cuadria_data_kid', unlock.kid);
                }
              }
            } else if (isLocalDevHost()) {
              const unlock = await fetchDevUnlock();
              const rawKey = unlock.key_b64 ?? unlock.key;
              if (rawKey && unlock.kid) {
                restored = await vaultClient.setUnlockKey(unlock.kid, rawKey);
                localStorage.setItem('cuadria_data_kid', unlock.kid);
              }
            }
          }

          if (!cancelled && !restored && !isLocalDevHost()) {
            setUnlocked(false);
            setWorkerReady(false);
            navigate('/login', { replace: true });
            return;
          }

          if (!cancelled && restored) {
            const currentEmail = useAppStore.getState().userEmail;
            // 0. Pull latest remote chats/profile on app restore (uses Bearer OR 30-day HttpOnly cookie!)
            if (currentEmail) {
              try {
                const remote = await pullRemoteProfileIfStale(currentEmail, 0);
                if (!cancelled && remote?.state) {
                  const st = useAppStore.getState();
                  const mergedDeleted = mergeTombstones(
                    st.deletedCuadrixChatIds,
                    remote.state.deletedCuadrixChatIds
                  );
                  const merged = remote.state.cuadrixChats
                    ? mergeCuadrixChats(st.cuadrixChats, remote.state.cuadrixChats, mergedDeleted)
                    : st.cuadrixChats;
                  useAppStore.getState().hydrateFromProfile({
                    cuadrixChats: merged,
                    deletedCuadrixChatIds: mergedDeleted,
                  });
                }
              } catch {
                // Non-fatal offline
              }
            }
            // 1. Restore cached encrypted sem4 bundle FIRST (works even if 1h Google ID token expired!)
            if (isEmailWhitelisted(currentEmail)) {
              try {
                await vaultClient.restoreRestrictedSem4FromDb();
              } catch {
                // Non-fatal
              }
            }

            // 2. Refresh sem4 from server (uses Bearer OR 30-day HttpOnly cookie)
            const activeIdToken = getGoogleIdToken();
            if (activeIdToken || !isLocalDevHost()) {
              try {
                const sem4Headers: Record<string, string> = {};
                if (activeIdToken) {
                  sem4Headers.Authorization = `Bearer ${activeIdToken}`;
                }
                const sem4Res = await fetch('/api/restricted/sem4', {
                  method: 'GET',
                  credentials: 'same-origin',
                  headers: sem4Headers,
                });
                if (sem4Res.ok) {
                  const sem4Payload = (await sem4Res.json()) as {
                    key_b64?: string;
                    envelope?: { iv: string; ct: string };
                  };
                  if (sem4Payload.key_b64 && sem4Payload.envelope) {
                    await vaultClient.setRestrictedSem4Bundle(
                      sem4Payload.key_b64,
                      sem4Payload.envelope
                    );
                  }
                } else if (sem4Res.status === 403) {
                  await vaultClient.clearRestrictedSem4Bundle();
                }
              } catch {
                // Non-fatal if restricted check fails offline
              }
            }

            const alreadyLoaded = await vaultClient.isSchoolLoaded(defaultSlug);
            if (!alreadyLoaded) {
              setLoadingSchool(true, null);
              let meta;
              try {
                meta = await vaultClient.loadSchool(defaultSlug);
              } catch (loadErr) {
                // Self-heal if stored key is stale or mismatched with a newly exported encrypted bundle
                const msg = loadErr instanceof Error ? loadErr.message : '';
                const isKeyIssue =
                  msg.includes('No hay llave') ||
                  msg.includes('OperationError') ||
                  msg.includes('decrypt') ||
                  msg.includes('descifrado');
                if (isKeyIssue) {
                  let refreshed = false;
                  const tok = getGoogleIdToken();
                  if (tok) {
                    const uRes = await fetch('/api/session/unlock', {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${tok}`,
                      },
                      body: JSON.stringify({ idToken: tok }),
                    });
                    if (uRes.ok) {
                      const u = (await uRes.json()) as UnlockPayload;
                      const rk = u.key_b64 ?? u.key;
                      if (rk && u.kid) {
                        refreshed = await vaultClient.setUnlockKey(u.kid, rk);
                        localStorage.setItem('cuadria_data_kid', u.kid);
                      }
                    }
                  } else if (isLocalDevHost()) {
                    const u = await fetchDevUnlock();
                    const rk = u.key_b64 ?? u.key;
                    if (rk && u.kid) {
                      refreshed = await vaultClient.setUnlockKey(u.kid, rk);
                      localStorage.setItem('cuadria_data_kid', u.kid);
                    }
                  }
                  if (refreshed) {
                    meta = await vaultClient.loadSchool(defaultSlug);
                  } else {
                    throw loadErr;
                  }
                } else {
                  throw loadErr;
                }
              }
              if (!cancelled) {
                setActiveSchoolSlug(defaultSlug);
                setSchoolMeta(meta);
                triggerSyncPulse();
              }
            }

            const confirmed = await vaultClient.isSchoolLoaded(defaultSlug);
            if (!confirmed) {
              throw new Error('No se pudo cargar la facultad en el worker.');
            }
            if (!cancelled) {
              setWorkerReady(true);
            }
            return;
          }
        } catch (err) {
          lastErr = err;
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 350));
          }
        } finally {
          if (!cancelled) setLoadingSchool(false);
        }
      }

      if (!cancelled) {
        const msg =
          lastErr instanceof Error
            ? lastErr.message
            : 'No se pudo cargar tu facultad.';
        setHydrateError(msg);
      }
    };

    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [isUnlocked, hydrateRetry]); // eslint-disable-line react-hooks/exhaustive-deps

  // Live quota polling every 90s when visible
  useEffect(() => {
    if (!isUnlocked || !activeSchoolSlug) return;
    const activeSchool = schools.find((s) => s.slug === activeSchoolSlug);
    if (!activeSchool?.quota_realtime_supported) return;

    const poll = async () => {
      if (document.visibilityState !== 'visible') return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      try {
        const res = await vaultClient.refreshQuotas(activeSchoolSlug);
        setLastQuotaPoll(Date.now());
        if (res.newlyZeroSeatLabels && res.newlyZeroSeatLabels.length > 0) {
          toast.warning(
            `Se agotó el cupo en ${res.newlyZeroSeatLabels.length} grupo(s) recientemente.`
          );
        }
      } catch {
        // Ignore transient network errors
      }
    };

    const timer = setInterval(() => void poll(), 90_000);
    return () => clearInterval(timer);
  }, [isUnlocked, activeSchoolSlug, schools, setLastQuotaPoll]);

  const completeUnlock = useCallback(
    async (
      unlock: UnlockResponse,
      user: { email: string; name?: string; photo?: string }
    ) => {
      const rawKey = unlock.key_b64 ?? unlock.key;
      if (!rawKey || !unlock.kid) {
        throw new Error('Respuesta de desbloqueo inválida.');
      }
      await vaultClient.setUnlockKey(unlock.kid, rawKey);
      try {
        localStorage.setItem('cuadria_data_kid', unlock.kid);
      } catch {
        // ignore
      }
      const manifest = await vaultClient.fetchSchoolsManifest();
      setSchools(manifest);
      setAuthUser(user);
      setUnlocked(true);

      // Server-side impenetrable gate: fetch & decrypt FI Comp 2023 Sem 4 ONLY if whitelisted
      const activeIdToken = getGoogleIdToken();
      if (activeIdToken && unlock.whitelistedSem4 !== false) {
        try {
          const sem4Res = await fetch('/api/restricted/sem4', {
            method: 'GET',
            headers: { Authorization: `Bearer ${activeIdToken}` },
          });
          if (sem4Res.ok) {
            const sem4Payload = (await sem4Res.json()) as {
              key_b64?: string;
              envelope?: { iv: string; ct: string };
            };
            if (sem4Payload.key_b64 && sem4Payload.envelope) {
              await vaultClient.setRestrictedSem4Bundle(
                sem4Payload.key_b64,
                sem4Payload.envelope
              );
            }
          } else {
            await vaultClient.clearRestrictedSem4Bundle();
          }
        } catch {
          await vaultClient.clearRestrictedSem4Bundle();
        }
      } else {
        await vaultClient.clearRestrictedSem4Bundle();
      }

      // Pull ultra-compressed Google-synced profile once on unlock & merge with tombstones
      const remote = await pullRemoteProfile(user.email);
      if (remote?.state) {
        const st = useAppStore.getState();
        const mergedDeleted = mergeTombstones(
          st.deletedCuadrixChatIds,
          remote.state.deletedCuadrixChatIds
        );
        const mergedState = {
          ...remote.state,
          deletedCuadrixChatIds: mergedDeleted,
          cuadrixChats: remote.state.cuadrixChats
            ? mergeCuadrixChats(st.cuadrixChats, remote.state.cuadrixChats, mergedDeleted)
            : st.cuadrixChats,
        };
        useAppStore.getState().hydrateFromProfile(mergedState as unknown as Parameters<ReturnType<typeof useAppStore.getState>['hydrateFromProfile']>[0]);
      }

      const hydratedSlug = useAppStore.getState().activeSchoolSlug;
      const initialSlug = (hydratedSlug || activeSchoolSlug || 'fingenieria') as SchoolSlug;
      try {
        setLoadingSchool(true, null);
        const meta = await vaultClient.loadSchool(initialSlug);
        setActiveSchoolSlug(initialSlug);
        setSchoolMeta(meta);
        setWorkerReady(true);
      } finally {
        setLoadingSchool(false);
      }

      triggerSyncPulse();

      const pendingHash = sessionStorage.getItem('cuadria_pending_hash');
      if (pendingHash) {
        sessionStorage.removeItem('cuadria_pending_hash');
        navigate(`/open${pendingHash}`, { replace: true });
      } else {
        const savedRoute = localStorage.getItem('cuadria_last_route');
        const fallback =
          useAppStore.getState().selectedSubjectIds.length > 0
            ? '/app/generador/opciones'
            : '/app/generador/facultad';
        navigate(savedRoute && savedRoute.startsWith('/app/') ? savedRoute : fallback, {
          replace: true,
        });
      }
    },
    [
      activeSchoolSlug,
      navigate,
      setActiveSchoolSlug,
      setAuthUser,
      setLoadingSchool,
      setSchoolMeta,
      setSchools,
      setUnlocked,
      triggerSyncPulse,
    ]
  );

  const handleGoogleCredential = useCallback(
    async (idToken: string, turnstileToken?: string) => {
      setLoginLoading(true);
      setLoginError(null);
      try {
        const res = await fetch('/api/session/unlock', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify(
            turnstileToken ? { idToken, turnstileToken } : { idToken }
          ),
        });
        if (!res.ok) {
          const detail = await res.json().catch(() => ({} as { error?: string }));
          throw new Error(detail.error || `Error al verificar Google Sign-In (${res.status})`);
        }
        const unlock = (await res.json()) as UnlockResponse;
        const claims = unlock.user ?? decodeGoogleIdTokenPayload(idToken);
        saveGoogleIdToken(idToken);
        await completeUnlock(unlock, {
          email: claims.email,
          name: claims.name || claims.email.split('@')[0],
          photo: claims.picture ?? undefined,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'No se pudo iniciar sesión con Google.';
        setLoginError(msg);
        toast.error(msg);
        throw err;
      } finally {
        setLoginLoading(false);
      }
    },
    [completeUnlock]
  );

  const handleLogin = useCallback(async () => {
    setLoginLoading(true);
    setLoginError(null);
    try {
      if (isLocalDevHost()) {
        const unlock = await fetchDevUnlock();
        await completeUnlock(unlock, {
          email: 'estudiante@unam.mx',
          name: 'Estudiante Local (Dev)',
        });
      } else {
        throw new Error(
          'Configura VITE_GOOGLE_CLIENT_ID en Cloudflare Pages para habilitar Google Login.'
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo iniciar sesión.';
      setLoginError(msg);
      toast.error(msg);
    } finally {
      setLoginLoading(false);
    }
  }, [completeUnlock]);

  const selectedSubjectIds = useAppStore((s) => s.selectedSubjectIds);
  const setSyncStatus = useAppStore((s) => s.setSyncStatus);

  // Download & cache encrypted professor insight buckets on-demand for selected subjects
  useEffect(() => {
    if (!isUnlocked || !workerReady || !schoolMeta || selectedSubjectIds.length === 0) return;
    let cancelled = false;
    void vaultClient
      .ensureInsightsForSubjects(selectedSubjectIds)
      .then((res) => {
        if (cancelled) return;
        if (res.newlyLoaded > 0) {
          toast.success('Aplicación lista para usar sin internet', {
            description: 'Los análisis de tus materias quedaron guardados en tu dispositivo.',
          });
        }
      })
      .catch(() => {
        // Non-fatal if offline or partial network; IndexedDB fallback handles cached buckets
      });
    return () => {
      cancelled = true;
    };
  }, [isUnlocked, workerReady, schoolMeta, selectedSubjectIds]);

  // Automatic ultra-compressed, debounced + throttled Google profile sync
  useEffect(() => {
    if (!isUnlocked) return;
    const pickSyncable = (): SyncableProfileState => {
      const s = useAppStore.getState();
      return {
        activeSchoolSlug: s.activeSchoolSlug,
        activeCareerId: s.activeCareerId,
        activePlanId: s.activePlanId,
        activeSemester: s.activeSemester,
        firstOpenSeen: s.firstOpenSeen,
        selectedSubjectIds: s.selectedSubjectIds,
        subjectTiers: s.subjectTiers,
        subjectColors: s.subjectColors,
        generator: s.generator as unknown as SyncableProfileState['generator'],
        catalogFilters: s.catalogFilters as unknown as Record<string, unknown>,
        catalogSortBy: s.catalogSortBy,
        catalogSortDir: s.catalogSortDir,
        scheduleFolders: s.scheduleFolders,
        savedSchedules: s.savedSchedules,
        savedLists: s.savedLists,
        lastUsedListId: s.lastUsedListId,
        savedPresets: s.savedPresets,
        historySettings: s.historySettings as unknown as Record<string, unknown>,
        history: s.history,
        profileWidgetOrder: s.profileWidgetOrder,
        cuadrixChats: s.cuadrixChats,
        deletedCuadrixChatIds: s.deletedCuadrixChatIds,
        activeCuadrixChatId: s.activeCuadrixChatId,
        compareScheduleIds: s.compareScheduleIds,
        compareProfessorIds: s.compareProfessorIds,
      };
    };

    // Register OCC conflict merge handler (tombstone-aware!)
    setProfileConflictHandler((remoteState) => {
      const s = useAppStore.getState();
      const mergedDeleted = mergeTombstones(
        s.deletedCuadrixChatIds,
        remoteState.deletedCuadrixChatIds
      );
      const mergedChats = remoteState.cuadrixChats
        ? mergeCuadrixChats(s.cuadrixChats, remoteState.cuadrixChats, mergedDeleted)
        : s.cuadrixChats;
      useAppStore.getState().hydrateFromProfile({
        cuadrixChats: mergedChats,
        deletedCuadrixChatIds: mergedDeleted,
      });
      return {
        ...pickSyncable(),
        cuadrixChats: mergedChats,
        deletedCuadrixChatIds: mergedDeleted,
      };
    });

    // BroadcastChannel publisher + dirty-check to skip deflateSync on UI-only/streaming updates
    let lastChatSig = chatsSignature(useAppStore.getState().cuadrixChats);
    let lastDelCount = Object.keys(useAppStore.getState().deletedCuadrixChatIds ?? {}).length;
    let bc: BroadcastChannel | null =
      typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('cuadria-sync') : null;

    const unsub = useAppStore.subscribe((state, prev) => {
      // Skip streaming token ticks to save CPU & avoid unnecessary deflateSync
      const isStreamingNow = state.cuadrixChats.some((c) =>
        c.messages.some((m) => m.streaming)
      );
      if (isStreamingNow) return;

      // Fast reference equality check: ignore pure UI mutations (syncStatus, cuadrixContext, etc.)
      const syncSliceChanged =
        state.activeSchoolSlug !== prev.activeSchoolSlug ||
        state.activeCareerId !== prev.activeCareerId ||
        state.activePlanId !== prev.activePlanId ||
        state.activeSemester !== prev.activeSemester ||
        state.selectedSubjectIds !== prev.selectedSubjectIds ||
        state.subjectTiers !== prev.subjectTiers ||
        state.subjectColors !== prev.subjectColors ||
        state.generator !== prev.generator ||
        state.catalogFilters !== prev.catalogFilters ||
        state.catalogSortBy !== prev.catalogSortBy ||
        state.catalogSortDir !== prev.catalogSortDir ||
        state.scheduleFolders !== prev.scheduleFolders ||
        state.savedSchedules !== prev.savedSchedules ||
        state.savedLists !== prev.savedLists ||
        state.savedPresets !== prev.savedPresets ||
        state.history !== prev.history ||
        state.cuadrixChats !== prev.cuadrixChats ||
        state.deletedCuadrixChatIds !== prev.deletedCuadrixChatIds ||
        state.activeCuadrixChatId !== prev.activeCuadrixChatId ||
        state.compareScheduleIds !== prev.compareScheduleIds ||
        state.compareProfessorIds !== prev.compareProfessorIds;
      if (!syncSliceChanged) return;

      const curChatSig = chatsSignature(state.cuadrixChats);
      const curDelCount = Object.keys(state.deletedCuadrixChatIds ?? {}).length;
      if (bc && (curChatSig !== lastChatSig || curDelCount !== lastDelCount)) {
        lastChatSig = curChatSig;
        lastDelCount = curDelCount;
        bc.postMessage({
          type: 'chats',
          chats: state.cuadrixChats,
          deleted: state.deletedCuadrixChatIds,
        });
      }

      const email = state.userEmail;
      scheduleProfilePush(pickSyncable(), email, (status) => {
        setSyncStatus(status);
        if (status === 'synced') {
          window.setTimeout(() => {
            if (useAppStore.getState().syncStatus === 'synced') {
              setSyncStatus('idle');
            }
          }, 1500);
        }
      });
    });

    const onHide = () => {
      if (document.visibilityState === 'hidden') flushProfilePush();
    };
    const onPageHide = () => flushProfilePush();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      setProfileConflictHandler(null);
      bc?.close();
      unsub();
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [isUnlocked, setSyncStatus]);
  const storedLastRoute =
    typeof window !== 'undefined' ? localStorage.getItem('cuadria_last_route') : null;
  const defaultAppRoute =
    storedLastRoute && storedLastRoute.startsWith('/app/')
      ? storedLastRoute
      : activeSchoolSlug && selectedSubjectIds.length > 0
        ? '/app/generador/opciones'
        : '/app/generador/facultad';

  const smartEntry =
    isStandalonePWA() || isUnlocked ? (
      <Navigate to={defaultAppRoute} replace />
    ) : (
      <LandingPage />
    );

  return (
    <Routes>
      <Route path="/" element={smartEntry} />
      <Route path="/welcome" element={<LandingPage />} />
      <Route
        path="/login"
        element={
          isUnlocked ? (
            <Navigate to={defaultAppRoute} replace />
          ) : (
            <LoginPage
              onGoogleCredential={handleGoogleCredential}
              onLogin={handleLogin}
              loading={loginLoading}
              error={loginError}
            />
          )
        }
      />
      <Route path="/creditos" element={<CreditsPage />} />
      <Route path="/terminos" element={<TermsPage />} />
      <Route path="/privacidad" element={<PrivacyPage />} />
      <Route path="/open" element={<OpenLinkPage />} />

      {/* Protected App Routes */}
      <Route
        path="/app/generador"
        element={
          <Navigate
            to={
              activeSchoolSlug && selectedSubjectIds.length > 0
                ? '/app/generador/opciones'
                : '/app/generador/facultad'
            }
            replace
          />
        }
      />
      <Route
        path="/app/guardados"
        element={<Navigate to="/app/colecciones" replace />}
      />
      <Route
        path="/app/*"
        element={
          isUnlocked ? (
            workerReady ? (
              <KeepAliveAppShell />
            ) : (
              <div className="flex min-h-[100dvh] flex-col items-center justify-center gap-4 bg-[var(--bg-canvas)] px-6 text-center text-[var(--text-primary)]">
                <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--border-hairline)] border-t-[var(--accent-gold)]" />
                {hydrateError ? (
                  <>
                    <p className="max-w-xs text-sm text-[var(--text-secondary)]">
                      {hydrateError}
                    </p>
                    <button
                      type="button"
                      onClick={() => setHydrateRetry((n) => n + 1)}
                      className="rounded-lg bg-[var(--accent-ivory)] px-4 py-2 text-xs font-semibold text-[var(--text-on-ivory)]"
                    >
                      Reintentar
                    </button>
                  </>
                ) : (
                  <p className="text-xs text-[var(--text-muted)]">
                    Cargando tu facultad…
                  </p>
                )}
              </div>
            )
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
};

const getTabIndex = (pathname: string): number | null => {
  if (pathname.startsWith('/app/colecciones')) return 2;
  if (pathname.startsWith('/app/catalogo')) return 1;
  if (pathname.startsWith('/app/generador')) return 0;
  return null;
};

interface TabProfileOverlayState {
  instructorId: string;
  fromResults: boolean;
  subjectName?: string;
  subjectColorHex?: string;
}

const KeepAliveAppShell: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const isProfileRoute = location.pathname.startsWith('/app/profesor/');
  const routeTabIndex = getTabIndex(location.pathname);

  // Persist the exact route across browser/tab restarts (reusing keep-alive mindset)
  useEffect(() => {
    if (!location.pathname.startsWith('/app/')) return;
    try {
      localStorage.setItem('cuadria_last_route', location.pathname);
    } catch {
      // Ignore storage quota errors
    }
  }, [location.pathname]);

  const profileInstructorId = isProfileRoute
    ? location.pathname.replace(/^\/app\/profesor\/?/, '').split('/')[0] || null
    : null;
  const profileNavState = isProfileRoute
    ? ((location.state ?? null) as {
        fromResults?: boolean;
        subjectName?: string;
        subjectColorHex?: string;
      } | null)
    : null;
  const profileTargetSlot: 0 | 1 | null = isProfileRoute
    ? profileNavState?.fromResults
      ? 0
      : 1
    : null;

  // Remember the underlying tab index while on /app/profesor/:id so every tab switch
  // slides smoothly with the open profile inside its own tab slot!
  const lastTabIndexRef = React.useRef<number>(routeTabIndex ?? profileTargetSlot ?? 0);
  if (routeTabIndex !== null) {
    lastTabIndexRef.current = routeTabIndex;
  } else if (profileTargetSlot !== null) {
    lastTabIndexRef.current = profileTargetSlot;
  }
  const activeTabIndex = routeTabIndex ?? profileTargetSlot ?? lastTabIndexRef.current;

  // Per-tab keep-alive professor profile overlays (slot 0 = Generador, slot 1 = Catálogo)
  const [genProfile, setGenProfile] = useState<TabProfileOverlayState | null>(null);
  const [catProfile, setCatProfile] = useState<TabProfileOverlayState | null>(null);

  useEffect(() => {
    if (isProfileRoute && profileInstructorId) {
      const next: TabProfileOverlayState = {
        instructorId: profileInstructorId,
        fromResults: Boolean(profileNavState?.fromResults),
        subjectName: profileNavState?.subjectName,
        subjectColorHex: profileNavState?.subjectColorHex,
      };
      if (profileTargetSlot === 0) {
        setGenProfile((prev) =>
          prev &&
          prev.instructorId === next.instructorId &&
          prev.fromResults === next.fromResults &&
          prev.subjectName === next.subjectName &&
          prev.subjectColorHex === next.subjectColorHex
            ? prev
            : next
        );
      } else {
        setCatProfile((prev) =>
          prev &&
          prev.instructorId === next.instructorId &&
          prev.fromResults === next.fromResults &&
          prev.subjectName === next.subjectName &&
          prev.subjectColorHex === next.subjectColorHex
            ? prev
            : next
        );
      }
      return;
    }

    if (location.pathname.startsWith('/app/generador')) {
      setGenProfile(null);
    } else if (location.pathname.startsWith('/app/catalogo')) {
      setCatProfile(null);
    }
  }, [
    isProfileRoute,
    location.pathname,
    profileInstructorId,
    profileNavState?.fromResults,
    profileNavState?.subjectColorHex,
    profileNavState?.subjectName,
    profileTargetSlot,
  ]);

  // Mount all 3 tabs immediately so switching keeps DOM & exact scroll positions intact
  const [visitedTabs] = useState<Set<number>>(() => new Set([0, 1, 2]));
  const tabScrollRefs = React.useRef<Array<HTMLDivElement | null>>([null, null, null]);
  const savedScrollTopsRef = React.useRef<number[]>([0, 0, 0]);
  const genProfileScrollRef = React.useRef<HTMLDivElement | null>(null);
  const catProfileScrollRef = React.useRef<HTMLDivElement | null>(null);
  const profileScrollMapRef = React.useRef<Record<string, number>>({});

  useEffect(() => {
    const el = tabScrollRefs.current[activeTabIndex];
    if (el && savedScrollTopsRef.current[activeTabIndex] > 0) {
      el.scrollTop = savedScrollTopsRef.current[activeTabIndex];
    }
  }, [activeTabIndex]);

  // Restore exact scroll position for each slot's open professor profile independently
  useEffect(() => {
    if (!genProfile) return;
    const key = `0:${genProfile.instructorId}`;
    const targetTop = profileScrollMapRef.current[key] ?? 0;
    if (targetTop <= 0) return;

    let attempts = 0;
    let rafId = 0;
    const tryRestore = () => {
      const node = genProfileScrollRef.current;
      if (!node) return;
      node.scrollTop = targetTop;
      attempts += 1;
      if (Math.abs(node.scrollTop - targetTop) > 2 && attempts < 30) {
        rafId = requestAnimationFrame(tryRestore);
      }
    };
    rafId = requestAnimationFrame(tryRestore);
    return () => cancelAnimationFrame(rafId);
  }, [genProfile]);

  useEffect(() => {
    if (!catProfile) return;
    const key = `1:${catProfile.instructorId}`;
    const targetTop = profileScrollMapRef.current[key] ?? 0;
    if (targetTop <= 0) return;

    let attempts = 0;
    let rafId = 0;
    const tryRestore = () => {
      const node = catProfileScrollRef.current;
      if (!node) return;
      node.scrollTop = targetTop;
      attempts += 1;
      if (Math.abs(node.scrollTop - targetTop) > 2 && attempts < 30) {
        rafId = requestAnimationFrame(tryRestore);
      }
    };
    rafId = requestAnimationFrame(tryRestore);
    return () => cancelAnimationFrame(rafId);
  }, [catProfile]);

  const handleTabScroll = (idx: number) => (e: React.UIEvent<HTMLDivElement>) => {
    savedScrollTopsRef.current[idx] = e.currentTarget.scrollTop;
  };

  const handleSlotProfileScroll =
    (slot: 0 | 1, instructorId: string) => (e: React.UIEvent<HTMLDivElement>) => {
      profileScrollMapRef.current[`${slot}:${instructorId}`] = e.currentTarget.scrollTop;
    };

  return (
    <AppShell>
      <div className="relative h-full md:h-[calc(100dvh-56px)] w-full overflow-hidden">
        {/* Niri-style horizontal sliding keep-alive viewport for the 3 main tabs */}
        <div
          className="flex h-full w-[300%] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
          style={{ transform: `translateX(-${activeTabIndex * (100 / 3)}%)` }}
        >
          {/* Slot 0: Generador + its own keep-alive profile overlay */}
          <div className="relative h-full w-1/3 shrink-0 overflow-hidden">
            <div
              ref={(el) => {
                tabScrollRefs.current[0] = el;
              }}
              onScroll={handleTabScroll(0)}
              className={
                location.pathname.startsWith('/app/generador/resultados')
                  ? 'h-full w-full overflow-hidden [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden'
                  : 'h-full w-full overflow-y-auto overflow-x-hidden'
              }
              aria-hidden={Boolean(genProfile)}
            >
              {visitedTabs.has(0) && <GeneratorPage />}
            </div>
            <AnimatePresence initial={false}>
              {genProfile && (
                <motion.div
                  key={`gen-profile-${genProfile.instructorId}`}
                  ref={genProfileScrollRef}
                  onScroll={handleSlotProfileScroll(0, genProfile.instructorId)}
                  initial={{ x: '100%', opacity: 0.7 }}
                  animate={{ x: 0, opacity: 1 }}
                  exit={{ x: '100%', opacity: 0.7 }}
                  transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
                  className="absolute inset-0 z-20 overflow-y-auto overflow-x-hidden bg-[var(--bg-canvas)] shadow-[-12px_0_32px_rgba(0,0,0,0.45)]"
                >
                  <ProfessorProfilePage
                    overrideInstructorId={genProfile.instructorId}
                    overrideFromResults={true}
                    overrideSubjectName={genProfile.subjectName}
                    overrideSubjectColorHex={genProfile.subjectColorHex}
                    onClose={() => navigate('/app/generador/resultados')}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Slot 1: Catálogo + its own keep-alive profile overlay */}
          <div className="relative h-full w-1/3 shrink-0 overflow-hidden">
            <div
              ref={(el) => {
                tabScrollRefs.current[1] = el;
              }}
              onScroll={handleTabScroll(1)}
              className="h-full w-full overflow-y-auto overflow-x-hidden"
              aria-hidden={Boolean(catProfile)}
            >
              {visitedTabs.has(1) && <CatalogPage />}
            </div>
            <AnimatePresence initial={false}>
              {catProfile && (
                <motion.div
                  key={`cat-profile-${catProfile.instructorId}`}
                  ref={catProfileScrollRef}
                  onScroll={handleSlotProfileScroll(1, catProfile.instructorId)}
                  initial={{ x: '100%', opacity: 0.7 }}
                  animate={{ x: 0, opacity: 1 }}
                  exit={{ x: '100%', opacity: 0.7 }}
                  transition={{ duration: 0.26, ease: [0.22, 1, 0.36, 1] }}
                  className="absolute inset-0 z-20 overflow-y-auto overflow-x-hidden bg-[var(--bg-canvas)] shadow-[-12px_0_32px_rgba(0,0,0,0.45)]"
                >
                  <ProfessorProfilePage
                    overrideInstructorId={catProfile.instructorId}
                    overrideFromResults={false}
                    overrideSubjectName={catProfile.subjectName}
                    overrideSubjectColorHex={catProfile.subjectColorHex}
                    onClose={() => navigate('/app/catalogo')}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Slot 2: Colecciones */}
          <div
            ref={(el) => {
              tabScrollRefs.current[2] = el;
            }}
            onScroll={handleTabScroll(2)}
            className="h-full w-1/3 shrink-0 overflow-y-auto overflow-x-hidden"
          >
            {visitedTabs.has(2) && <SavedPage />}
          </div>
        </div>
      </div>
    </AppShell>
  );
};

export function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
      <GlobalCompactFooter />
      <Toaster position="bottom-center" theme="dark" />
    </BrowserRouter>
  );
}

export default App;
