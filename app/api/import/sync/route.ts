import { handleRoute, json } from '@/lib/api';
import {
  buildExistingImportIndex,
  detectEventName,
  parseImportSheet,
  toImportRowPayload,
} from '@/lib/import/parse';
import {
  hasXlsxSignature,
  planSyncImport,
  sha256Hex,
  SYNC_EXCEL_MAX_BYTES,
  SYNC_MAX_BODY_BYTES,
  SYNC_SIZE_LIMIT_LABEL,
  syncIdempotencyKey,
  validateSyncFileName,
  type SyncPlanRowRef,
} from '@/lib/import/sync';
import { AppError } from '@/lib/security/errors';
import { importBlockedReason } from '@/lib/domain/event-status';
import { readBytesWithLimit } from '@/lib/security/request';
import { getStore } from '@/lib/store';
import { importCommitSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const TOO_LARGE_MESSAGE = `O arquivo excede o limite de ${SYNC_SIZE_LIMIT_LABEL} por envio. Reduza a planilha ou use a importação manual.`;

function decodeFileName(raw: string): string {
  const value = raw.trim();
  if (!value || value.length > 1024) {
    throw new AppError('Nome de arquivo ausente.', 422);
  }
  try {
    return decodeURIComponent(value);
  } catch {
    throw new AppError('Nome de arquivo inválido.', 422);
  }
}

function planRows(rows: SyncPlanRowRef[]) {
  return rows.slice(0, 50).map((row) => ({
    rowNumber: row.rowNumber,
    guestName: row.guestName,
    reason: row.reason.slice(0, 200),
  }));
}

/**
 * POST /api/import/sync
 *
 * Recebe o binário do Excel, valida e calcula o SHA-256 no servidor, reutiliza
 * `parseImportSheet` e `commitImport` (lote atômico e idempotente) e devolve o
 * resultado da sincronização. Nada aqui substitui o fluxo manual de importação.
 */
export async function POST(request: Request) {
  return handleRoute(
    request,
    {
      auth: 'required',
      permission: 'import.use',
      rateLimit: { bucket: 'import:sync', limit: 20, windowSeconds: 3600 },
    },
    async ({ actor }) => {
      const fileName = decodeFileName(request.headers.get('x-sync-file-name') ?? '');
      const nameCheck = validateSyncFileName(fileName);
      if (!nameCheck.ok) throw new AppError(nameCheck.message, 422);

      const eventId = (request.headers.get('x-sync-event-id') ?? '').trim();
      if (!UUID_PATTERN.test(eventId)) {
        throw new AppError('Evento inválido para sincronização.', 422);
      }

      const clientHash = (request.headers.get('x-sync-hash') ?? '').trim().toLowerCase();
      if (!HASH_PATTERN.test(clientHash)) {
        throw new AppError('Hash do arquivo ausente ou inválido.', 422);
      }

      const bytes = await readBytesWithLimit(
        request,
        SYNC_MAX_BODY_BYTES,
        TOO_LARGE_MESSAGE,
      );
      if (bytes.byteLength === 0) throw new AppError('O arquivo está vazio.', 422);
      if (bytes.byteLength > SYNC_EXCEL_MAX_BYTES) {
        throw new AppError(TOO_LARGE_MESSAGE, 413);
      }
      if (!hasXlsxSignature(bytes)) {
        throw new AppError('O conteúdo não é uma planilha .xlsx válida.', 415);
      }

      // Hash calculado no servidor: a marca do cliente é apenas conferida.
      const fileHash = await sha256Hex(bytes);
      if (fileHash !== clientHash) {
        throw new AppError(
          'O arquivo recebido não corresponde ao hash informado. A sincronização foi cancelada.',
          409,
        );
      }

      const store = await getStore(request);
      const snapshot = await store.snapshot();
      const event = snapshot.events.find((item) => item.id === eventId);
      if (!event) throw new AppError('Evento de destino não encontrado.', 404);

      const eventName = detectEventName(event.name);
      if (detectEventName(fileName) !== eventName) {
        throw new AppError(
          `O arquivo "${fileName}" não corresponde ao evento ${event.name}. Verifique a pasta configurada.`,
          422,
        );
      }
      // O status da edição é lido do servidor, não do navegador. A sincronização
      // em edição arquivada usa o fluxo histórico explícito; `closed` é barrado
      // pelo commitImport.
      const isHistoricalImport = event.status === 'archived';
      // Falha antes de ler a planilha: planejamento/encerrado não importam.
      const blockedReason = importBlockedReason(event, isHistoricalImport);
      if (blockedReason) throw new AppError(blockedReason, 422);

      const index = buildExistingImportIndex(
        snapshot.reservations,
        snapshot.employees,
        snapshot.legacyFinancials,
      );
      let preview;
      try {
        const buffer = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer;
        preview = parseImportSheet(buffer, fileName, index, {
          eventName: event.name,
          eventId: event.id,
          adultPriceCents: event.adultPriceCents,
          childPriceCents: event.childPriceCents,
          isHistoricalImport,
        });
      } catch (parseError) {
        throw new AppError(
          parseError instanceof Error
            ? `Não foi possível ler a planilha: ${parseError.message}`
            : 'Não foi possível ler a planilha.',
          422,
        );
      }

      if (preview.rows.length === 0) {
        throw new AppError(
          'Nenhuma linha de reserva foi reconhecida na primeira aba do arquivo.',
          422,
        );
      }

      const plan = planSyncImport(
        preview,
        snapshot.reservations.filter((reservation) => reservation.eventId === eventId),
      );

      const body = (
        status: 'imported' | 'no-changes' | 'review',
        result: unknown,
        overrides: Record<string, unknown> = {},
      ) => ({
        result,
        sync: {
          fileName,
          eventId,
          fileHash,
          sizeBytes: bytes.byteLength,
          status,
          imported: 0,
          preserved: plan.preserved.length,
          duplicates: planRows(plan.duplicates),
          conflicts: planRows(plan.conflicts),
          blocked: [] as ReturnType<typeof planRows>,
          warnings: plan.warnings.slice(0, 50),
          rowsInFile: preview.rows.length,
          ...overrides,
        },
      });

      if (plan.blocked.length > 0) {
        // Nada é gravado: importação parcial não é permitida.
        return json(body('review', null, { blocked: planRows(plan.blocked) }));
      }

      if (plan.rows.length === 0) {
        return json(body(plan.conflicts.length > 0 ? 'review' : 'no-changes', null));
      }

      const reviewWarnings = preview.rows
        .filter((row) => row.severity === 'review')
        .slice(0, 50)
        .map((row) => {
          const warning = row.issues.find((issue) => issue.level === 'warning');
          return `Linha ${row.rowNumber}: ${
            warning?.message ?? 'revisar dado da planilha.'
          }`.slice(0, 500);
        });

      const payload = importCommitSchema.parse({
        fileName,
        eventId,
        isHistoricalImport,
        idempotencyKey: await syncIdempotencyKey(eventId, fileName, fileHash),
        rows: plan.rows.map(toImportRowPayload),
        skippedRows: plan.skippedInsideFile + plan.preserved.length + plan.duplicates.length,
        reviewRows: plan.reviewRows,
        errors: reviewWarnings,
      });

      const result = await store.commitImport(
        { ...payload, sync: { fileHash, sizeBytes: bytes.byteLength } },
        actor,
      );

      return json(
        body(plan.conflicts.length > 0 ? 'review' : 'imported', result, {
          imported: result.imported,
          replayed: result.replayed === true,
        }),
        { status: 201 },
      );
    },
  );
}
