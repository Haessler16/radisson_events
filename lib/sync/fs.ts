/**
 * File System Access API — utilitários de pasta/arquivo.
 *
 * Somente navegador (Chrome/Edge). Nenhuma credencial é armazenada: o handle
 * de diretório é uma referência sujeita a permissão do navegador.
 */
import { normalizeEntryName, SYNC_ROOT_FOLDER, type SyncTarget } from '../import/sync.ts';

export type FileHandleLike = {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
};

export type DirectoryHandleLike = {
  kind: 'directory';
  name: string;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryHandleLike>;
  values(): AsyncIterableIterator<FileHandleLike | DirectoryHandleLike>;
  queryPermission?(descriptor: { mode: 'read' }): Promise<FolderPermission>;
  requestPermission?(descriptor: { mode: 'read' }): Promise<FolderPermission>;
};

export type FolderPermission = 'granted' | 'prompt' | 'denied' | 'unknown';

export type SyncFileEntry = {
  target: SyncTarget;
  handle: FileHandleLike;
};

export type FolderInspection = {
  /** Pasta efetivamente usada (`00 - CEIAS_2026`), quando identificada. */
  root: DirectoryHandleLike | null;
  files: SyncFileEntry[];
  problems: string[];
};

type PickerWindow = {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
  }) => Promise<DirectoryHandleLike>;
};

export function syncSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const picker = (window as unknown as PickerWindow).showDirectoryPicker;
  return typeof picker === 'function' && window.isSecureContext !== false;
}

export async function pickSyncDirectory(): Promise<DirectoryHandleLike> {
  const picker = (window as unknown as PickerWindow).showDirectoryPicker;
  if (typeof picker !== 'function') {
    throw new Error(
      'Este navegador não oferece a File System Access API. Use Chrome ou Edge atualizado.',
    );
  }
  return picker({ id: 'radisson-planilhas', mode: 'read' });
}

function isNotFound(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  return name === 'NotFoundError' || name === 'TypeMismatchError';
}

/**
 * Busca por nome exato e, se não encontrar, por nome normalizado (sem acento
 * e sem caixa). Erros de permissão são propagados, não convertidos em "ausente".
 */
async function findEntry(
  parent: DirectoryHandleLike,
  expectedName: string,
  kind: 'file' | 'directory',
): Promise<FileHandleLike | DirectoryHandleLike | null> {
  try {
    return kind === 'directory'
      ? await parent.getDirectoryHandle(expectedName)
      : await parent.getFileHandle(expectedName);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  if (typeof parent.values !== 'function') return null;
  for await (const entry of parent.values()) {
    if (entry.kind === kind && normalizeEntryName(entry.name) === normalizeEntryName(expectedName)) {
      return entry;
    }
  }
  return null;
}

async function findDirectory(
  parent: DirectoryHandleLike,
  expectedName: string,
): Promise<DirectoryHandleLike | null> {
  return (await findEntry(parent, expectedName, 'directory')) as DirectoryHandleLike | null;
}

async function findFile(
  parent: DirectoryHandleLike,
  expectedName: string,
): Promise<FileHandleLike | null> {
  return (await findEntry(parent, expectedName, 'file')) as FileHandleLike | null;
}

/**
 * Valida a estrutura de pastas e localiza as duas planilhas.
 * Aceita tanto `00 - CEIAS_2026` quanto a pasta pai que a contém.
 */
export async function inspectSyncFolder(
  selected: DirectoryHandleLike,
  targets: SyncTarget[],
): Promise<FolderInspection> {
  const problems: string[] = [];
  const files: SyncFileEntry[] = [];

  let base: DirectoryHandleLike | null = selected;
  let yearDir = await findDirectory(selected, '2026');

  if (!yearDir) {
    const child = await findDirectory(selected, SYNC_ROOT_FOLDER);
    base = child;
    yearDir = child ? await findDirectory(child, '2026') : null;
  }

  if (!base || !yearDir) {
    problems.push(
      `Selecione a pasta "${SYNC_ROOT_FOLDER}". Ela precisa conter a subpasta "2026" com as duas pastas de evento.`,
    );
    return { root: null, files, problems };
  }

  for (const target of targets) {
    const segments = target.relativePath.split('/');
    const eventFolder = segments[1] ?? '';
    const fileName = segments[segments.length - 1] ?? target.fileName;

    const eventDir = await findDirectory(yearDir, eventFolder);
    if (!eventDir) {
      problems.push(`Pasta do evento não encontrada: 2026/${eventFolder}`);
      continue;
    }
    const file = await findFile(eventDir, fileName);
    if (!file) {
      problems.push(`Planilha não encontrada: ${target.relativePath}`);
      continue;
    }
    files.push({ target, handle: file });
  }

  return { root: base, files, problems };
}

export async function queryFolderPermission(
  handle: DirectoryHandleLike,
): Promise<FolderPermission> {
  if (typeof handle.queryPermission !== 'function') return 'unknown';
  try {
    return await handle.queryPermission({ mode: 'read' });
  } catch {
    return 'unknown';
  }
}

/** Só deve ser chamada a partir de um clique do usuário. */
export async function requestFolderPermission(
  handle: DirectoryHandleLike,
): Promise<FolderPermission> {
  if (typeof handle.requestPermission !== 'function') return 'unknown';
  try {
    return await handle.requestPermission({ mode: 'read' });
  } catch {
    return 'denied';
  }
}

export type FileProbe = {
  file: File;
  size: number;
  lastModified: number;
  stable: boolean;
};

const STABILITY_ATTEMPTS = 4;
const STABILITY_DELAY_MS = 700;

/**
 * Aguarda o arquivo ficar estável (tamanho e data de modificação iguais em duas
 * leituras) antes de consumi-lo — evita ler enquanto o OneDrive grava.
 */
export async function probeFileStable(handle: FileHandleLike): Promise<FileProbe> {
  let previous: FileProbe | null = null;

  for (let attempt = 0; attempt < STABILITY_ATTEMPTS; attempt += 1) {
    const file = await handle.getFile();
    const current: FileProbe = {
      file,
      size: file.size,
      lastModified: file.lastModified,
      stable: false,
    };
    if (previous && previous.size === current.size && previous.lastModified === current.lastModified) {
      return { ...current, stable: true };
    }
    previous = current;
    if (attempt < STABILITY_ATTEMPTS - 1) {
      await new Promise((resolve) => setTimeout(resolve, STABILITY_DELAY_MS));
    }
  }

  // O laço executa ao menos uma vez, então `previous` sempre existe aqui.
  if (!previous) throw new Error('Não foi possível ler o arquivo.');
  return previous;
}

export function readFileBytes(file: File): Promise<Uint8Array<ArrayBuffer>> {
  return file.arrayBuffer().then((buffer) => new Uint8Array(buffer));
}

/** Mensagem amigável para falhas típicas da API/OneDrive. */
export function describeFileSystemError(error: unknown): string {
  const name = (error as { name?: string } | null)?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Permissão de leitura não concedida para a pasta selecionada.';
  }
  if (name === 'NotFoundError') {
    return 'Arquivo ou pasta não encontrado. A biblioteca pode ter sido movida ou renomeada.';
  }
  if (name === 'NotReadableError') {
    return 'Arquivo indisponível localmente. Abra a planilha no Windows para baixá-la do OneDrive e tente novamente.';
  }
  if (name === 'AbortError') return 'Seleção de pasta cancelada.';
  return error instanceof Error ? error.message : 'Falha ao acessar a pasta selecionada.';
}
