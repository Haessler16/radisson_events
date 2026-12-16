/**
 * Implementação JSON da fronteira de leitura.
 *
 * Uso exclusivo de desenvolvimento/testes. `snapshot()` é aceitável aqui
 * porque não existe banco remoto; o repositório de produção é o Supabase.
 * As projeções, filtros, ordenação e cursores são idênticos aos do Supabase.
 */
import type {
  DataSnapshot,
  EmployeeRecord,
  EventRecord,
  ReservationRecord,
} from '../domain/types.ts';
import { JsonStore } from './json-store.ts';
import {
  buildCursorPage,
  decodeCursor,
  filterFingerprint,
  type CursorPosition,
} from '../application/events/cursor.ts';
import { EventReadError } from '../application/events/errors.ts';
import type {
  AuthorizedReservationRow,
  EditionMetricsData,
  EditionMetricsQuery,
  EventEditionListQuery,
  EventEditionReadModel,
  EventReadRepository,
  EventTypeListQuery,
  EventTypeReadModel,
  GetReservationQuery,
  ReservationDetailData,
  ReservationListItem,
  ReservationListQuery,
  ReservationPaymentRow,
  SafeReservationRow,
  SensitiveReservationFields,
} from '../application/events/ports.ts';

type SnapshotSource = Pick<JsonStore, 'snapshot'>;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function editionYearOf(event: EventRecord): number | null {
  return typeof event.editionYear === 'number' && Number.isFinite(event.editionYear)
    ? Math.trunc(event.editionYear)
    : null;
}

function compareEventTypes(a: EventTypeReadModel, b: EventTypeReadModel): number {
  return cmp(a.slug, b.slug) || cmp(a.id, b.id);
}

function compareEditions(a: EventEditionReadModel, b: EventEditionReadModel): number {
  const yearA = editionYearOf(a);
  const yearB = editionYearOf(b);
  if (yearA !== yearB) {
    // Ordenação: edition_year DESC NULLS LAST.
    if (yearA === null) return 1;
    if (yearB === null) return -1;
    return yearB - yearA;
  }
  return cmp(a.slug, b.slug) || cmp(a.id, b.id);
}

function compareReservations(a: ReservationRecord, b: ReservationRecord): number {
  // Ordenação: created_at DESC, id DESC.
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return cmp(b.id, a.id);
}

function eventTypePosition(event: EventTypeReadModel): CursorPosition {
  return { sortKey: event.slug, id: event.id };
}

function editionPosition(event: EventEditionReadModel): CursorPosition {
  const year = editionYearOf(event);
  // Slug não contém "|" (slugify), então o par ano|slug é seguro no cursor.
  return { sortKey: `${year === null ? '' : String(year)}|${event.slug}`, id: event.id };
}

function parseEditionCursor(position: CursorPosition): { year: number | null; slug: string } {
  const separator = position.sortKey.indexOf('|');
  if (separator < 0) throw new EventReadError('INVALID_CURSOR');
  const rawYear = position.sortKey.slice(0, separator);
  const slug = position.sortKey.slice(separator + 1);
  if (rawYear === '') return { year: null, slug };
  const year = Number(rawYear);
  if (!Number.isInteger(year)) throw new EventReadError('INVALID_CURSOR');
  return { year, slug };
}

function afterEventType(event: EventTypeReadModel, cursor: CursorPosition): boolean {
  const bySlug = cmp(event.slug, cursor.sortKey);
  return bySlug > 0 || (bySlug === 0 && cmp(event.id, cursor.id) > 0);
}

function afterEdition(event: EventEditionReadModel, cursor: CursorPosition): boolean {
  const { year, slug } = parseEditionCursor(cursor);
  const eventYear = editionYearOf(event);
  if (eventYear !== year) {
    if (eventYear === null) return year !== null;
    if (year === null) return false;
    return eventYear < year;
  }
  const bySlug = cmp(event.slug, slug);
  return bySlug > 0 || (bySlug === 0 && cmp(event.id, cursor.id) > 0);
}

function afterReservation(reservation: ReservationRecord, cursor: CursorPosition): boolean {
  if (reservation.createdAt !== cursor.sortKey) {
    return reservation.createdAt < cursor.sortKey;
  }
  return cmp(reservation.id, cursor.id) < 0;
}

