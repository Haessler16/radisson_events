/**
 * Repositório de leitura para produção (Supabase/PostgREST).
 *
 * - Recebe APENAS o access token do usuário; nunca usa service role.
 * - Seleciona colunas específicas por operação.
 * - Aplica filtros/ordenação/paginação no banco (keyset, sem OFFSET).
 * - Traduz falhas para erros de aplicação sem expor mensagens do Supabase.
 */
import type {
  EventRecord,
  LegacyFinancialRecord,
  PaymentOrigin,
  ReservationSource,
} from '../domain/types.ts';
import { toEvent, toEventType, toLegacyFinancial } from './mappers.ts';
import {
  getSupabasePublishableKey,
  getSupabaseUrl,
  SupabaseRest,
} from './rest.ts';
import { AppError } from '../security/errors.ts';
import {
  buildCursorPage,
  decodeCursor,
  filterFingerprint,
  type CursorPosition,
} from '../application/events/cursor.ts';
import { EventReadError, mapUpstreamError } from '../application/events/errors.ts';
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

type Row = Record<string, unknown>;

export type SupabaseReadClient = {
  select<T>(
    table: string,
    query?: string,
    options?: { quiet?: boolean; range?: { from: number; to: number } },
  ): Promise<T[]>;
  /** Opcional: consulta com contagem exata (usada para métricas). */
  selectRange?<T>(
    table: string,
    query: string,
    options: { range: { from: number; to: number }; quiet?: boolean },
  ): Promise<{ rows: T[]; total: number | null }>;
};

const str = (value: unknown): string =>
  typeof value === 'string' ? value : value == null ? '' : String(value);
const num = (value: unknown): number => (typeof value === 'number' ? value : Number(value) || 0);
const bool = (value: unknown): boolean => value === true || value === 'true';
const nullableStr = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;
const nullableNum = (value: unknown): number | null =>
  value === null || value === undefined || value === '' ? null : Number(value);

const EVENT_TYPE_COLUMNS = 'id,slug,name,description,active,created_at';
const EDITION_COLUMNS =
  'id,slug,name,event_date,adult_price_cents,child_price_cents,created_at,event_type_id,edition_year,status,description,is_current_period';
const SAFE_RESERVATION_COLUMNS =
  'id,event_id,employee_id,guest_name,booking_code,stay,adults_count,children_count,courtesy_count,total_cents,legacy_due_cents,is_historical,source,waitlist,canceled_at,status_override,created_at,updated_at';
const SENSITIVE_RESERVATION_COLUMNS =
  'phone,notes,source_file,source_sheet,source_row,source_raw,status_override_reason,canceled_reason,data_quality_flags';
const PAYMENT_COLUMNS = 'id,reservation_id,amount_cents,paid_at,origin';
const METRICS_RESERVATION_COLUMNS =
  'id,event_id,adults_count,children_count,courtesy_count,total_cents,legacy_due_cents,is_historical,canceled_at,waitlist,data_quality_flags';
const LEGACY_COLUMNS =
  'reservation_id,total_cents,paid_cents,due_cents,financial_status,source_file,source_sheet,source_row,note,created_at,updated_at';
const EVENT_NAME_COLUMNS = 'id,name,slug';
const EMPLOYEE_COLUMNS = 'id,name';

const IN_CHUNK_SIZE = 100;

const encode = (value: string): string => encodeURIComponent(value);

function inFilter(column: string, ids: string[]): string {
  return `${column}=in.(${ids.map(encode).join(',')})`;
}

