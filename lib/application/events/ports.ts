/**
 * Contrato independente de transporte/SDK.
 *
 * Os repositórios devolvem dados de leitura já limitados às colunas que o
 * serviço pediu. Em especial, a listagem de reservas nunca solicita telefone,
 * notas, provenance ou motivos internos: a projeção é decidida antes da
 * consulta, não depois.
 */
import type {
  AdminStatus,
  EventMetricSnapshotRecord,
  EventRecord,
  EventStatus,
  EventTypeRecord,
  ImportSourceRaw,
  LegacyFinancialRecord,
  PaymentOrigin,
  ReservationSource,
} from '../../domain/types.ts';
import type { MetricsPayment, MetricsReservation } from '../../domain/analytics.ts';
import type { CursorPage } from './cursor.ts';

export type EventTypeReadModel = EventTypeRecord;
export type EventEditionReadModel = EventRecord;

/** Campos operacionais seguros para lista e detalhe de operador. */
export type SafeReservationRow = {
  id: string;
  eventId: string;
  employeeId: string | null;
  guestName: string;
  bookingCode: string;
  stay: boolean;
  adults: number;
  children: number;
  courtesy: number;
  totalCents: number;
  legacyDueCents: number | null;
  isHistorical: boolean;
  source: ReservationSource;
  waitlist: boolean;
  canceledAt: string | null;
  statusOverride: AdminStatus | null;
  createdAt: string;
  updatedAt: string;
};

/** Campos sensíveis consultados apenas para admin, após autorização. */
export type SensitiveReservationFields = {
  phone: string;
  notes: string;
  sourceFile: string | null;
  sourceSheet: string | null;
  sourceRow: number | null;
  sourceRaw: ImportSourceRaw | null;
  statusOverrideReason: string | null;
  canceledReason: string | null;
  dataQualityFlags: string[];
};

export type AuthorizedReservationRow = SafeReservationRow & SensitiveReservationFields;

export type ReservationPaymentRow = {
  id: string;
  reservationId: string;
  amountCents: number;
  paidAt: string;
  origin: PaymentOrigin;
};

export type ReservationListItem = {
  reservation: SafeReservationRow;
  payments: ReservationPaymentRow[];
  eventName: string;
  eventSlug: string;
  employeeName: string | null;
};

export type ReservationDetailData = {
  reservation: SafeReservationRow & Partial<SensitiveReservationFields>;
  payments: ReservationPaymentRow[];
  eventName: string;
  eventSlug: string;
  employeeName: string | null;
  legacy: LegacyFinancialRecord | null;
};

export type EditionMetricsData = {
  event: EventRecord;
  reservations: MetricsReservation[];
  payments: MetricsPayment[];
  legacyFinancials: LegacyFinancialRecord[];
  snapshots: Pick<EventMetricSnapshotRecord, 'eventId'>[];
};

export type EventTypeListQuery = {
  limit: number;
  cursor: string | null;
};

export type EventEditionListQuery = {
  limit: number;
  cursor: string | null;
  eventTypeId?: string;
  status?: EventStatus;
  year?: number;
};

export type ReservationListQuery = {
  limit: number;
  cursor: string | null;
  eventId?: string;
  query?: string;
  includeWaitlist: boolean;
  includeCanceled: boolean;
};

export type GetReservationQuery = {
  id: string;
  /** true somente quando o Principal é admin. */
  sensitive: boolean;
};

export type EditionMetricsQuery = {
  eventId: string;
  includeWaitlist: boolean;
  maxReservations: number;
};

export type EventReadRepository = {
  listEventTypes(query: EventTypeListQuery): Promise<CursorPage<EventTypeReadModel>>;
  listEventEditions(query: EventEditionListQuery): Promise<CursorPage<EventEditionReadModel>>;
  getEventEdition(eventId: string): Promise<EventEditionReadModel | null>;
  listReservations(query: ReservationListQuery): Promise<CursorPage<ReservationListItem>>;
  getReservation(query: GetReservationQuery): Promise<ReservationDetailData | null>;
  getEditionMetricsData(query: EditionMetricsQuery): Promise<EditionMetricsData | null>;
};