function toSafeReservation(row: ReservationRecord): SafeReservationRow {
  return {
    id: row.id,
    eventId: row.eventId,
    employeeId: row.employeeId,
    guestName: row.guestName,
    bookingCode: row.bookingCode,
    stay: row.stay,
    adults: row.adults,
    children: row.children,
    courtesy: row.courtesy,
    totalCents: row.totalCents,
    legacyDueCents: row.legacyDueCents,
    isHistorical: row.isHistorical,
    source: row.source,
    waitlist: row.waitlist,
    canceledAt: row.canceledAt,
    statusOverride: row.statusOverride,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toSensitiveFields(row: ReservationRecord): SensitiveReservationFields {
  return {
    phone: row.phone,
    notes: row.notes,
    sourceFile: row.sourceFile,
    sourceSheet: row.sourceSheet,
    sourceRow: row.sourceRow,
    sourceRaw: row.sourceRaw ?? null,
    statusOverrideReason: row.statusOverrideReason,
    canceledReason: row.canceledReason,
    dataQualityFlags: row.dataQualityFlags,
  };
}

function toAuthorizedReservation(row: ReservationRecord): AuthorizedReservationRow {
  return { ...toSafeReservation(row), ...toSensitiveFields(row) };
}

function toPaymentRows(snapshot: DataSnapshot, reservationIds: Set<string>): ReservationPaymentRow[] {
  return snapshot.payments
    .filter((payment) => reservationIds.has(payment.reservationId))
    .map((payment) => ({
      id: payment.id,
      reservationId: payment.reservationId,
      amountCents: payment.amountCents,
      paidAt: payment.paidAt,
      origin: payment.origin,
    }));
}

function groupPayments(
  snapshot: DataSnapshot,
  reservationIds: Set<string>,
): Map<string, ReservationPaymentRow[]> {
  const grouped = new Map<string, ReservationPaymentRow[]>();
  for (const payment of toPaymentRows(snapshot, reservationIds)) {
    const list = grouped.get(payment.reservationId) ?? [];
    list.push(payment);
    grouped.set(payment.reservationId, list);
  }
  return grouped;
}

function eventMaps(snapshot: DataSnapshot) {
  return {
    events: new Map(snapshot.events.map((event) => [event.id, event])),
    employees: new Map(snapshot.employees.map((employee: EmployeeRecord) => [employee.id, employee])),
  };
}

export class JsonEventReadRepository implements EventReadRepository {
  private readonly store: SnapshotSource;

  constructor(store: SnapshotSource = new JsonStore()) {
    this.store = store;
  }

  private async snapshot(): Promise<DataSnapshot> {
    return this.store.snapshot();
  }

  async listEventTypes(query: EventTypeListQuery): Promise<{
    items: EventTypeReadModel[];
    nextCursor: string | null;
  }> {
    const snapshot = await this.snapshot();
    const fingerprint = filterFingerprint('event_types', {});
    const cursor = decodeCursor(query.cursor, 'event_types', fingerprint);
    const rows = snapshot.eventTypes
      .filter((eventType) => (cursor ? afterEventType(eventType, cursor) : true))
      .sort(compareEventTypes)
      .slice(0, query.limit + 1);

    return buildCursorPage(rows, query.limit, 'event_types', fingerprint, eventTypePosition);
  }

  async listEventEditions(query: EventEditionListQuery): Promise<{
    items: EventEditionReadModel[];
    nextCursor: string | null;
  }> {
    const snapshot = await this.snapshot();
    const fingerprint = filterFingerprint('event_editions', {
      eventTypeId: query.eventTypeId,
      status: query.status,
      year: query.year,
    });
    const cursor = decodeCursor(query.cursor, 'event_editions', fingerprint);
    const rows = snapshot.events
      .filter((event) => {
        if (query.eventTypeId && event.eventTypeId !== query.eventTypeId) return false;
        if (query.status && (event.status ?? 'open') !== query.status) return false;
        if (query.year !== undefined && editionYearOf(event) !== query.year) return false;
        return cursor ? afterEdition(event, cursor) : true;
      })
      .sort(compareEditions)
      .slice(0, query.limit + 1);

    return buildCursorPage(rows, query.limit, 'event_editions', fingerprint, editionPosition);
  }

  async getEventEdition(eventId: string): Promise<EventEditionReadModel | null> {
    const snapshot = await this.snapshot();
    return snapshot.events.find((event) => event.id === eventId) ?? null;
  }

  async listReservations(query: ReservationListQuery): Promise<{
    items: ReservationListItem[];
    nextCursor: string | null;
  }> {
    const snapshot = await this.snapshot();
    const fingerprint = filterFingerprint('reservations', {
      eventId: query.eventId,
      query: query.query,
      includeWaitlist: query.includeWaitlist,
      includeCanceled: query.includeCanceled,
    });
    const cursor = decodeCursor(query.cursor, 'reservations', fingerprint);
    const needle = query.query ? query.query.toLocaleLowerCase('pt-BR') : '';

    const rows = snapshot.reservations
      .filter((reservation) => {
        if (query.eventId && reservation.eventId !== query.eventId) return false;
        if (!query.includeCanceled && reservation.canceledAt) return false;
        if (!query.includeWaitlist && reservation.waitlist) return false;
        if (needle) {
          const haystack = `${reservation.guestName} ${reservation.bookingCode}`.toLocaleLowerCase(
            'pt-BR',
          );
          if (!haystack.includes(needle)) return false;
        }
        return cursor ? afterReservation(reservation, cursor) : true;
      })
      .sort(compareReservations)
      .slice(0, query.limit + 1);

    const page = buildCursorPage(rows, query.limit, 'reservations', fingerprint, (reservation) => ({
      sortKey: reservation.createdAt,
      id: reservation.id,
    }));

    const { events, employees } = eventMaps(snapshot);
    const payments = groupPayments(snapshot, new Set(page.items.map((row) => row.id)));
    return {
      items: page.items.map((reservation) => {
        const event = events.get(reservation.eventId);
        const employee = reservation.employeeId ? employees.get(reservation.employeeId) : undefined;
        return {
          reservation: toSafeReservation(reservation),
          payments: payments.get(reservation.id) ?? [],
          eventName: event?.name ?? 'Evento removido',
          eventSlug: event?.slug ?? '',
          employeeName: employee?.name ?? null,
        };
      }),
      nextCursor: page.nextCursor,
    };
  }

  async getReservation(query: GetReservationQuery): Promise<ReservationDetailData | null> {
    const snapshot = await this.snapshot();
    const reservation = snapshot.reservations.find((row) => row.id === query.id);
    if (!reservation) return null;

    const { events, employees } = eventMaps(snapshot);
    const event = events.get(reservation.eventId);
    const employee = reservation.employeeId ? employees.get(reservation.employeeId) : undefined;
    const legacy =
      snapshot.legacyFinancials.find((record) => record.reservationId === reservation.id) ?? null;

    return {
      // Admin recebe os campos sensíveis; operador recebe apenas a projeção segura.
      reservation: query.sensitive
        ? toAuthorizedReservation(reservation)
        : toSafeReservation(reservation),
      payments: toPaymentRows(snapshot, new Set([reservation.id])),
      eventName: event?.name ?? 'Evento removido',
      eventSlug: event?.slug ?? '',
      employeeName: employee?.name ?? null,
      legacy,
    };
  }

  async getEditionMetricsData(query: EditionMetricsQuery): Promise<EditionMetricsData | null> {
    const snapshot = await this.snapshot();
    const event = snapshot.events.find((row) => row.id === query.eventId);
    if (!event) return null;

    const reservations = snapshot.reservations.filter(
      (reservation) => reservation.eventId === query.eventId,
    );
    // Consulta o máximo e recusa acima do limite; nunca calcula com truncamento.
    if (reservations.length > query.maxReservations) {
      throw new EventReadError('RESULT_TOO_LARGE');
    }

    const reservationIds = new Set(reservations.map((reservation) => reservation.id));
    return {
      event,
      reservations,
      payments: snapshot.payments
        .filter((payment) => reservationIds.has(payment.reservationId))
        .map((payment) => ({
          reservationId: payment.reservationId,
          amountCents: payment.amountCents,
          origin: payment.origin,
        })),
      legacyFinancials: snapshot.legacyFinancials.filter((record) =>
        reservationIds.has(record.reservationId),
      ),
      snapshots: snapshot.metricSnapshots
        .filter((item) => item.eventId === query.eventId)
        .map((item) => ({ eventId: item.eventId })),
    };
  }
}