function toSafeReservationRow(row: Row): SafeReservationRow {
  return {
    id: str(row.id),
    eventId: str(row.event_id),
    employeeId: nullableStr(row.employee_id),
    guestName: str(row.guest_name),
    bookingCode: str(row.booking_code),
    stay: bool(row.stay),
    adults: num(row.adults_count),
    children: num(row.children_count),
    courtesy: num(row.courtesy_count),
    totalCents: num(row.total_cents),
    legacyDueCents: nullableNum(row.legacy_due_cents),
    isHistorical: bool(row.is_historical),
    source: row.source === 'import' ? ('import' as ReservationSource) : ('manual' as ReservationSource),
    waitlist: bool(row.waitlist),
    canceledAt: nullableStr(row.canceled_at),
    statusOverride: (nullableStr(row.status_override) as SafeReservationRow['statusOverride']) ?? null,
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

function toSensitiveFields(row: Row): SensitiveReservationFields {
  return {
    phone: str(row.phone),
    notes: str(row.notes),
    sourceFile: nullableStr(row.source_file),
    sourceSheet: nullableStr(row.source_sheet),
    sourceRow: nullableNum(row.source_row),
    sourceRaw:
      row.source_raw && typeof row.source_raw === 'object' && !Array.isArray(row.source_raw)
        ? (row.source_raw as SensitiveReservationFields['sourceRaw'])
        : null,
    statusOverrideReason: nullableStr(row.status_override_reason),
    canceledReason: nullableStr(row.canceled_reason),
    dataQualityFlags: Array.isArray(row.data_quality_flags)
      ? (row.data_quality_flags as string[])
      : [],
  };
}

function toAuthorizedReservation(row: Row): AuthorizedReservationRow {
  return { ...toSafeReservationRow(row), ...toSensitiveFields(row) };
}

function toPaymentRows(rows: Row[]): ReservationPaymentRow[] {
  return rows.map((row) => ({
    id: str(row.id),
    reservationId: str(row.reservation_id),
    amountCents: num(row.amount_cents),
    paidAt: str(row.paid_at),
    origin: (row.origin === 'imported' ? 'imported' : 'manual') as PaymentOrigin,
  }));
}

function editionYearOf(event: EventEditionReadModel): number | null {
  return typeof event.editionYear === 'number' && Number.isFinite(event.editionYear)
    ? Math.trunc(event.editionYear)
    : null;
}

function editionPosition(event: EventEditionReadModel): CursorPosition {
  const year = editionYearOf(event);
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

function cursorFilterEventTypes(cursor: CursorPosition): string {
  const key = encode(cursor.sortKey);
  const id = encode(cursor.id);
  return `or=(slug.gt.${key},and(slug.eq.${key},id.gt.${id}))`;
}

function cursorFilterEditions(cursor: CursorPosition): string {
  const { year, slug } = parseEditionCursor(cursor);
  const key = encode(slug);
  const id = encode(cursor.id);
  if (year === null) {
    return `or=(and(edition_year.is.null,slug.gt.${key}),and(edition_year.is.null,slug.eq.${key},id.gt.${id}))`;
  }
  return `or=(edition_year.lt.${year},edition_year.is.null,and(edition_year.eq.${year},slug.gt.${key}),and(edition_year.eq.${year},slug.eq.${key},id.gt.${id}))`;
}

function cursorFilterReservations(cursor: CursorPosition): string {
  const key = encode(cursor.sortKey);
  const id = encode(cursor.id);
  return `or=(created_at.lt.${key},and(created_at.eq.${key},id.lt.${id}))`;
}

/** Remove metacaracteres do operador `ilike` do PostgREST. */
function sanitizeIlikeTerm(value: string): string {
  return value.replace(/[*(),%\\]/g, ' ').replace(/\s+/g, ' ').trim();
}

async function withMappedErrors<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw mapUpstreamError(error);
  }
}

export class SupabaseEventReadRepository implements EventReadRepository {
  private readonly rest: SupabaseReadClient;

  constructor(rest: SupabaseReadClient) {
    this.rest = rest;
  }

  async listEventTypes(query: EventTypeListQuery): Promise<{
    items: EventTypeReadModel[];
    nextCursor: string | null;
  }> {
    return withMappedErrors(async () => {
      const fingerprint = filterFingerprint('event_types', {});
      const cursor = decodeCursor(query.cursor, 'event_types', fingerprint);
      const parts = [
        `select=${EVENT_TYPE_COLUMNS}`,
        'order=slug.asc,id.asc',
        `limit=${query.limit + 1}`,
        ...(cursor ? [cursorFilterEventTypes(cursor)] : []),
      ];
      const rows = await this.rest.select<Row>('event_types', parts.join('&'));
      const events = rows.map(toEventType);
      return buildCursorPage(
        events,
        query.limit,
        'event_types',
        fingerprint,
        (event) => ({ sortKey: event.slug, id: event.id }),
      );
    });
  }

  async listEventEditions(query: EventEditionListQuery): Promise<{
    items: EventEditionReadModel[];
    nextCursor: string | null;
  }> {
    return withMappedErrors(async () => {
      const fingerprint = filterFingerprint('event_editions', {
        eventTypeId: query.eventTypeId,
        status: query.status,
        year: query.year,
      });
      const cursor = decodeCursor(query.cursor, 'event_editions', fingerprint);
      const filters: string[] = [];
      if (query.eventTypeId) filters.push(`event_type_id=eq.${encode(query.eventTypeId)}`);
      if (query.status) filters.push(`status=eq.${encode(query.status)}`);
      if (query.year !== undefined) filters.push(`edition_year=eq.${query.year}`);
      if (cursor) filters.push(cursorFilterEditions(cursor));

      const parts = [
        `select=${EDITION_COLUMNS}`,
        'order=edition_year.desc.nullslast,slug.asc,id.asc',
        `limit=${query.limit + 1}`,
        ...filters,
      ];
      const rows = await this.rest.select<Row>('events', parts.join('&'));
      const events = rows.map(toEvent);
      return buildCursorPage(events, query.limit, 'event_editions', fingerprint, editionPosition);
    });
  }

  async getEventEdition(eventId: string): Promise<EventEditionReadModel | null> {
    return withMappedErrors(async () => {
      const rows = await this.rest.select<Row>(
        'events',
        `select=${EDITION_COLUMNS}&id=eq.${encode(eventId)}&limit=1`,
      );
      return rows[0] ? toEvent(rows[0]) : null;
    });
  }

  async listReservations(query: ReservationListQuery): Promise<{
    items: ReservationListItem[];
    nextCursor: string | null;
  }> {
    return withMappedErrors(async () => {
      const fingerprint = filterFingerprint('reservations', {
        eventId: query.eventId,
        query: query.query,
        includeWaitlist: query.includeWaitlist,
        includeCanceled: query.includeCanceled,
      });
      const cursor = decodeCursor(query.cursor, 'reservations', fingerprint);
      const filters: string[] = [];
      if (query.eventId) filters.push(`event_id=eq.${encode(query.eventId)}`);
      if (!query.includeWaitlist) filters.push('waitlist=eq.false');
      if (!query.includeCanceled) filters.push('canceled_at=is.null');
      const term = query.query ? sanitizeIlikeTerm(query.query) : '';
      if (term) {
        const wildcard = encode(`*${term}*`);
        filters.push(`or=(guest_name.ilike.${wildcard},booking_code.ilike.${wildcard})`);
      }
      if (cursor) filters.push(cursorFilterReservations(cursor));

      const parts = [
        `select=${SAFE_RESERVATION_COLUMNS}`,
        'order=created_at.desc,id.desc',
        `limit=${query.limit + 1}`,
        ...filters,
      ];
      const rows = await this.rest.select<Row>('reservations', parts.join('&'));
      if (rows.length === 0) return { items: [], nextCursor: null };

      const reservationIds = rows.map((row) => str(row.id)).filter(Boolean);
      const eventIds = [...new Set(rows.map((row) => str(row.event_id)).filter(Boolean))];
      const employeeIds = [
        ...new Set(rows.map((row) => nullableStr(row.employee_id)).filter((id): id is string => !!id)),
      ];

      const [payments, events, employees] = await Promise.all([
        this.selectInChunks('payments', PAYMENT_COLUMNS, 'reservation_id', reservationIds),
        eventIds.length
          ? this.rest.select<Row>(
              'events',
              `select=${EVENT_NAME_COLUMNS}&${inFilter('id', eventIds)}`,
            )
          : Promise.resolve([]),
        employeeIds.length
          ? this.rest.select<Row>(
              'employees',
              `select=${EMPLOYEE_COLUMNS}&${inFilter('id', employeeIds)}`,
            )
          : Promise.resolve([]),
      ]);

      const paymentsByReservation = new Map<string, ReservationPaymentRow[]>();
      for (const payment of toPaymentRows(payments)) {
        const list = paymentsByReservation.get(payment.reservationId) ?? [];
        list.push(payment);
        paymentsByReservation.set(payment.reservationId, list);
      }
      const eventById = new Map(events.map((row) => [str(row.id), row]));
      const employeeById = new Map(employees.map((row) => [str(row.id), row]));

      const page = buildCursorPage(
        rows.map(toSafeReservationRow),
        query.limit,
        'reservations',
        fingerprint,
        (reservation) => ({ sortKey: reservation.createdAt, id: reservation.id }),
      );

      return {
        items: page.items.map((reservation) => {
          const event = eventById.get(reservation.eventId);
          const employee = reservation.employeeId
            ? employeeById.get(reservation.employeeId)
            : undefined;
          return {
            reservation,
            payments: paymentsByReservation.get(reservation.id) ?? [],
            eventName: event ? str(event.name) : 'Evento removido',
            eventSlug: event ? str(event.slug) : '',
            employeeName: employee ? str(employee.name) : null,
          };
        }),
        nextCursor: page.nextCursor,
      };
    });
  }

  async getReservation(query: GetReservationQuery): Promise<ReservationDetailData | null> {
    return withMappedErrors(async () => {
      const columns = query.sensitive
        ? `${SAFE_RESERVATION_COLUMNS},${SENSITIVE_RESERVATION_COLUMNS}`
        : SAFE_RESERVATION_COLUMNS;
      const rows = await this.rest.select<Row>(
        'reservations',
        `select=${columns}&id=eq.${encode(query.id)}&limit=1`,
      );
      const row = rows[0];
      if (!row) return null;

      const reservation = query.sensitive
        ? toAuthorizedReservation(row)
        : toSafeReservationRow(row);
      const eventId = reservation.eventId;
      const employeeId = reservation.employeeId;

      const [payments, events, employees, legacyRows] = await Promise.all([
        this.rest.select<Row>(
          'payments',
          `select=${PAYMENT_COLUMNS}&reservation_id=eq.${encode(reservation.id)}&order=paid_at.asc`,
        ),
        eventId
          ? this.rest.select<Row>(
              'events',
              `select=${EVENT_NAME_COLUMNS}&id=eq.${encode(eventId)}&limit=1`,
            )
          : Promise.resolve([]),
        employeeId
          ? this.rest.select<Row>(
              'employees',
              `select=${EMPLOYEE_COLUMNS}&id=eq.${encode(employeeId)}&limit=1`,
            )
          : Promise.resolve([]),
        this.selectOptional(
          'reservation_legacy_financials',
          `select=${LEGACY_COLUMNS}&reservation_id=eq.${encode(reservation.id)}&limit=1`,
        ),
      ]);

      return {
        reservation,
        payments: toPaymentRows(payments),
        eventName: events[0] ? str(events[0].name) : 'Evento removido',
        eventSlug: events[0] ? str(events[0].slug) : '',
        employeeName: employees[0] ? str(employees[0].name) : null,
        legacy: legacyRows[0] ? toLegacyFinancial(legacyRows[0]) : null,
      };
    });
  }

  async getEditionMetricsData(query: EditionMetricsQuery): Promise<EditionMetricsData | null> {
    return withMappedErrors(async () => {
      const eventRows = await this.rest.select<Row>(
        'events',
        `select=${EDITION_COLUMNS}&id=eq.${encode(query.eventId)}&limit=1`,
      );
      if (!eventRows[0]) return null;
      const event: EventRecord = toEvent(eventRows[0]);

      // Busca no máximo `max` linhas e usa a contagem exata do PostgREST para
      // detectar excesso mesmo quando `db-max-rows` limita a resposta. Nunca
      // calcula métricas sobre um conjunto truncado.
      const metricsQuery = `select=${METRICS_RESERVATION_COLUMNS}&event_id=eq.${encode(query.eventId)}&order=id.asc`;
      let reservationRows: Row[];
      let totalRows: number | null;
      if (this.rest.selectRange) {
        const result = await this.rest.selectRange<Row>('reservations', metricsQuery, {
          range: { from: 0, to: Math.max(0, query.maxReservations - 1) },
        });
        reservationRows = result.rows;
        totalRows = result.total;
      } else {
        reservationRows = await this.rest.select<Row>('reservations', metricsQuery, {
          range: { from: 0, to: query.maxReservations },
        });
        totalRows = null;
      }
      if (
        (totalRows !== null && totalRows > query.maxReservations) ||
        reservationRows.length > query.maxReservations
      ) {
        throw new EventReadError('RESULT_TOO_LARGE');
      }

      const reservationIds = reservationRows.map((row) => str(row.id)).filter(Boolean);
      const [paymentRows, legacyRows, snapshotRows] = await Promise.all([
        this.selectInChunks('payments', 'reservation_id,amount_cents,origin', 'reservation_id', reservationIds),
        this.selectInChunks(
          'reservation_legacy_financials',
          LEGACY_COLUMNS,
          'reservation_id',
          reservationIds,
          true,
        ),
        this.selectOptional(
          'event_metric_snapshots',
          `select=event_id&event_id=eq.${encode(query.eventId)}&limit=1`,
        ),
      ]);

      return {
        event,
        reservations: reservationRows.map((row) => ({
          id: str(row.id),
          eventId: str(row.event_id),
          adults: num(row.adults_count),
          children: num(row.children_count),
          courtesy: num(row.courtesy_count),
          totalCents: num(row.total_cents),
          legacyDueCents: nullableNum(row.legacy_due_cents),
          isHistorical: bool(row.is_historical),
          canceledAt: nullableStr(row.canceled_at),
          waitlist: bool(row.waitlist),
          dataQualityFlags: Array.isArray(row.data_quality_flags)
            ? (row.data_quality_flags as string[])
            : [],
        })),
        payments: paymentRows.map((row) => ({
          reservationId: str(row.reservation_id),
          amountCents: num(row.amount_cents),
          origin: (row.origin === 'imported' ? 'imported' : 'manual') as PaymentOrigin,
        })),
        legacyFinancials: legacyRows.map(toLegacyFinancial),
        snapshots: snapshotRows.map((row) => ({ eventId: str(row.event_id) })),
      };
    });
  }

  /** Consulta opcional: tabela ausente (404) vira lista vazia, sem esconder outros erros. */
  private async selectOptional(table: string, query: string): Promise<Row[]> {
    try {
      return await this.rest.select<Row>(table, query, { quiet: true });
    } catch (error) {
      if (error instanceof AppError && error.status === 404) return [];
      throw error;
    }
  }

  private async selectInChunks(
    table: string,
    columns: string,
    column: string,
    ids: string[],
    optional = false,
  ): Promise<Row[]> {
    if (ids.length === 0) return [];
    const rows: Row[] = [];
    for (let index = 0; index < ids.length; index += IN_CHUNK_SIZE) {
      const chunk = ids.slice(index, index + IN_CHUNK_SIZE);
      const query = `select=${columns}&${inFilter(column, chunk)}`;
      const batch = optional
        ? await this.selectOptional(table, query)
        : await this.rest.select<Row>(table, query);
      rows.push(...batch);
    }
    return rows;
  }
}

/**
 * Fábrica de produção. Exige token de usuário e chave publishable; nunca
 * consulta `SUPABASE_SERVICE_ROLE_KEY`.
 */
export function createSupabaseEventReadRepository(accessToken: string): SupabaseEventReadRepository {
  const token = accessToken.trim();
  if (!token) throw new EventReadError('AUTH_EXPIRED');
  const url = getSupabaseUrl();
  const apiKey = getSupabasePublishableKey();
  if (!url || !apiKey) {
    throw new EventReadError('AUTH_EXPIRED', 'Supabase Auth não configurado para leitura.');
  }
  return new SupabaseEventReadRepository(
    new SupabaseRest({ url, apiKey, accessToken: token }),
  );
}
