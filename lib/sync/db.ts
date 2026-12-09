/**
 * Persistência local do estado de sincronização (IndexedDB).
 *
 * Guarda apenas: o handle da pasta (referência de permissão, não credencial) e
 * os metadados/estado por arquivo. O histórico de importações fica no servidor
 * (`import_batches` + `audit_logs`). Nunca tokens de sessão.
 */
import type { SyncFileKey } from '../import/sync.ts';
import type { DirectoryHandleLike } from './fs.ts';

const DB_NAME = 'radisson-planilhas';
/** v2: removeu o histórico local de operações. */
const DB_VERSION = 2;
const SETTINGS = 'settings';
const FILES = 'files';
const LEGACY_OPERATIONS = 'operations';

export type FileSyncStatus =
  | 'unknown'
  | 'syncing'
  | 'synced'
  | 'unchanged'
  | 'review'
  | 'error'
  | 'missing'
  | 'needs-permission';

export type StoredFolder = {
  rootName: string;
  configuredAt: number;
  handle: DirectoryHandleLike;
};

export type StoredSettings = {
  enabled: boolean;
  lastCheckAt: number | null;
  lastSuccessAt: number | null;
};

export type StoredFile = {
  key: SyncFileKey;
  status: FileSyncStatus;
  message: string;
  sizeBytes: number | null;
  lastModified: number | null;
  sha256: string | null;
  lastCheckedAt: number | null;
  lastSyncedAt: number | null;
  imported: number | null;
  preserved: number | null;
  rowsInFile: number | null;
};

export const DEFAULT_SETTINGS: StoredSettings = {
  enabled: false,
  lastCheckAt: null,
  lastSuccessAt: null,
};

/** Estado inicial de um arquivo, mantendo o que já foi registrado antes. */
export function createFileState(key: SyncFileKey, previous?: StoredFile): StoredFile {
  return {
    key,
    status: previous?.status ?? 'unknown',
    message: previous?.message ?? '',
    sizeBytes: previous?.sizeBytes ?? null,
    lastModified: previous?.lastModified ?? null,
    sha256: previous?.sha256 ?? null,
    lastCheckedAt: previous?.lastCheckedAt ?? null,
    lastSyncedAt: previous?.lastSyncedAt ?? null,
    imported: previous?.imported ?? null,
    preserved: previous?.preserved ?? null,
    rowsInFile: previous?.rowsInFile ?? null,
  };
}

export function indexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!indexedDbAvailable()) {
      reject(new Error('IndexedDB indisponível neste navegador.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (db.objectStoreNames.contains(LEGACY_OPERATIONS)) {
        db.deleteObjectStore(LEGACY_OPERATIONS);
      }
      for (const store of [SETTINGS, FILES]) {
        if (!db.objectStoreNames.contains(store)) {
          db.createObjectStore(store, { keyPath: 'key' });
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Falha ao abrir o IndexedDB.'));
    request.onblocked = () => reject(new Error('IndexedDB bloqueado por outra aba.'));
  });
}

function readTransaction<T>(
  storeName: string,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | null> {
  if (!indexedDbAvailable()) return Promise.resolve(null);
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve, reject) => {
        const transaction = db.transaction(storeName, 'readonly');
        const request = run(transaction.objectStore(storeName));
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () =>
          reject(request.error ?? new Error('Falha de leitura no IndexedDB.'));
        transaction.oncomplete = () => db.close();
        transaction.onabort = () => {
          db.close();
          reject(transaction.error ?? new Error('Leitura no IndexedDB cancelada.'));
        };
      }),
  );
}

function writeTransaction(
  storeName: string,
  run: (store: IDBObjectStore) => void,
): Promise<void> {
  if (!indexedDbAvailable()) return Promise.resolve();
  return openDb().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(storeName, 'readwrite');
        run(transaction.objectStore(storeName));
        transaction.oncomplete = () => {
          db.close();
          resolve();
        };
        transaction.onerror = () => {
          db.close();
          reject(transaction.error ?? new Error('Falha de escrita no IndexedDB.'));
        };
        transaction.onabort = () => {
          db.close();
          reject(transaction.error ?? new Error('Escrita no IndexedDB cancelada.'));
        };
      }),
  );
}

async function readKey<T>(storeName: string, key: string): Promise<T | null> {
  return readTransaction<T>(storeName, (store) => store.get(key) as IDBRequest<T>);
}

async function readAll<T>(storeName: string): Promise<T[]> {
  return (await readTransaction<T[]>(storeName, (store) => store.getAll() as IDBRequest<T[]>)) ?? [];
}

export async function loadFolder(): Promise<StoredFolder | null> {
  const stored = await readKey<{
    rootName?: string;
    configuredAt?: number;
    handle?: DirectoryHandleLike;
  }>(SETTINGS, 'folder');
  if (!stored?.handle) return null;
  return {
    rootName: stored.rootName ?? stored.handle.name,
    configuredAt: stored.configuredAt ?? Date.now(),
    handle: stored.handle,
  };
}

export async function saveFolder(folder: StoredFolder): Promise<void> {
  try {
    await writeTransaction(SETTINGS, (store) => {
      store.put({ key: 'folder', ...folder });
    });
  } catch (error) {
    if ((error as { name?: string }).name === 'DataCloneError') {
      throw new Error(
        'Este navegador não permite persistir a pasta selecionada. Use Chrome ou Edge atualizado.',
      );
    }
    throw error;
  }
}

export async function loadSettings(): Promise<StoredSettings> {
  const stored = await readKey<StoredSettings>(SETTINGS, 'settings');
  return { ...DEFAULT_SETTINGS, ...(stored ?? {}) };
}

export async function saveSettings(settings: StoredSettings): Promise<void> {
  await writeTransaction(SETTINGS, (store) => {
    store.put({ key: 'settings', ...settings });
  });
}

export async function loadFiles(): Promise<StoredFile[]> {
  return readAll<StoredFile>(FILES);
}

export async function saveFile(file: StoredFile): Promise<void> {
  await writeTransaction(FILES, (store) => {
    store.put(file);
  });
}
