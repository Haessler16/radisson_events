import type {
  EventMetricSnapshotRecord,
  EventRecord,
  EventTypeRecord,
  LegacyFinancialQuality,
  LegacyFinancialRecord,
  PaymentRecord,
  ReservationRecord,
} from './types.ts';

/**
 * Funções puras de análise por edição.
 *
 * Regras aplicadas aqui:
 * - reservas canceladas nunca entram;
 * - lista de espera entra somente se pedida explicitamente (padrão: não);
 * - o total vendido usa o total registrado na reserva, nunca recalculado com
 *   os preços atuais;
 * - valores financeiros históricos vêm dos campos/tabela legados, com aviso de
 *   qualidade; saldo só é calculado quando a fonte é completa;
 * - edições de tipos diferentes não são comparadas por padrão.
 */

export type FinancialQuality = LegacyFinancialQuality;

export type EditionMetrics = {
  reservations: number;
  adults: number;
  children: number;
  courtesy: number;
  guests: number;
  soldCents: number;
  /** null quando a fonte não permite afirmar o valor recebido. */
  receivedCents: number | null;
  /** null quando o saldo não pode ser calculado com segurança. */
  pendingCents: number | null;
  financialQuality: FinancialQuality;
  isHistorical: boolean;
  hasDailySnapshots: boolean;
};

export type MetricsReservation = Pick<
  ReservationRecord,
  | 'id'
  | 'eventId'
  | 'adults'
  | 'children'
  | 'courtesy'
  | 'totalCents'
  | 'legacyDueCents'
  | 'isHistorical'
  | 'canceledAt'
  | 'waitlist'
  | 'dataQualityFlags'
>;

export type MetricsPayment = Pick<PaymentRecord, 'reservationId' | 'amountCents' | 'origin'>;

export type ResolvedEventType = {
  id: string;
  slug: string;
  name: string;
};

export type EventTypeOption = {
  id: string;
  name: string;
};

export type EditionOption = {
  id: string;
  eventTypeId: string;
  year: number;
  label: string;
};

const REVEILLON_PATTERN = /reveillon|réveillon|ano novo/i;

const FINANCIAL_REVIEW_FLAGS = [
  'pagamento_vazio',
  'pagamento_texto',
  'pagamento_negativo',
  'total_vazio',
  'total_texto',
  'saldo_divergente',
  'pagamento_acima_total',
];

function normalizeEventKey(value: string): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeInteger(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0;
}

export function resolveEventType(
  event: Pick<EventRecord, 'eventTypeId' | 'name' | 'slug'>,
  eventTypes: EventTypeRecord[] = [],
): ResolvedEventType {
  if (event.eventTypeId) {
    const byId = eventTypes.find((type) => type.id === event.eventTypeId);
    if (byId) return { id: byId.id, slug: byId.slug, name: byId.name };
  }

  const nameKey = normalizeEventKey(event.name);
  const byName = eventTypes.find(
    (type) =>
      normalizeEventKey(type.name) === nameKey || normalizeEventKey(type.slug) === nameKey,
  );
  if (byName) return { id: byName.id, slug: byName.slug, name: byName.name };

  const nameKeyForSlug = normalizeEventKey(event.name).replace(/[^a-z0-9]+/g, '-');
  const slug = REVEILLON_PATTERN.test(event.name)
    ? 'reveillon'
    : nameKeyForSlug.includes('natal')
      ? 'natal'
      : nameKeyForSlug.replace(/^-|-$/g, '') || 'evento';
  return {
    id: event.eventTypeId ?? `tipo:${slug}`,
    slug,
    name: event.name,
  };
}

