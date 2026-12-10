import type {
  Actor,
  AdminStatus,
  DataSnapshot,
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
