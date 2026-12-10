import type { EventRecord } from './types.ts';

/**
 * Período operacional x histórico.
 *
 * O ano da edição nunca decide se ela é atual. `is_current_period` é a única
 * fonte de verdade e pode marcar várias edições ao mesmo tempo (por exemplo
 * Natal 2026 e Réveillon 2026 na mesma temporada).
 */
export type ReservationPeriod = 'current' | 'historical';

export function editionYear(event: Pick<EventRecord, 'editionYear' | 'slug' | 'eventDate' | 'createdAt'>): number {
  if (typeof event.editionYear === 'number' && Number.isFinite(event.editionYear)) {
    return Math.trunc(event.editionYear);
  }
  const fromSlug = /(\d{4})/.exec(event.slug ?? '');
  if (fromSlug) return Number(fromSlug[1]);
  const fromDate = /^(\d{4})/.exec(event.eventDate ?? '');
  if (fromDate) return Number(fromDate[1]);
  const fromCreated = /^(\d{4})/.exec(event.createdAt ?? '');
  return fromCreated ? Number(fromCreated[1]) : 0;
}

/** Rótulo estável da edição: "Natal 2026". Nunca fixar anos no código. */
export function eventLabel(event: Pick<EventRecord, 'name' | 'editionYear' | 'slug' | 'eventDate' | 'createdAt'>): string {
  const year = editionYear(event);
  return year > 0 ? `${event.name} ${year}` : event.name;
}

/**
 * Edições do período atual. `archived` nunca conta, mesmo com a flag ligada
 * por engano (a migration 0008 também impede esse estado no banco).
 */
export function currentPeriodEvents(events: EventRecord[]): EventRecord[] {
  return events.filter(
    (event) => event.isCurrentPeriod === true && (event.status ?? 'open') !== 'archived',
  );
}

/** Todas as edições fora do período atual (arquivadas, encerradas ou futuras). */
export function historicalEvents(events: EventRecord[]): EventRecord[] {
  const currentIds = new Set(currentPeriodEvents(events).map((event) => event.id));
  return events.filter((event) => !currentIds.has(event.id));
}

/** Anos disponíveis no histórico, do mais recente para o mais antigo. */
export function historicalYears(events: EventRecord[]): number[] {
  const years = new Set<number>();
  for (const event of historicalEvents(events)) {
    const year = editionYear(event);
    if (year > 0) years.add(year);
  }
  return [...years].sort((a, b) => b - a);
}

/** Edições de um ano, ordenadas por tipo de evento. */
export function eventsForYear(events: EventRecord[], year: number | null): EventRecord[] {
  if (!year) return [];
  return historicalEvents(events)
    .filter((event) => editionYear(event) === year)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

export function eventIdsOf(events: EventRecord[]): Set<string> {
  return new Set(events.map((event) => event.id));
}
