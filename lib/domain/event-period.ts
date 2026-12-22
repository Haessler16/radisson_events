import type { EventRecord } from './types.ts';

/**
 * Período operacional x histórico.
 *
 * O ano da edição nunca decide se ela é atual. `is_current_period` é a única
 * fonte de verdade e pode marcar várias edições ao mesmo tempo (por exemplo
 * Natal 2026 e Réveillon 2026 na mesma temporada).
 */
export type ReservationPeriod = 'current' | 'historical' | 'upcoming';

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
 * Ordem estável de exibição das edições: data do evento mais próxima primeiro,
 * sem data ao final e, em empate, nome em pt-BR (Natal antes de Réveillon).
 * Não depende da ordem de retorno do banco (`created_at` ou empates).
 */
export function sortEventsForDisplay<T extends Pick<EventRecord, 'name' | 'eventDate' | 'editionYear'>>(
  events: T[],
): T[] {
  return [...events].sort((a, b) => {
    const aDate = a.eventDate || '';
    const bDate = b.eventDate || '';
    if (aDate !== bDate) {
      if (!aDate) return 1;
      if (!bDate) return -1;
      return aDate < bDate ? -1 : 1;
    }
    const byName = a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' });
    if (byName !== 0) return byName;
    return (a.editionYear ?? 0) - (b.editionYear ?? 0);
  });
}

/**
 * Edições do período atual. `archived` nunca conta, mesmo com a flag ligada
 * por engano (a migration 0008 também impede esse estado no banco).
 */
export function currentPeriodEvents(events: EventRecord[]): EventRecord[] {
  return sortEventsForDisplay(
    events.filter(
      (event) => event.isCurrentPeriod === true && (event.status ?? 'open') !== 'archived',
    ),
  );
}

/**
 * Edições históricas: encerradas ou arquivadas e fora do período atual.
 *
 * Edições futuras em planejamento e edições abertas que não estão no período
 * atual NÃO entram no histórico. Assim o seletor de Reservas > Histórico nunca
 * mistura uma temporada futura com os anos já realizados.
 */
export function historicalEvents(events: EventRecord[]): EventRecord[] {
  const currentIds = new Set(currentPeriodEvents(events).map((event) => event.id));
  return events.filter((event) => {
    if (currentIds.has(event.id)) return false;
    const status = event.status ?? 'open';
    return status === 'closed' || status === 'archived';
  });
}

/** Edições futuras em planejamento, fora do período atual e do histórico. */
export function upcomingEvents(events: EventRecord[]): EventRecord[] {
  const currentIds = new Set(currentPeriodEvents(events).map((event) => event.id));
  return events.filter(
    (event) => !currentIds.has(event.id) && (event.status ?? 'open') === 'planning',
  );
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
