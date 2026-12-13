/**
 * Sincronização automática das planilhas de Natal e Réveillon.
 *
 * Este módulo é compartilhado entre navegador (leitura/hash/agendamento) e
 * servidor (validação + decisão de importação). Ele NÃO lê Excel: o parsing
 * continua exclusivamente em `lib/import/parse.ts`.
 */
import {
  extractBookingCodes,
  normalizeName,
  type ImportPreview,
  type ImportPreviewRow,
} from './parse.ts';
import { slugifyEventName } from '../domain/event-management.ts';
import { editionYear as resolveEditionYear } from '../domain/event-period.ts';
import type { EventRecord } from '../domain/types.ts';

/** Pasta raiz escolhida pelo usuário (biblioteca SharePoint sincronizada). */
export const SYNC_ROOT_FOLDER = '00 - CEIAS_2026';
/**
 * Teto de envio do arquivo na sincronização.
 *
 * A hospedagem recusa corpos acima de ~4,5 MB antes de a rota executar (erro
 * opaco da plataforma), então o teto fica abaixo disso e é aplicado no cliente
 * (antes de transmitir) e no servidor.
 */
export const SYNC_EXCEL_MAX_BYTES = 4 * 1024 * 1024;
/** Limite do corpo aceito pela rota: arquivo + folga para cabeçalhos HTTP. */
export const SYNC_MAX_BODY_BYTES = SYNC_EXCEL_MAX_BYTES + 4096;
/** Rótulo usado nas mensagens de limite do cliente e do servidor. */
export const SYNC_SIZE_LIMIT_LABEL = `${SYNC_EXCEL_MAX_BYTES / (1024 * 1024)} MB`;

export type SyncFileKey = 'natal' | 'reveillon';

export type SyncTarget = {
  key: SyncFileKey;
  eventName: 'Natal' | 'Réveillon';
  label: string;
  fileName: string;
  relativePath: string;
};

export const SYNC_TARGETS: SyncTarget[] = [
  {
    key: 'natal',
    eventName: 'Natal',
    label: 'Natal 2026',
    fileName: 'RESERVAS NATAL 2026.xlsx',
    relativePath: '2026/1 - CEIA NATAL/RESERVAS NATAL 2026.xlsx',
  },
  {
    key: 'reveillon',
    eventName: 'Réveillon',
    label: 'Réveillon 2026',
    fileName: 'RESERVAS REVEILLON 2026.xlsx',
    relativePath: '2026/2 - CEIA REVEILLON/RESERVAS REVEILLON 2026.xlsx',
  },
];

/**
 * Resolve a edição de destino de um alvo fixo de sincronização.
 *
 * Os dois destinos continuam sendo exatamente Natal 2026 e Réveillon 2026.
 * A resolução prefere o slug estável (`natal-2026`) para não depender do nome
 * visível, que pode ser personalizado na gestão de eventos. O fallback por
 * nome preserva o comportamento anterior em bases antigas. Em ambos os casos
 * o ano da edição precisa ser o do alvo: uma edição histórica de mesmo nome
 * (Natal 2025) nunca é escolhida no lugar da edição atual.
 */
export function resolveSyncTargetEventId(
  target: SyncTarget,
  events: Pick<
    EventRecord,
    'id' | 'slug' | 'name' | 'editionYear' | 'eventDate' | 'createdAt'
  >[],
): string | null {
  const expectedSlug = slugifyEventName(target.label);
  const expectedYear = Number(/(\d{4})/.exec(target.label)?.[1] ?? 0);
  const matchesYear = (event: (typeof events)[number]): boolean =>
    !expectedYear || resolveEditionYear(event) === expectedYear;

  return (
    events.find((event) => event.slug === expectedSlug && matchesYear(event))?.id ??
    events.find((event) => event.name === target.eventName && matchesYear(event))?.id ??
    null
  );
}

/** Normaliza nomes de pasta/arquivo para comparação tolerante a acentos e caixa. */
export function normalizeEntryName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** A extensão isolada não valida nada: o conteúdo precisa assinatura de XLSX. */
export function validateSyncFileName(fileName: string): { ok: boolean; message: string } {
  const trimmed = fileName.trim();
  if (!trimmed) return { ok: false, message: 'Nome de arquivo vazio.' };
  if (trimmed.length > 180) return { ok: false, message: 'Nome de arquivo muito longo.' };
  if (/[\\/:*?"<>|]/.test(trimmed)) {
    return { ok: false, message: 'Nome de arquivo contém caracteres inválidos.' };
  }
  if (!/\.xlsx$/i.test(trimmed)) {
    return { ok: false, message: 'A sincronização aceita apenas arquivos .xlsx.' };
  }
  return { ok: true, message: '' };
}

/**
 * XLSX é um ZIP (contêiner OOXML). A assinatura `PK\x03\x04` é verificada
 * antes de qualquer leitura, além da extensão e do parsing real.
 */
export function hasXlsxSignature(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Hex(
  data: ArrayBuffer | Uint8Array<ArrayBuffer>,
): Promise<string> {
  return toHex(await globalThis.crypto.subtle.digest('SHA-256', data));
}

/**
 * Converte um SHA-256 (64 hex) em UUID determinístico (versão 5, variante RFC).
 * A mesma versão do arquivo gera sempre a mesma chave de idempotência.
 */
export function uuidFromDigest(hex: string): string {
  const normalized = hex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized)) {
    throw new Error('Digest SHA-256 inválido.');
  }
  const variant = ((parseInt(normalized[16], 16) & 0x3) | 0x8).toString(16);
  return [
    normalized.slice(0, 8),
    normalized.slice(8, 12),
    `5${normalized.slice(13, 16)}`,
    `${variant}${normalized.slice(17, 20)}`,
    normalized.slice(20, 32),
  ].join('-');
}

