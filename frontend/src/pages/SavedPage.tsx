import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowDownAZ,
  Bookmark,
  Check,
  Clock,
  Copy,
  ExternalLink,
  Folder,
  FolderPlus,
  ListChecks,
  Pencil,
  RotateCcw,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  DEFAULT_FOLDER_ID,
  useAppStore,
  type StoredPreset,
} from '@/store/useAppStore';
import { vaultClient } from '@/lib/vaultClient';
import { buildShareHash } from '@/lib/sharing';
import { cn, getSchoolShortName } from '@/lib/utils';
import { FacultyIcon } from '@/components/ui/FacultyIcon';
import { GlobalFooter } from '@/components/chrome/GlobalFooter';
import type {
  HistorySettingsEntry,
  SavedScheduleEntry,
  SchoolSlug,
} from '@/types/schema';

type ColeccionesTab = 'schedules' | 'presets' | 'history';
type SortMode = 'recent' | 'alpha';

function getDayGroupLabel(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime();
  const startOfEntry = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate()
  ).getTime();
  const diffDays = Math.round((startOfToday - startOfEntry) / 86_400_000);

  if (diffDays === 0) return 'Hoy';
  if (diffDays === 1) return 'Ayer';

  return date.toLocaleDateString('es-MX', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
  });
}

function getSnapshotSubjectCount(snapshot: Record<string, unknown> | undefined): number {
  if (!snapshot) return 0;
  if (Array.isArray(snapshot.selectedSubjectIds)) {
    return snapshot.selectedSubjectIds.length;
  }
  if (Array.isArray(snapshot.subjectIds)) {
    return snapshot.subjectIds.length;
  }
  return 0;
}

