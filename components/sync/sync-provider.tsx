'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useApp } from '@/components/app-provider';
import {
  resolveSyncTargetEventId,
  SYNC_TARGETS,
  type SyncFileKey,
  type SyncTarget,
} from '@/lib/import/sync';
import {
  DEFAULT_SETTINGS,
  createFileState,
  loadFiles,
  loadFolder,
  loadSettings,
  saveFile,
  saveFolder,
  saveSettings,
  type StoredFile,
  type StoredSettings,
} from '@/lib/sync/db';
import {
  describeFileSystemError,
  inspectSyncFolder,
  pickSyncDirectory,
  queryFolderPermission,
  requestFolderPermission,
  syncSupported,
  type DirectoryHandleLike,
  type FolderPermission,
} from '@/lib/sync/fs';
import { syncFile } from '@/lib/sync/engine';

export type SyncRunReason = 'startup' | 'manual' | 'visibility' | 'focus' | 'online';

export type SyncGeneral = {
  enabled: boolean;
  running: boolean;
  lastCheckAt: number | null;
  lastSuccessAt: number | null;
  errors: string[];
  warnings: string[];
};

export type SyncFolderInfo = {
  rootName: string;
  configuredAt: number;
  permission: FolderPermission;
};

type SyncContextValue = {
  ready: boolean;
  supported: boolean;
  folder: SyncFolderInfo | null;
  files: StoredFile[];
  general: SyncGeneral;
  actionError: string | null;
  configureFolder: () => Promise<void>;
  authorize: () => Promise<void>;
  syncNow: () => Promise<void>;
  retry: () => Promise<void>;
  setEnabled: (enabled: boolean) => Promise<void>;
};

const SyncContext = createContext<SyncContextValue | null>(null);

export function useSync(): SyncContextValue {
  const context = useContext(SyncContext);
  if (!context) throw new Error('useSync deve ser usado dentro de SyncProvider.');
  return context;
}

type RestoredState = {
  supported: boolean;
  folder: (SyncFolderInfo & { handle: DirectoryHandleLike }) | null;
  settings: StoredSettings;
  files: StoredFile[];
};

/** Recupera pasta, permissão e metadados do IndexedDB. */
async function restoreState(): Promise<RestoredState> {
  if (!syncSupported()) {
    return {
      supported: false,
      folder: null,
      settings: DEFAULT_SETTINGS,
      files: [],
    };
  }
  const [storedFolder, settings, files] = await Promise.all([
    loadFolder(),
    loadSettings(),
    loadFiles(),
  ]);
  return {
    supported: true,
    folder: storedFolder
      ? {
          rootName: storedFolder.rootName,
          configuredAt: storedFolder.configuredAt,
          handle: storedFolder.handle,
          permission: await queryFolderPermission(storedFolder.handle),
        }
      : null,
    settings,
    files,
  };
}