/** Chave de idempotência do lote sincronizado (evento + arquivo + conteúdo). */
export async function syncIdempotencyKey(
  eventId: string,
  fileName: string,
  fileHash: string,
): Promise<string> {
  return uuidFromDigest(await sha256Hex(new TextEncoder().encode(`${eventId}|${fileName}|${fileHash}`)));
}

export type SyncPlanRowRef = {
  rowNumber: number;
  guestName: string;
  reason: string;
};

export type SyncPlan = {
  /** Linhas que podem ser importadas nesta execução. */
  rows: ImportPreviewRow[];
  /** Já existem no sistema: preservadas (nunca sobrescritas). */
  preserved: SyncPlanRowRef[];
  /** Duplicadas no próprio arquivo ou contra o índice atual. */
  duplicates: SyncPlanRowRef[];
  /** Linhas com erro bloqueante: nenhuma linha do arquivo é importada. */
  blocked: SyncPlanRowRef[];
  /**
   * Linhas com o mesmo nome de uma reserva existente, mas com dados
   * diferentes. Não são importadas nem descartadas: vão para revisão visível.
   */
  conflicts: SyncPlanRowRef[];
  reviewRows: number;
  skippedInsideFile: number;
  warnings: string[];
};

/** Reserva existente usada para decidir o que preservar. */
export type SyncExistingReservation = {
  guestName: string;
  bookingCode?: string;
  totalCents?: number;
};

function money(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

/**
 * Decide o que fazer com a pré-visualização sem tocar no banco.
 *
 * Regras:
 * - um arquivo com qualquer erro bloqueante não importa nada (importação atômica);
 * - o código de reserva é a identidade: mesmo código = mesma reserva, preservada;
 * - sem código, o nome só identifica quando o valor também coincide; mesmo nome
 *   com valor diferente vai para revisão visível, nunca é descartado em silêncio;
 * - duplicidades detectadas pelo parser são apenas reportadas.
 */
export function planSyncImport(
  preview: ImportPreview,
  existingReservations: SyncExistingReservation[],
): SyncPlan {
  const byBooking = new Map<string, SyncExistingReservation[]>();
  const byName = new Map<string, SyncExistingReservation[]>();

  const index = (map: Map<string, SyncExistingReservation[]>, key: string, value: SyncExistingReservation) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };

  for (const reservation of existingReservations) {
    const code = extractBookingCodes(reservation.bookingCode ?? '')[0] ?? '';
    if (code) index(byBooking, code, reservation);
    const nameKey = normalizeName(reservation.guestName);
    if (nameKey) index(byName, nameKey, reservation);
  }

  const plan: SyncPlan = {
    rows: [],
    preserved: [],
    duplicates: [],
    blocked: [],
    conflicts: [],
    reviewRows: 0,
    skippedInsideFile: preview.skippedRows,
    warnings: [...preview.warnings],
  };

  for (const row of preview.rows) {
    if (row.severity === 'error') {
      plan.blocked.push({
        rowNumber: row.rowNumber,
        guestName: row.guestName,
        reason:
          row.issues.find((issue) => issue.level === 'error')?.message ??
          'Linha inválida na planilha.',
      });
      continue;
    }
    if (row.severity === 'duplicate') {
      plan.duplicates.push({
        rowNumber: row.rowNumber,
        guestName: row.guestName,
        reason: row.duplicateReason ?? 'Duplicidade detectada na planilha.',
      });
      continue;
    }

    const code = extractBookingCodes(row.bookingCode)[0] ?? '';
    const bookingMatch = code ? byBooking.get(code) : undefined;
    if (bookingMatch && bookingMatch.length > 0) {
      plan.preserved.push({
        rowNumber: row.rowNumber,
        guestName: row.guestName,
        reason: `Número de reserva ${code} já existe neste evento; preservada sem sobrescrever valores.`,
      });
      continue;
    }

    const nameKey = normalizeName(row.guestName);
    const sameName = nameKey ? byName.get(nameKey) : undefined;
    if (sameName && sameName.length > 0) {
      // Sem código que confirme a identidade, o nome só vale quando o valor
      // também coincide. Nome igual com valor diferente é ambíguo: revisão.
      const matched = sameName.findIndex(
        (reservation) =>
          typeof reservation.totalCents === 'number' &&
          reservation.totalCents === row.totalCents,
      );
      if (matched >= 0) {
        sameName.splice(matched, 1);
        plan.preserved.push({
          rowNumber: row.rowNumber,
          guestName: row.guestName,
          reason:
            'Mesmo nome e mesmo valor já cadastrados neste evento; preservada sem sobrescrever valores.',
        });
        continue;
      }
      const existing = sameName[0];
      const existingTotal =
        typeof existing.totalCents === 'number'
          ? money(existing.totalCents)
          : 'valor não informado';
      plan.conflicts.push({
        rowNumber: row.rowNumber,
        guestName: row.guestName,
        reason: `Já existe "${existing.guestName}" neste evento com ${existingTotal}, mas a planilha traz ${money(
          row.totalCents,
        )}. Confira se é a mesma reserva (informe o número de reserva) antes de importar.`,
      });
      continue;
    }

    plan.rows.push(row);
  }

  if (plan.blocked.length > 0) {
    // Importação parcial é proibida: o arquivo inteiro vai para revisão.
    plan.rows = [];
  }

  plan.reviewRows =
    plan.rows.filter((row) => row.severity === 'review').length + plan.conflicts.length;
  return plan;
}