export const SavedPage: React.FC = () => {
  const navigate = useNavigate();
  const {
    activeSchoolSlug,
    scheduleFolders,
    savedSchedules,
    savedPresets,
    historySettings,
    createScheduleFolder,
    renameScheduleFolder,
    deleteScheduleFolder,
    removeScheduleEntry,
    loadPreset,
    renamePreset,
    duplicatePreset,
    deletePreset,
    removeHistoryEntry,
    removeHistoryEntriesByIds,
    clearHistorySettings,
    applyConfigSnapshot,
    setActiveSchoolSlug,
    setSchoolMeta,
    setLoadingSchool,
    setPendingScheduleTarget,
    triggerSyncPulse,
  } = useAppStore();

  const [tab, setTab] = useState<ColeccionesTab>('schedules');
  const [schedulesSort, setSchedulesSort] = useState<SortMode>('recent');
  const [presetsSort, setPresetsSort] = useState<SortMode>('recent');

  // Folder creation & rename state
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [folderDraft, setFolderDraft] = useState('');

  // Preset inline rename state
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [presetDraft, setPresetDraft] = useState('');

  const ensureSchoolLoaded = async (slug: SchoolSlug | null | undefined) => {
    if (!slug || slug === activeSchoolSlug) return;
    setLoadingSchool(true, null);
    try {
      const meta = await vaultClient.loadSchool(slug);
      setActiveSchoolSlug(slug);
      setSchoolMeta(meta);
    } catch {
      setActiveSchoolSlug(slug);
    } finally {
      setLoadingSchool(false);
    }
  };

  const copyShareUrl = async (
    prefix: 's' | 'p',
    payload: unknown,
    label: string
  ) => {
    try {
      const hash = buildShareHash(prefix, payload);
      const url = `${window.location.origin}/open${hash}`;
      await navigator.clipboard.writeText(url);
      toast.success(`Enlace para compartir "${label}" copiado.`);
    } catch {
      toast.error('No se pudo copiar el enlace.');
    }
  };

  // Group saved schedules by YouTube-style folders
  const folderGroups = useMemo(() => {
    const byFolder = new Map<string, SavedScheduleEntry[]>();
    for (const folder of scheduleFolders) {
      byFolder.set(folder.id, []);
    }

    for (const entry of savedSchedules) {
      const targetId = byFolder.has(entry.listId)
        ? entry.listId
        : DEFAULT_FOLDER_ID;
      if (!byFolder.has(targetId)) byFolder.set(targetId, []);
      byFolder.get(targetId)!.push(entry);
    }

    return scheduleFolders.map((folder) => {
      const items = [...(byFolder.get(folder.id) ?? [])];
      if (schedulesSort === 'alpha') {
        items.sort((a, b) => a.name.localeCompare(b.name, 'es-MX'));
      } else {
        items.sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
      }
      return { folder, items };
    });
  }, [scheduleFolders, savedSchedules, schedulesSort]);

  // Sorted presets (Ajustes)
  const sortedPresets = useMemo(() => {
    const list = [...savedPresets];
    if (presetsSort === 'alpha') {
      list.sort((a, b) => a.name.localeCompare(b.name, 'es-MX'));
    } else {
      list.sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
    }
    return list;
  }, [savedPresets, presetsSort]);

  // History grouped by day (newest to oldest)
  const historyDayGroups = useMemo(() => {
    const sorted = [...historySettings].sort((a, b) => b.createdAt - a.createdAt);
    const groups: Array<{ label: string; items: HistorySettingsEntry[] }> = [];
    for (const entry of sorted) {
      const label = getDayGroupLabel(entry.createdAt);
      const last = groups[groups.length - 1];
      if (last && last.label === label) {
        last.items.push(entry);
      } else {
        groups.push({ label, items: [entry] });
      }
    }
    return groups;
  }, [historySettings]);

  const handleOpenSavedSchedule = async (entry: SavedScheduleEntry) => {
    if (entry.configSnapshot) {
      applyConfigSnapshot(entry.configSnapshot);
    }
    await ensureSchoolLoaded(entry.schoolSlug);
    setActiveSchoolSlug(entry.schoolSlug);
    setPendingScheduleTarget({
      schoolSlug: entry.schoolSlug,
      optionIndex: entry.optionIndex,
      source: 'saved',
    });
    navigate('/app/generador/resultados');
  };

  const handleCreateFolder = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    createScheduleFolder(trimmed);
    triggerSyncPulse();
    setNewFolderName('');
    setNewFolderOpen(false);
    toast.success(`Lista "${trimmed}" creada.`);
  };

  const handleCommitFolderRename = (folderId: string) => {
    const trimmed = folderDraft.trim();
    if (trimmed) {
      renameScheduleFolder(folderId, trimmed);
      triggerSyncPulse();
      toast.success('Nombre de lista actualizado.');
    }
    setEditingFolderId(null);
    setFolderDraft('');
  };

  const handleDeleteFolder = (folderId: string, folderName: string) => {
    deleteScheduleFolder(folderId);
    triggerSyncPulse();
    toast.success(`Lista "${folderName}" eliminada.`);
  };

  const handleLoadPreset = async (preset: StoredPreset) => {
    loadPreset(preset.id);
    await ensureSchoolLoaded(preset.schoolSlug);
    toast.success(`Ajuste "${preset.name}" cargado.`);
    navigate('/app/generador/opciones');
  };

  const handleCommitPresetRename = (presetId: string) => {
    const trimmed = presetDraft.trim();
    if (trimmed) {
      renamePreset(presetId, trimmed);
      triggerSyncPulse();
      toast.success('Ajuste renombrado.');
    }
    setEditingPresetId(null);
    setPresetDraft('');
  };

  const handleOpenHistoryEntry = async (entry: HistorySettingsEntry) => {
    if (entry.configSnapshot) {
      applyConfigSnapshot(entry.configSnapshot);
    }
    await ensureSchoolLoaded(entry.schoolSlug);
    setActiveSchoolSlug(entry.schoolSlug);
    toast.success('Configuración cargada desde tu historial.');
    navigate('/app/generador/opciones');
  };

  return (
    <div className="flex min-h-[calc(100dvh-92px)] flex-col md:min-h-[calc(100dvh-56px)]">
      <div className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 pb-12 sm:px-6">
        <div className="mb-5">
        <h1 className="font-display text-3xl font-semibold text-[#C2B3DA]">
          Colecciones
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Tus horarios guardados en listas, ajustes reutilizables e historial reciente.
        </p>
      </div>

      {/* 3 compact sub-tabs — fits 100% width with zero horizontal scrolling on mobile */}
      <div className="mb-5 grid grid-cols-3 border-b border-[var(--border-hairline)] sm:flex sm:gap-7">
        {[
          {
            key: 'schedules' as const,
            label: 'Guardados',
            count: savedSchedules.length,
            icon: ListChecks,
          },
          {
            key: 'presets' as const,
            label: 'Ajustes',
            count: savedPresets.length,
            icon: Bookmark,
          },
          {
            key: 'history' as const,
            label: 'Historial',
            count: historySettings.length,
            icon: Clock,
          },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={cn(
                'relative inline-flex items-center justify-center gap-1 sm:gap-2 pb-2.5 px-1 text-xs sm:text-sm font-medium transition-colors min-w-0',
                active
                  ? 'text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              <Icon
                className={cn(
                  'h-4 w-4',
                  active ? 'text-[var(--accent-gold)]' : 'text-[var(--text-muted)]'
                )}
                strokeWidth={1.5}
              />
              <span>{item.label}</span>
              <span className="font-mono text-xs tabular-nums text-[var(--text-muted)]">
                ({item.count})
              </span>
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute right-0 bottom-0 left-0 h-[2px] bg-[var(--accent-gold)]"
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Tab 1: Horarios guardados (YouTube-style folder lists) */}
      {tab === 'schedules' && (
        <div className="space-y-5">
          {/* Controls bar: sort toggle + create folder */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setSchedulesSort('recent')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors',
                  schedulesSort === 'recent'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                <Clock className="h-3.5 w-3.5" strokeWidth={1.5} />
                Más recientes
              </button>
              <button
                type="button"
                onClick={() => setSchedulesSort('alpha')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors',
                  schedulesSort === 'alpha'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                <ArrowDownAZ className="h-3.5 w-3.5" strokeWidth={1.5} />
                Alfabético
              </button>
            </div>

            {newFolderOpen ? (
              <form
                onSubmit={handleCreateFolder}
                className="flex items-center gap-1.5"
              >
                <input
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="Nombre de la lista…"
                  autoFocus
                  maxLength={60}
                  className="w-48 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-gold)] focus:outline-none"
                />
                <button
                  type="submit"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent-ivory)] text-[var(--text-on-ivory)] hover:opacity-90"
                  aria-label="Confirmar nueva lista"
                >
                  <Check className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNewFolderOpen(false);
                    setNewFolderName('');
                  }}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  aria-label="Cancelar"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setNewFolderOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)]"
              >
                <FolderPlus className="h-3.5 w-3.5 text-[var(--accent-gold)]" strokeWidth={1.5} />
                Nueva lista
              </button>
            )}
          </div>

          {savedSchedules.length === 0 && scheduleFolders.length <= 1 ? (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-6 py-14 text-center">
              <p className="font-display text-lg text-[var(--text-primary)]">
                Aún no tienes horarios guardados
              </p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Guarda tus opciones favoritas desde los resultados del Generador para organizarlas
                en listas y volver a abrirlas con sus ajustes exactos.
              </p>
              <button
                type="button"
                onClick={() => navigate('/app/generador/facultad')}
                className="mt-4 rounded-lg bg-[var(--accent-ivory)] px-4 py-2 text-xs font-semibold text-[var(--text-on-ivory)] hover:opacity-90"
              >
                Ir al Generador
              </button>
            </div>
          ) : (
            folderGroups.map(({ folder, items }) => {
              const isEditing = editingFolderId === folder.id;

              return (
                <section
                  key={folder.id}
                  className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
                >
                  {/* Folder header */}
                  <div className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-3">
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <Folder
                        className="h-4 w-4 shrink-0 text-[var(--accent-gold)]"
                        strokeWidth={1.5}
                      />
                      {isEditing ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            handleCommitFolderRename(folder.id);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-1.5"
                        >
                          <input
                            type="text"
                            value={folderDraft}
                            onChange={(e) => setFolderDraft(e.target.value)}
                            autoFocus
                            maxLength={60}
                            className="w-full max-w-xs rounded-md border border-[var(--accent-gold)] bg-[var(--bg-elevated)] px-2.5 py-1 text-sm text-[var(--text-primary)] focus:outline-none"
                          />
                          <button
                            type="submit"
                            className="rounded-md p-1 text-[var(--status-open)] hover:bg-[var(--bg-elevated)]"
                            aria-label="Guardar nombre"
                          >
                            <Check className="h-4 w-4" strokeWidth={1.5} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingFolderId(null)}
                            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]"
                            aria-label="Cancelar edición"
                          >
                            <X className="h-4 w-4" strokeWidth={1.5} />
                          </button>
                        </form>
                      ) : (
                        <>
                          <h2 className="truncate font-display text-lg font-semibold text-[var(--text-primary)]">
                            {folder.name}
                          </h2>
                          <span className="shrink-0 font-mono text-xs tabular-nums text-[var(--text-muted)]">
                            {items.length}
                          </span>
                        </>
                      )}
                    </div>

                    {!isEditing && (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingFolderId(folder.id);
                            setFolderDraft(folder.name);
                          }}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                          title="Renombrar lista"
                          aria-label={`Renombrar lista ${folder.name}`}
                        >
                          <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteFolder(folder.id, folder.name)}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--status-conflict)]"
                          title="Eliminar lista"
                          aria-label={`Eliminar lista ${folder.name}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Folder items */}
                  {items.length === 0 ? (
                    <div className="px-4 py-6 text-center text-xs text-[var(--text-muted)]">
                      Esta lista está vacía. Guarda un horario desde Resultados y selecciónala.
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--border-hairline)]">
                      {items.map((entry) => (
                        <div
                          key={entry.id}
                          className="flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-[var(--bg-elevated)]/40 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <button
                            type="button"
                            onClick={() => void handleOpenSavedSchedule(entry)}
                            className="min-w-0 flex-1 text-left"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate font-display text-base font-semibold text-[var(--text-primary)] hover:text-[var(--accent-gold)]">
                                {entry.name}
                              </span>
                              <span className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                                <FacultyIcon
                                  slug={entry.schoolSlug}
                                  className="h-3 w-3 text-[var(--accent-gold)]"
                                  strokeWidth={1.5}
                                />
                                {getSchoolShortName(entry.schoolSlug)}
                              </span>
                              <span className="rounded border border-[var(--accent-gold)]/40 bg-[var(--accent-gold-muted)] px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-[var(--accent-gold)]">
                                Opción #{entry.optionIndex}
                              </span>
                            </div>
                            <p className="mt-1 text-xs text-[var(--text-muted)]">
                              {entry.offeringIds.length} grupo
                              {entry.offeringIds.length === 1 ? '' : 's'} · Guardado el{' '}
                              <span className="font-mono tabular-nums">
                                {new Date(entry.createdAt).toLocaleDateString('es-MX', {
                                  day: 'numeric',
                                  month: 'short',
                                  year: 'numeric',
                                })}
                              </span>
                            </p>
                          </button>

                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleOpenSavedSchedule(entry)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-ivory)] px-3 py-1.5 text-xs font-semibold text-[var(--text-on-ivory)] hover:opacity-90"
                            >
                              <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.5} />
                              Abrir
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void copyShareUrl(
                                  's',
                                  {
                                    name: entry.name,
                                    schoolSlug: entry.schoolSlug,
                                    optionIndex: entry.optionIndex,
                                    offeringIds: entry.offeringIds,
                                    configSnapshot: entry.configSnapshot,
                                  },
                                  entry.name
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)]"
                            >
                              <Share2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                              Compartir
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                removeScheduleEntry(entry.id);
                                triggerSyncPulse();
                                toast.success('Horario eliminado de la lista.');
                              }}
                              className="inline-flex items-center justify-center rounded-lg border border-[var(--border-hairline)] p-1.5 text-[var(--text-muted)] hover:border-[var(--status-conflict)] hover:text-[var(--status-conflict)]"
                              aria-label={`Eliminar horario ${entry.name}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              );
            })
          )}
        </div>
      )}

      {/* Tab 2: Ajustes (formerly Presets) */}
      {tab === 'presets' && (
        <div className="space-y-4">
          {savedPresets.length > 0 && (
            <div className="flex items-center justify-start">
              <div className="inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setPresetsSort('recent')}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors',
                    presetsSort === 'recent'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  <Clock className="h-3.5 w-3.5" strokeWidth={1.5} />
                  Más recientes
                </button>
                <button
                  type="button"
                  onClick={() => setPresetsSort('alpha')}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors',
                    presetsSort === 'alpha'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  <ArrowDownAZ className="h-3.5 w-3.5" strokeWidth={1.5} />
                  Alfabético
                </button>
              </div>
            </div>
          )}

          {sortedPresets.length === 0 ? (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-6 py-14 text-center">
              <p className="font-display text-lg text-[var(--text-primary)]">
                Sin ajustes guardados
              </p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Guarda tus combinaciones de materias, filtros y restricciones desde el Generador
                para reutilizarlas después.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {sortedPresets.map((preset) => {
                const isEditing = editingPresetId === preset.id;
                const subjectCount =
                  getSnapshotSubjectCount(preset.configSnapshot) ||
                  preset.config.subjectIds.length;
                const onlyWithQuota =
                  typeof (preset.configSnapshot?.generator as Record<string, unknown> | undefined)
                    ?.onlyWithQuota === 'boolean'
                    ? Boolean(
                        (preset.configSnapshot?.generator as Record<string, unknown>)
                          .onlyWithQuota
                      )
                    : preset.config.onlyWithQuota;

                return (
                  <div
                    key={preset.id}
                    className="flex flex-col gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex-1">
                      {isEditing ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            handleCommitPresetRename(preset.id);
                          }}
                          className="flex items-center gap-1.5"
                        >
                          <input
                            type="text"
                            value={presetDraft}
                            onChange={(e) => setPresetDraft(e.target.value)}
                            autoFocus
                            maxLength={60}
                            className="w-full max-w-xs rounded-md border border-[var(--accent-gold)] bg-[var(--bg-elevated)] px-2.5 py-1 text-sm text-[var(--text-primary)] focus:outline-none"
                          />
                          <button
                            type="submit"
                            className="rounded-md p-1 text-[var(--status-open)] hover:bg-[var(--bg-elevated)]"
                            aria-label="Guardar nombre"
                          >
                            <Check className="h-4 w-4" strokeWidth={1.5} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingPresetId(null)}
                            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]"
                            aria-label="Cancelar edición"
                          >
                            <X className="h-4 w-4" strokeWidth={1.5} />
                          </button>
                        </form>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="truncate font-display text-lg font-semibold text-[var(--text-primary)]">
                            {preset.name}
                          </h2>
                          <span className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                            <FacultyIcon
                              slug={preset.schoolSlug}
                              className="h-3 w-3 text-[var(--accent-gold)]"
                              strokeWidth={1.5}
                            />
                            {getSchoolShortName(preset.schoolSlug)}
                          </span>
                        </div>
                      )}

                      <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] text-[var(--text-secondary)]">
                        <span className="rounded bg-[var(--bg-elevated)] px-2 py-0.5 tabular-nums">
                          {subjectCount} {subjectCount === 1 ? 'materia' : 'materias'}
                        </span>
                        {onlyWithQuota && (
                          <span className="rounded bg-[var(--bg-elevated)] px-2 py-0.5">
                            Solo con cupo
                          </span>
                        )}
                        <span className="rounded bg-[var(--bg-elevated)] px-2 py-0.5 font-mono tabular-nums text-[var(--text-muted)]">
                          {new Date(preset.updatedAt || preset.createdAt).toLocaleDateString(
                            'es-MX',
                            { day: 'numeric', month: 'short', year: 'numeric' }
                          )}
                        </span>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleLoadPreset(preset)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent-ivory)] px-3 py-1.5 text-xs font-semibold text-[var(--text-on-ivory)] hover:opacity-90"
                      >
                        Cargar
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPresetId(preset.id);
                          setPresetDraft(preset.name);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)]"
                        title="Renombrar ajuste"
                      >
                        <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span className="hidden sm:inline">Renombrar</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          duplicatePreset(preset.id);
                          triggerSyncPulse();
                          toast.success('Ajuste duplicado.');
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)]"
                      >
                        <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span className="hidden sm:inline">Duplicar</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void copyShareUrl(
                            'p',
                            {
                              name: preset.name,
                              schoolSlug: preset.schoolSlug,
                              config: preset.config,
                              configSnapshot: preset.configSnapshot,
                            },
                            preset.name
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-gold)]"
                      >
                        <Share2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span className="hidden sm:inline">Compartir</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          deletePreset(preset.id);
                          triggerSyncPulse();
                          toast.success('Ajuste eliminado.');
                        }}
                        className="inline-flex items-center justify-center rounded-lg border border-[var(--border-hairline)] p-1.5 text-[var(--text-muted)] hover:border-[var(--status-conflict)] hover:text-[var(--status-conflict)]"
                        aria-label={`Eliminar ajuste ${preset.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Historial (settings snapshots grouped by day, newest first) */}
      {tab === 'history' && (
        <div className="space-y-5">
          {historyDayGroups.length === 0 ? (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-6 py-14 text-center">
              <p className="font-display text-lg text-[var(--text-primary)]">
                Sin historial de generación
              </p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Cada vez que generes horarios en Cuadria, tus ajustes quedarán guardados aquí
                para que puedas restaurarlos con un clic.
              </p>
            </div>
          ) : (
            <>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    clearHistorySettings();
                    triggerSyncPulse();
                    toast.success('Historial limpiado.');
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--status-conflict)]"
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                  Limpiar historial
                </button>
              </div>

              {historyDayGroups.map((group) => (
                <section key={group.label} className="space-y-2.5">
                  <div className="flex items-center gap-3">
                    <h2 className="shrink-0 font-display text-sm font-semibold capitalize text-[var(--text-secondary)]">
                      {group.label}
                    </h2>
                    <span
                      aria-hidden="true"
                      className="h-px flex-1 bg-[var(--border-hairline)]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        removeHistoryEntriesByIds(group.items.map((e) => e.id));
                        triggerSyncPulse();
                        toast.success(`Historial de "${group.label}" eliminado.`);
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--status-conflict)]"
                      title={`Borrar día: ${group.label}`}
                    >
                      <Trash2 className="h-3 w-3" strokeWidth={1.5} />
                      Borrar día
                    </button>
                  </div>

                  <div className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] divide-y divide-[var(--border-hairline)]">
                    {group.items.map((entry) => {
                      const subjCount = getSnapshotSubjectCount(entry.configSnapshot);
                      return (
                        <div
                          key={entry.id}
                          className="flex w-full items-center justify-between gap-2 px-4 py-3 transition-colors hover:bg-[var(--bg-elevated)]/60"
                        >
                          <button
                            type="button"
                            onClick={() => void handleOpenHistoryEntry(entry)}
                            className="flex min-w-0 flex-1 items-center justify-between gap-3 text-left"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="truncate text-sm font-medium text-[var(--text-primary)]">
                                  {entry.label}
                                </span>
                                <span className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                                  <FacultyIcon
                                    slug={entry.schoolSlug}
                                    className="h-3 w-3 text-[var(--accent-gold)]"
                                    strokeWidth={1.5}
                                  />
                                  {getSchoolShortName(entry.schoolSlug)}
                                </span>
                              </div>
                              <p className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                                {new Date(entry.createdAt).toLocaleTimeString('es-MX', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}{' '}
                                · {subjCount} {subjCount === 1 ? 'materia' : 'materias'}
                              </p>
                            </div>

                            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)]">
                              <RotateCcw className="h-3.5 w-3.5 text-[var(--accent-gold)]" strokeWidth={1.5} />
                              Restaurar
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              removeHistoryEntry(entry.id);
                              triggerSyncPulse();
                              toast.success('Entrada eliminada del historial.');
                            }}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] text-[var(--text-muted)] transition-colors hover:border-[var(--status-conflict)] hover:text-[var(--status-conflict)]"
                            title="Eliminar entrada"
                            aria-label={`Eliminar entrada ${entry.label}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </>
          )}
        </div>
      )}
      </div>
      <GlobalFooter className="mt-auto pb-16 md:pb-4" />
    </div>
  );
};
