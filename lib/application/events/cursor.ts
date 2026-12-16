/**
 * Paginação por keyset com cursor opaco.
 *
 * O cursor NÃO é credencial nem autorização: é apenas a posição da última
 * linha (chave de ordenação + id) amarrada a uma impressão digital dos
 * filtros. Cursores de filtros diferentes são recusados para evitar misturar
 * listagens.
 */
import { createHash } from 'node:crypto';
import { EventReadError } from './errors.ts';

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;
const CURSOR_VERSION = 1;
const MAX_CURSOR_LENGTH = 1_024;

export type CursorScope = 'event_types' | 'event_editions' | 'reservations';

type CursorPayload = {
  v: typeof CURSOR_VERSION;
  s: CursorScope;
  /** Chave de ordenação serializada (nunca contém PII). */
  k: string;
  /** Identificador da última linha para desempate. */
  id: string;
  /** Impressão digital dos filtros da listagem. */
  f: string;
};

export type CursorPosition = { sortKey: string; id: string };

export type CursorPage<T> = {
  items: T[];
  nextCursor: string | null;
};

export function normalizePageSize(value: number | undefined): number {
  if (value === undefined) return DEFAULT_PAGE_SIZE;
  if (!Number.isInteger(value) || value < 1 || value > MAX_PAGE_SIZE) {
    throw new EventReadError('INVALID_INPUT', `limit deve ser um inteiro entre 1 e ${MAX_PAGE_SIZE}.`);
  }
  return value;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`;
}

/** Hash estável dos filtros; não carrega os valores no cursor. */
export function filterFingerprint(scope: CursorScope, filters: Record<string, unknown>): string {
  return createHash('sha256')
    .update(stableStringify({ scope, filters }))
    .digest('hex')
    .slice(0, 16);
}

export function encodeCursor(
  scope: CursorScope,
  fingerprint: string,
  position: CursorPosition,
): string {
  const payload: CursorPayload = {
    v: CURSOR_VERSION,
    s: scope,
    k: position.sortKey,
    id: position.id,
    f: fingerprint,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeCursor(
  cursor: string | null | undefined,
  scope: CursorScope,
  fingerprint: string,
): CursorPosition | null {
  if (!cursor) return null;
  if (cursor.length > MAX_CURSOR_LENGTH) {
    throw new EventReadError('INVALID_CURSOR');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new EventReadError('INVALID_CURSOR');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new EventReadError('INVALID_CURSOR');
  }
  const payload = parsed as Partial<CursorPayload>;
  if (
    payload.v !== CURSOR_VERSION ||
    payload.s !== scope ||
    typeof payload.k !== 'string' ||
    typeof payload.id !== 'string' ||
    payload.id.length === 0 ||
    typeof payload.f !== 'string'
  ) {
    throw new EventReadError('INVALID_CURSOR');
  }
  if (payload.f !== fingerprint) {
    throw new EventReadError('INVALID_CURSOR', 'Cursor pertence a outra combinação de filtros.');
  }
  return { sortKey: payload.k, id: payload.id };
}

/**
 * Monta a página a partir de `limit + 1` linhas. O cursor seguinte é gerado
 * apenas quando há mais resultados, nunca a partir de uma linha inventada.
 */
export function buildCursorPage<T>(
  rows: T[],
  limit: number,
  scope: CursorScope,
  fingerprint: string,
  positionOf: (row: T) => CursorPosition,
): CursorPage<T> {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  return {
    items,
    nextCursor:
      hasMore && last !== undefined
        ? encodeCursor(scope, fingerprint, positionOf(last))
        : null,
  };
}
