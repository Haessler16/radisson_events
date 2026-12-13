import type { EventRecord, EventStatus, EventTypeRecord } from './types.ts';
import { editionYear } from './event-period.ts';

/**
 * Regras puras de gestão de tipos e edições.
 *
 * Nenhuma regra aqui depende do nome "Natal" ou "Réveillon": tudo é derivado
 * do tipo, do ano e dos dados da edição. A convenção de `edition_year` é a
 * mesma já usada pelo restante da aplicação.
 */

export const EVENT_STATUSES: EventStatus[] = ['planning', 'open', 'closed', 'archived'];

export const EVENT_STATUS_LABELS: Record<EventStatus, string> = {
  planning: 'Planejamento',
  open: 'Aberto',
  closed: 'Encerrado',
  archived: 'Arquivado',
};

export const EVENT_STATUS_TONES: Record<EventStatus, string> = {
  planning: 'bg-sky-50 text-sky-800 border border-sky-200',
  open: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
  closed: 'bg-surface-muted text-ink-soft border border-line',
  archived: 'bg-amber-50 text-amber-800 border border-amber-200',
};

/** Normaliza texto para comparação: sem acentos, minúsculo, espaços únicos. */
export function normalizeEventName(value: string): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Gera um slug estável a partir do nome.
 * `Dia das Mães` → `dia-das-maes`.
 */
export function slugifyEventName(value: string): string {
  const slug = normalizeEventName(value)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'evento';
}

/** Retorna o primeiro slug livre, sem sobrescrever nenhum existente. */
export function uniqueEventSlug(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const root = slugifyEventName(base);
  if (!used.has(root)) return root;
  let suffix = 2;
  while (used.has(`${root}-${suffix}`)) suffix += 1;
  return `${root}-${suffix}`;
}

export function resolveEventTypeName(
  event: Pick<EventRecord, 'eventTypeId'>,
  eventTypes: EventTypeRecord[],
): string {
  return eventTypes.find((type) => type.id === event.eventTypeId)?.name ?? 'Sem tipo';
}

export function editionsForType(
  events: EventRecord[],
  eventTypeId: string,
): EventRecord[] {
  return events.filter((event) => event.eventTypeId === eventTypeId);
}

/**
 * Duplicidade acidental de edição: mesmo tipo + mesmo ano + mesmo nome
 * normalizado. Duas edições legítimas do mesmo tipo/ano continuam permitidas
 * quando recebem nomes distintos (por exemplo, turnos diferentes).
 */
export function hasDuplicateEdition(
  events: EventRecord[],
  input: { eventTypeId: string; editionYear: number; name: string; ignoreId?: string },
): boolean {
  const targetName = normalizeEventName(input.name);
  return events.some(
    (event) =>
      event.id !== input.ignoreId &&
      event.eventTypeId === input.eventTypeId &&
      editionYear(event) === input.editionYear &&
      normalizeEventName(event.name) === targetName,
  );
}

const HISTORICAL_STATUSES: EventStatus[] = ['closed', 'archived'];

export function isHistoricalEdition(event: Pick<EventRecord, 'status'>): boolean {
  return HISTORICAL_STATUSES.includes((event.status ?? 'open') as EventStatus);
}

/**
 * Ordem da tela de gestão:
 * 1. abertas; 2. em planejamento (por data mais próxima); 3. próximas
 * encerradas; 4. históricas (mais recentes primeiro).
 */
export function sortEditionsForManagement(events: EventRecord[]): EventRecord[] {
  const rank = (event: EventRecord): number => {
    const status = (event.status ?? 'open') as EventStatus;
    if (status === 'open') return 0;
    if (status === 'planning') return 1;
    if (status === 'closed') return 2;
    return 3;
  };
  return [...events].sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;

    const aDate = a.eventDate || '';
    const bDate = b.eventDate || '';
    const historical = rank(a) >= 2;

    if (historical) {
      // Histórico: edição mais recente primeiro.
      if (aDate !== bDate) return aDate < bDate ? 1 : -1;
      return editionYear(b) - editionYear(a);
    }

    // Operacionais/futuras: data mais próxima primeiro; sem data ao final.
    if (aDate !== bDate) {
      if (!aDate) return 1;
      if (!bDate) return -1;
      return aDate < bDate ? -1 : 1;
    }
    return editionYear(a) - editionYear(b);
  });
}

export function eventManagementMetrics(
  events: EventRecord[],
  eventTypes: EventTypeRecord[],
): {
  activeTypes: number;
  openEditions: number;
  planningEditions: number;
  historicalEditions: number;
} {
  return {
    activeTypes: eventTypes.filter((type) => type.active).length,
    openEditions: events.filter((event) => (event.status ?? 'open') === 'open').length,
    planningEditions: events.filter((event) => (event.status ?? 'open') === 'planning').length,
    historicalEditions: events.filter((event) => isHistoricalEdition(event)).length,
  };
}
