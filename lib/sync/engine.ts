/**
 * Motor de sincronização do navegador.
 *
 * Responsabilidades: ler o arquivo localizado pela File System Access API,
 * aguardar estabilidade, calcular SHA-256, evitar reenvio de versões já
 * processadas e chamar `POST /api/import/sync` (que reutiliza o parser e o
 * commit de importação existentes).
 */
import { apiFetch, type ApiActor } from '../client-api.ts';
import type { ImportCommitResult } from '../domain/types.ts';
import {
  hasXlsxSignature,
  sha256Hex,
  SYNC_EXCEL_MAX_BYTES,
  SYNC_SIZE_LIMIT_LABEL,
  type SyncTarget,
} from '../import/sync.ts';
import {
  describeFileSystemError,
  probeFileStable,
  readFileBytes,
  type FileHandleLike,
} from './fs.ts';
import { createFileState, saveFile, type FileSyncStatus, type StoredFile } from './db.ts';

type SyncRowRef = { rowNumber: number; guestName: string; reason: string };

export type SyncApiResponse = {
  result: ImportCommitResult | null;
  sync: {
    fileName: string;
    eventId: string;
    fileHash: string;
    sizeBytes: number;
    status: 'imported' | 'no-changes' | 'review';
    imported: number;
    preserved: number;
    duplicates: SyncRowRef[];
    conflicts: SyncRowRef[];
    blocked: SyncRowRef[];
    warnings: string[];
    rowsInFile: number;
    replayed?: boolean;
  };
};

export type SyncFileInput = {
  target: SyncTarget;
  handle: FileHandleLike;
  eventId: string;
  actor: ApiActor;
  previous: StoredFile | undefined;
};

type FilePatch = Partial<StoredFile> & Pick<StoredFile, 'status' | 'message'>;

function summarizeWarnings(
  warnings: string[],
  blocked: SyncRowRef[],
  conflicts: SyncRowRef[] = [],
): string {
  const parts: string[] = [];
  if (blocked.length > 0) {
    const first = blocked[0];
    parts.push(
      `${blocked.length} linha(s) com erro bloqueante — nada foi importado. Linha ${first.rowNumber} (${first.guestName}): ${first.reason}`,
    );
  }
  if (conflicts.length > 0) {
    const first = conflicts[0];
    parts.push(
      `${conflicts.length} linha(s) com mesmo nome e dados diferentes — em revisão. Linha ${first.rowNumber} (${first.guestName}): ${first.reason}`,
    );
  }
  for (const warning of warnings.slice(0, 3)) parts.push(warning);
  if (warnings.length > 3) parts.push(`+${warnings.length - 3} aviso(s).`);
  return parts.join(' ');
}

/** Executa a verificação/sincronização de UMA planilha. */
export async function syncFile(input: SyncFileInput): Promise<StoredFile> {
  const { target, handle, eventId, actor, previous } = input;

  const finish = async (patch: FilePatch): Promise<StoredFile> => {
    const file: StoredFile = {
      ...createFileState(target.key, previous),
      ...patch,
      lastCheckedAt: Date.now(),
    };
    await saveFile(file);
    return file;
  };

  const fail = (status: FileSyncStatus, message: string) => finish({ status, message });

  let probe;
  try {
    probe = await probeFileStable(handle);
  } catch (error) {
    return fail('error', describeFileSystemError(error));
  }
  const measured = { sizeBytes: probe.size, lastModified: probe.lastModified };

  if (probe.size === 0) {
    return finish(
      {
        ...measured,
        status: 'missing',
        message:
          'Arquivo vazio ou ainda não baixado do OneDrive. Abra a planilha no Windows para sincronizá-la.',
      },
    );
  }
  if (!probe.stable) {
    return finish({
      ...measured,
      status: 'error',
      message: 'O arquivo ainda está sendo gravado. A leitura será repetida na próxima verificação.',
    });
  }
  if (probe.size > SYNC_EXCEL_MAX_BYTES) {
    return fail(
      'error',
      `A planilha tem ${(probe.size / (1024 * 1024)).toFixed(1)} MB e o limite por envio é ${SYNC_SIZE_LIMIT_LABEL}. Reduza o arquivo ou use a importação manual em "Importar planilha".`,
    );
  }

  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = await readFileBytes(probe.file);
  } catch (error) {
    return fail('missing', describeFileSystemError(error));
  }

  if (!hasXlsxSignature(bytes)) {
    return fail(
      'error',
      'O conteúdo não é uma planilha .xlsx válida (assinatura do arquivo inválida).',
    );
  }

  let hash: string;
  try {
    hash = await sha256Hex(bytes);
  } catch {
    return fail('error', 'Não foi possível calcular o SHA-256 do arquivo neste navegador.');
  }

  if (previous?.sha256 === hash) {
    // Nada foi transmitido: a versão local já foi processada. Uma planilha que
    // continua pendente de correção mantém o estado de revisão visível.
    const stillReview = previous.status === 'review';
    return finish({
      ...measured,
      sha256: hash,
      status: stillReview ? 'review' : 'unchanged',
      message: stillReview
        ? 'Sem alterações desde a última verificação. A planilha continua com linhas a corrigir.'
        : 'Sem alterações desde a última sincronização.',
    });
  }

  let response: SyncApiResponse;
  try {
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    response = await apiFetch<SyncApiResponse>(
      '/api/import/sync',
      {
        method: 'POST',
        body: buffer,
        headers: {
          'Content-Type': 'application/octet-stream',
          'x-sync-file-name': encodeURIComponent(target.fileName),
          'x-sync-event-id': eventId,
          'x-sync-hash': hash,
        },
      },
      actor,
    );
  } catch (error) {
    return fail(
      'error',
      error instanceof Error ? error.message : 'Falha ao enviar a planilha para importação.',
    );
  }

  const summary = response.sync;
  const counts = {
    ...measured,
    sha256: hash,
    preserved: summary.preserved,
    rowsInFile: summary.rowsInFile,
  };

  if (summary.status === 'review') {
    const details = summarizeWarnings(summary.warnings, summary.blocked, summary.conflicts);
    const importedPrefix =
      summary.imported > 0 ? `${summary.imported} reserva(s) importada(s). ` : '';
    return finish(
      {
        ...counts,
        status: 'review',
        message:
          `${importedPrefix}${
            details ||
            'A planilha tem linhas inválidas; corrija no Excel. Nenhuma reserva foi importada.'
          }`,
        imported: summary.imported,
        ...(summary.imported > 0 ? { lastSyncedAt: Date.now() } : {}),
      },
    );
  }

  if (summary.status === 'no-changes') {
    return finish(
      {
        ...counts,
        status: 'synced',
        message:
          summary.preserved > 0
            ? `Nenhuma reserva nova. ${summary.preserved} já existente(s) preservada(s).`
            : 'Nenhuma reserva nova para importar.',
        imported: 0,
        lastSyncedAt: Date.now(),
      },
    );
  }

  const message = [
    `${summary.imported} reserva(s) importada(s).`,
    summary.preserved > 0 ? `${summary.preserved} preservada(s) sem sobrescrever valores.` : '',
    summary.duplicates.length > 0 ? `${summary.duplicates.length} duplicidade(s) ignorada(s).` : '',
  ]
    .filter(Boolean)
    .join(' ');

  return finish(
    {
      ...counts,
      status: 'synced',
      message,
      imported: summary.imported,
      lastSyncedAt: Date.now(),
    },
  );
}