export function eventTypeOptions(
  events: EventRecord[],
  eventTypes: EventTypeRecord[] = [],
): EventTypeOption[] {
  const options = new Map<string, EventTypeOption>();
  for (const event of events) {
    const resolved = resolveEventType(event, eventTypes);
    if (!options.has(resolved.id)) {
      options.set(resolved.id, { id: resolved.id, name: resolved.name });
    }
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

function editionYearOf(event: EventRecord): number {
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

export function editionOptions(
  events: EventRecord[],
  eventTypes: EventTypeRecord[] = [],
): EditionOption[] {
  return events
    .map((event) => {
      const type = resolveEventType(event, eventTypes);
      const year = editionYearOf(event);
      return {
        id: event.id,
        eventTypeId: type.id,
        year,
        label: `${type.name} ${year}`,
      };
    })
    .sort((a, b) => b.year - a.year || a.label.localeCompare(b.label, 'pt-BR'));
}

export function editionsForType(
  editions: EditionOption[],
  eventTypeId: string,
): EditionOption[] {
  return editions
    .filter((edition) => edition.eventTypeId === eventTypeId)
    .sort((a, b) => b.year - a.year || a.label.localeCompare(b.label, 'pt-BR'));
}

/** Duas edições mais recentes do mesmo tipo; vazio quando não há duas. */
export function defaultEditionPair(
  editions: EditionOption[],
  eventTypeId: string,
): { referenceEditionId: string; comparisonEditionId: string } {
  const list = editionsForType(editions, eventTypeId);
  return {
    referenceEditionId: list[0]?.id ?? '',
    comparisonEditionId: list[1]?.id ?? '',
  };
}

export type MetricDifference = {
  absolute: number;
  /** null quando a base anterior é zero ou negativa. */
  percentage: number | null;
  direction: 'up' | 'down' | 'flat';
};

export function metricDifference(current: number, previous: number): MetricDifference {
  const safeCurrent = sanitizeInteger(current);
  const safePrevious = sanitizeInteger(previous);
  const absolute = safeCurrent - safePrevious;
  return {
    absolute,
    percentage: safePrevious > 0 ? (absolute / safePrevious) * 100 : null,
    direction: absolute > 0 ? 'up' : absolute < 0 ? 'down' : 'flat',
  };
}

type LegacyRow = {
  totalCents: number | null;
  paidCents: number | null;
  dueCents: number | null;
};

export function legacyRowQuality(row: LegacyRow): FinancialQuality {
  if (row.totalCents === null) return 'unknown';
  if (row.paidCents === null || row.dueCents === null) return 'partial';
  if (row.paidCents > row.totalCents) return 'review';
  if (Math.abs(row.totalCents - row.paidCents - row.dueCents) > 1) return 'review';
  return 'complete';
}

function deriveLegacyRow(
  reservation: MetricsReservation,
  payments: MetricsPayment[],
): LegacyRow {
  const flags = new Set(reservation.dataQualityFlags ?? []);
  const paidUnknown = ['pagamento_vazio', 'pagamento_texto', 'pagamento_negativo'].some((flag) =>
    flags.has(flag),
  );
  const importedPaid = payments
    .filter(
      (payment) =>
        payment.reservationId === reservation.id && payment.origin === 'imported',
    )
    .reduce((sum, payment) => sum + sanitizeInteger(payment.amountCents), 0);

  return {
    totalCents: typeof reservation.totalCents === 'number' ? reservation.totalCents : null,
    paidCents: paidUnknown ? null : importedPaid,
    dueCents: reservation.legacyDueCents ?? null,
  };
}

function aggregateQuality(qualities: FinancialQuality[]): FinancialQuality {
  if (qualities.length === 0) return 'unknown';
  if (qualities.includes('review')) return 'review';
  if (qualities.every((quality) => quality === 'complete')) return 'complete';
  if (qualities.some((quality) => quality === 'complete' || quality === 'partial')) {
    return 'partial';
  }
  return 'unknown';
}

function legacyFinancials(
  rows: MetricsReservation[],
  payments: MetricsPayment[],
  records: LegacyFinancialRecord[],
) {
  const byReservation = new Map(records.map((record) => [record.reservationId, record]));
  const values = rows.map((reservation) => {
    const derived = deriveLegacyRow(reservation, payments);
    const record = byReservation.get(reservation.id);
    return {
      totalCents: record?.totalCents ?? derived.totalCents,
      paidCents: record?.paidCents ?? derived.paidCents,
      dueCents: record?.dueCents ?? derived.dueCents,
    };
  });

  const qualities = values.map(legacyRowQuality);
  const allPaidKnown = values.length > 0 && values.every((value) => value.paidCents !== null);
  const allComplete = values.length > 0 && qualities.every((quality) => quality === 'complete');

  return {
    receivedCents: allPaidKnown
      ? values.reduce((sum, value) => sum + (value.paidCents ?? 0), 0)
      : null,
    pendingCents: allComplete
      ? values.reduce((sum, value) => sum + (value.dueCents ?? 0), 0)
      : null,
    financialQuality: aggregateQuality(qualities),
  };
}

function operationalFinancials(
  rows: MetricsReservation[],
  payments: MetricsPayment[],
  soldCents: number,
) {
  const ids = new Set(rows.map((reservation) => reservation.id));
  const receivedCents = payments
    .filter((payment) => ids.has(payment.reservationId))
    .reduce((sum, payment) => sum + sanitizeInteger(payment.amountCents), 0);
  const risky = rows.some((reservation) => {
    const flags = reservation.dataQualityFlags ?? [];
    return FINANCIAL_REVIEW_FLAGS.some((flag) => flags.includes(flag));
  });

  return {
    receivedCents,
    pendingCents: Math.max(0, soldCents - receivedCents),
    financialQuality: (risky ? 'partial' : 'complete') as FinancialQuality,
  };
}

export function computeEditionMetrics(input: {
  event: EventRecord;
  reservations: MetricsReservation[];
  payments: MetricsPayment[];
  legacyFinancials?: LegacyFinancialRecord[];
  snapshots?: EventMetricSnapshotRecord[];
  includeWaitlist?: boolean;
}): EditionMetrics {
  const includeWaitlist = input.includeWaitlist ?? false;
  const rows = input.reservations.filter(
    (reservation) =>
      reservation.eventId === input.event.id &&
      !reservation.canceledAt &&
      (includeWaitlist || !reservation.waitlist),
  );

  const adults = rows.reduce((sum, row) => sum + sanitizeInteger(row.adults), 0);
  const children = rows.reduce((sum, row) => sum + sanitizeInteger(row.children), 0);
  const courtesy = rows.reduce((sum, row) => sum + sanitizeInteger(row.courtesy), 0);
  const soldCents = rows.reduce(
    (sum, row) => sum + Math.max(0, sanitizeInteger(row.totalCents)),
    0,
  );

  // A natureza da análise vem da edição (status), não das linhas: uma edição
  // aberta pode ter todas as reservas importadas e continuar operacional.
  const isHistorical = (input.event.status ?? 'open') === 'archived';

  const financial = isHistorical
    ? {
        soldCents,
        ...legacyFinancials(rows, input.payments, input.legacyFinancials ?? []),
      }
    : { soldCents, ...operationalFinancials(rows, input.payments, soldCents) };

  return {
    reservations: rows.length,
    adults,
    children,
    courtesy,
    guests: adults + children + courtesy,
    soldCents: financial.soldCents,
    receivedCents: financial.receivedCents,
    pendingCents: financial.pendingCents,
    financialQuality: rows.length === 0 ? 'unknown' : financial.financialQuality,
    isHistorical,
    hasDailySnapshots: (input.snapshots ?? []).some(
      (snapshot) => snapshot.eventId === input.event.id,
    ),
  };
}