export function SyncProvider({ children }: { children: ReactNode }) {
  const { data, actor, notify } = useApp();
  const [ready, setReady] = useState(false);
  const [supported, setSupported] = useState(false);
  const [folder, setFolder] = useState<SyncFolderInfo | null>(null);
  const [files, setFiles] = useState<StoredFile[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [general, setGeneral] = useState<SyncGeneral>({
    enabled: false,
    running: false,
    lastCheckAt: null,
    lastSuccessAt: null,
    errors: [],
    warnings: [],
  });

  const folderHandleRef = useRef<DirectoryHandleLike | null>(null);
  const settingsRef = useRef<StoredSettings>(DEFAULT_SETTINGS);
  const filesRef = useRef<Partial<Record<SyncFileKey, StoredFile>>>({});
  const runningRef = useRef(false);
  const readyRef = useRef(false);
  const lastAttemptRef = useRef(0);
  const initializedRef = useRef(false);
  const actorRef = useRef(actor);
  const eventsRef = useRef(data?.events ?? []);

  actorRef.current = actor;
  eventsRef.current = data?.events ?? [];

  const snapshotFiles = useCallback(
    () =>
      SYNC_TARGETS.map((target) => filesRef.current[target.key]).filter(
        (file): file is StoredFile => Boolean(file),
      ),
    [],
  );

  const reflectSettings = useCallback((next: StoredSettings) => {
    settingsRef.current = next;
    setGeneral((current) => ({
      ...current,
      enabled: next.enabled,
      lastCheckAt: next.lastCheckAt,
      lastSuccessAt: next.lastSuccessAt,
    }));
  }, []);

  const applySettings = useCallback(
    async (next: StoredSettings) => {
      reflectSettings(next);
      await saveSettings(next);
    },
    [reflectSettings],
  );

  const resolveEventId = useCallback((target: SyncTarget): string | null => {
    return resolveSyncTargetEventId(target, eventsRef.current);
  }, []);

  const runCheck = useCallback(
    async (reason: SyncRunReason) => {
      if (!readyRef.current || runningRef.current) return;
      const automatic = reason !== 'manual';

      if (!settingsRef.current.enabled) {
        // Sincronização desativada não executa verificação alguma, nem manual.
        if (!automatic) {
          setActionError('A sincronização está desativada. Ative-a para verificar as planilhas.');
        }
        return;
      }

      const handle = folderHandleRef.current;
      if (!handle) {
        if (!automatic) setActionError('Nenhuma pasta configurada. Use "Configurar pasta".');
        return;
      }

      const now = Date.now();
      // Foco/visibilidade podem disparar em sequência: evita leituras repetidas.
      if (automatic && now - lastAttemptRef.current < 20_000) return;
      lastAttemptRef.current = now;

      const permission = await queryFolderPermission(handle);
      if (permission === 'denied' || permission === 'prompt') {
        setFolder((current) => (current ? { ...current, permission } : current));
        setGeneral((current) => ({
          ...current,
          errors: [
            permission === 'denied'
              ? 'Permissão de leitura revogada pelo navegador. Configure a pasta novamente.'
              : 'O navegador precisa de nova autorização de leitura. Use "Autorizar acesso".',
          ],
        }));
        setFiles((current) =>
          current.map((file) => ({
            ...file,
            status: 'needs-permission',
            message: 'Aguardando autorização de acesso à pasta.',
          })),
        );
        return;
      }

      runningRef.current = true;
      setGeneral((current) => ({ ...current, running: true, errors: [], warnings: [] }));

      const errors: string[] = [];
      const warnings: string[] = [];
      let hadError = false;
      let hadReview = false;
      let importedTotal = 0;

      const writeFile = async (record: StoredFile) => {
        filesRef.current[record.key] = record;
        await saveFile(record);
        setFiles(snapshotFiles());
      };

      try {
        const inspection = await inspectSyncFolder(handle, SYNC_TARGETS);
        if (!inspection.root) {
          throw new Error(
            inspection.problems.join(' ') || 'A estrutura da pasta selecionada não foi reconhecida.',
          );
        }
        warnings.push(...inspection.problems);

        if (inspection.root !== handle) {
          const configuredAt = Date.now();
          folderHandleRef.current = inspection.root;
          await saveFolder({ rootName: inspection.root.name, configuredAt, handle: inspection.root });
          setFolder({ rootName: inspection.root.name, configuredAt, permission: 'granted' });
        }

        for (const target of SYNC_TARGETS) {
          const previous = filesRef.current[target.key];
          const entry = inspection.files.find((item) => item.target.key === target.key);

          if (!entry) {
            const message =
              inspection.problems.find(
                (problem) =>
                  problem.includes(target.fileName) || problem.includes(target.relativePath),
              ) ?? `Planilha não encontrada: ${target.relativePath}`;
            await writeFile({
              ...createFileState(target.key, previous),
              status: 'missing',
              message,
              lastCheckedAt: Date.now(),
            });
            errors.push(`${target.label}: ${message}`);
            hadError = true;
            continue;
          }

          const eventId = resolveEventId(target);
          if (!eventId) {
            const message = `Evento "${target.eventName}" não encontrado no cadastro.`;
            await writeFile({
              ...createFileState(target.key, previous),
              status: 'error',
              message,
              lastCheckedAt: Date.now(),
            });
            errors.push(`${target.label}: ${message}`);
            hadError = true;
            continue;
          }

          await writeFile({
            ...createFileState(target.key, previous),
            status: 'syncing',
            message: 'Verificando arquivo...',
            lastCheckedAt: Date.now(),
          });

          const result = await syncFile({
            target,
            handle: entry.handle,
            eventId,
            actor: actorRef.current,
            previous,
          });
          filesRef.current[target.key] = result;
          setFiles(snapshotFiles());

          if (result.status === 'synced') importedTotal += result.imported ?? 0;
          if (result.status === 'error' || result.status === 'missing') {
            hadError = true;
            errors.push(`${target.label}: ${result.message}`);
          } else if (result.status === 'review') {
            hadReview = true;
            warnings.push(`${target.label}: ${result.message}`);
          }
        }

        const finishedAt = Date.now();
        const needsAttention = hadError || hadReview;
        await applySettings({
          ...settingsRef.current,
          lastCheckAt: finishedAt,
          lastSuccessAt: needsAttention ? settingsRef.current.lastSuccessAt : finishedAt,
        });
        setGeneral((current) => ({ ...current, errors, warnings }));
        if (reason === 'manual' && importedTotal > 0) {
          notify(`${importedTotal} reserva(s) importada(s) pela sincronização.`, 'success');
        }
      } catch (error) {
        const message =
          describeFileSystemError(error);
        await applySettings({ ...settingsRef.current, lastCheckAt: Date.now() });
        setGeneral((current) => ({ ...current, errors: [message], warnings }));
      } finally {
        runningRef.current = false;
        setGeneral((current) => ({ ...current, running: false }));
      }
    },
    [applySettings, notify, resolveEventId, snapshotFiles],
  );

  // Carregamento inicial. O reset de `initializedRef` no cleanup permite que a
  // remontagem do StrictMode conclua o carregamento (senão fica "Carregando...").
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    let cancelled = false;

    (async () => {
      try {
        const restored = await restoreState();
        if (cancelled) return;

        setSupported(restored.supported);
        reflectSettings(restored.settings);
        for (const file of restored.files) filesRef.current[file.key] = file;
        setFiles(snapshotFiles());

        if (restored.folder) {
          const { handle, permission, ...info } = restored.folder;
          folderHandleRef.current = handle;
          setFolder({ ...info, permission });
          if (permission !== 'granted') {
            setGeneral((current) => ({
              ...current,
              errors: [
                'O navegador não mantém a autorização após reiniciar. Use "Autorizar acesso" para liberar a leitura.',
              ],
            }));
          }
        }

        readyRef.current = true;
        setReady(true);
        if (restored.folder?.permission === 'granted' && restored.settings.enabled) {
          await runCheck('startup');
        }
      } catch (error) {
        if (cancelled) return;
        setActionError(
          error instanceof Error
            ? `Não foi possível recuperar a configuração local: ${error.message}`
            : 'Não foi possível recuperar a configuração local.',
        );
        readyRef.current = true;
        setReady(true);
      }
    })();

    return () => {
      cancelled = true;
      initializedRef.current = false;
    };
  }, [reflectSettings, runCheck, snapshotFiles]);

  // Gatilhos: ao abrir o painel, ao retornar foco/visibilidade e ao voltar a
  // conexão. Sem timer: com a aba em segundo plano o navegador estrangula
  // timers, então uma cadência fixa não seria garantida.
  useEffect(() => {
    if (!ready || !supported) return;

    const onVisibility = () => {
      if (document.visibilityState === 'visible') void runCheck('visibility');
    };
    const onFocus = () => void runCheck('focus');
    const onOnline = () => void runCheck('online');

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
    };
  }, [ready, supported, runCheck]);

  const configureFolder = useCallback(async () => {
    setActionError(null);
    try {
      const selected = await pickSyncDirectory();
      const inspection = await inspectSyncFolder(selected, SYNC_TARGETS);
      if (!inspection.root) {
        throw new Error(
          inspection.problems.join(' ') || 'A estrutura de pastas selecionada não foi reconhecida.',
        );
      }
      const configuredAt = Date.now();
      await saveFolder({ rootName: inspection.root.name, configuredAt, handle: inspection.root });
      folderHandleRef.current = inspection.root;
      setFolder({ rootName: inspection.root.name, configuredAt, permission: 'granted' });
      setGeneral((current) => ({ ...current, warnings: inspection.problems, errors: [] }));
      await applySettings({ ...settingsRef.current, enabled: true });
      await runCheck('manual');
    } catch (error) {
      if ((error as { name?: string } | null)?.name === 'AbortError') return;
      setActionError(describeFileSystemError(error));
    }
  }, [applySettings, runCheck]);

  const authorize = useCallback(async () => {
    setActionError(null);
    const handle = folderHandleRef.current;
    if (!handle) {
      setActionError('Nenhuma pasta configurada. Use "Configurar pasta".');
      return;
    }
    const permission = await requestFolderPermission(handle);
    setFolder((current) => (current ? { ...current, permission } : current));
    if (permission === 'granted' || permission === 'unknown') {
      await runCheck('manual');
      return;
    }
    setActionError('O navegador não concedeu a leitura. Selecione a pasta novamente.');
  }, [runCheck]);

  const runManualCheck = useCallback(async () => {
    setActionError(null);
    await runCheck('manual');
  }, [runCheck]);

  const setEnabled = useCallback(
    async (enabled: boolean) => {
      await applySettings({ ...settingsRef.current, enabled });
      if (enabled) {
        await runCheck('manual');
      }
    },
    [applySettings, runCheck],
  );

  const value = useMemo<SyncContextValue>(
    () => ({
      ready,
      supported,
      folder,
      files,
      general,
      actionError,
      configureFolder,
      authorize,
      syncNow: runManualCheck,
      retry: runManualCheck,
      setEnabled,
    }),
    [
      ready,
      supported,
      folder,
      files,
      general,
      actionError,
      configureFolder,
      authorize,
      runManualCheck,
      setEnabled,
    ],
  );

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}
