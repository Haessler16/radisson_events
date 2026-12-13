import type {
  Actor,
  AdminStatus,
  DataSnapshot,
  EventRecord,
  EventStatus,
  EventTypeRecord,
  ImportCommitInput,
  ImportCommitResult,
  InfoBlockRecord,
  PaymentMethod,
  PaymentRecord,
  ReservationRecord,
} from '../domain/types.ts';

export type CreateReservationInput = {
  eventId: string;
  employeeId: string;
  guestName: string;
  phone: string;
  bookingCode: string;
  stay: boolean;
  adults: number;
  children: number;
  courtesy: number;
  notes: string;
  initialPaymentCents: number;
  paymentMethod: PaymentMethod;
  paidAt: string;
  statusOverride: AdminStatus | null;
  statusOverrideReason: string | null;
};

export type UpdateReservationInput = {
  eventId: string;
  employeeId: string;
  guestName: string;
  phone: string;
  bookingCode: string;
  stay: boolean;
  adults: number;
  children: number;
  courtesy: number;
  notes: string;
  statusOverride: AdminStatus | null;
  statusOverrideReason: string | null;
  recalculateHistorical: boolean;
};

export type ReservationStateInput = {
  waitlist?: boolean;
  canceled?: boolean;
  canceledReason?: string | null;
  statusOverride?: AdminStatus | null;
  statusOverrideReason?: string | null;
  reason: string;
};

export type CreatePaymentInput = {
  amountCents: number;
  method: PaymentMethod;
  paidAt: string;
  note: string;
};

export type InfoBlockInput = {
  id?: string;
  title: string;
  subtitle: string;
  content: string;
  position: number;
};

export type CreateEventTypeInput = {
  name: string;
  description: string | null;
};

export type UpdateEventTypeInput = {
  name?: string;
  description?: string | null;
  active?: boolean;
};

export type CreateEventEditionInput = {
  eventTypeId: string;
  editionYear: number;
  name: string;
  eventDate: string | null;
  description: string | null;
  adultPriceCents: number;
  childPriceCents: number;
  courtesyFree: boolean;
  status: EventStatus;
  includeInCurrentPeriod: boolean;
};

export type UpdateEventEditionInput = {
  eventTypeId?: string;
  editionYear?: number;
  name?: string;
  eventDate?: string | null;
  description?: string | null;
  adultPriceCents?: number;
  childPriceCents?: number;
  courtesyFree?: boolean;
  status?: EventStatus;
};

export interface DataStore {
  readonly kind: 'json' | 'supabase';
  snapshot(): Promise<DataSnapshot>;
  createReservation(input: CreateReservationInput, actor: Actor): Promise<ReservationRecord>;
  updateReservation(
    id: string,
    input: UpdateReservationInput,
    actor: Actor,
  ): Promise<ReservationRecord>;
  setReservationState(
    id: string,
    input: ReservationStateInput,
    actor: Actor,
  ): Promise<ReservationRecord>;
  addPayment(
    reservationId: string,
    input: CreatePaymentInput,
    actor: Actor,
  ): Promise<PaymentRecord>;
  deletePayment(
    reservationId: string,
    paymentId: string,
    actor: Actor,
  ): Promise<void>;
  /**
   * Define explicitamente quais edições formam o período operacional atual.
   * A seleção substitui a anterior por completo e exige ao menos uma edição.
   */
  setCurrentPeriod(eventIds: string[], actor: Actor): Promise<{ eventIds: string[] }>;
  createEventType(input: CreateEventTypeInput, actor: Actor): Promise<EventTypeRecord>;
  updateEventType(
    id: string,
    input: UpdateEventTypeInput,
    actor: Actor,
  ): Promise<EventTypeRecord>;
  /** Exclui apenas tipos sem edições; o histórico nunca é apagado. */
  deleteEventType(id: string, actor: Actor): Promise<void>;
  createEventEdition(input: CreateEventEditionInput, actor: Actor): Promise<EventRecord>;
  updateEventEdition(
    id: string,
    input: UpdateEventEditionInput,
    actor: Actor,
  ): Promise<EventRecord>;
  createEmployee(name: string, actor: Actor): Promise<{ id: string; name: string }>;
  updateEmployee(
    id: string,
    input: { name?: string; active?: boolean },
    actor: Actor,
  ): Promise<void>;
  saveInfoBlocks(blocks: InfoBlockInput[], actor: Actor): Promise<InfoBlockRecord[]>;
  commitImport(input: ImportCommitInput, actor: Actor): Promise<ImportCommitResult>;
  /** Upsert idempotente dos indicadores do dia para as edições operacionais. */
  captureSnapshots(actor: Actor): Promise<{ captured: number; date: string }>;
}
