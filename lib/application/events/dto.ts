/**
 * DTOs explícitos da camada de aplicação.
 *
 * Todos os valores monetários são inteiros em centavos BRL. Campos que não
 * podem ser determinados com segurança permanecem `null`; nunca viram zero.
 */
import type {
  AdminStatus,
  EventStatus,
  ImportSourceRaw,
  LegacyFinancialQuality,
  ReservationStatus,
} from '../../domain/types.ts';
import type { FinancialQuality } from '../../domain/analytics.ts';

export type EventTypeSummary = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  active: boolean;
};

export type EventEditionSummary = {
  id: string;
  eventTypeId: string | null;
  name: string;
  slug: string;
  editionYear: number | null;
  eventDate: string;
  status: EventStatus;
  isCurrentPeriod: boolean;
  adultPriceCents: number;
  childPriceCents: number;
  description: string | null;
};

export type EventEditionDetail = EventEditionSummary & {
  createdAt: string;
};

export type LegacyFinancialSummary = {
  totalCents: number | null;
  paidCents: number | null;
  dueCents: number | null;
  quality: LegacyFinancialQuality;
};

export type ReservationSummary = {
  id: string;
  eventId: string;
  eventName: string;
  guestName: string;
  employeeName: string | null;
  bookingCode: string;
  stay: boolean;
  adults: number;
  children: number;
  courtesy: number;
  guestsTotal: number;
  totalCents: number;
  paidCents: number;
  balanceCents: number;
  creditCents: number;
  status: ReservationStatus;
  isHistorical: boolean;
  waitlist: boolean;
  canceledAt: string | null;
  createdAt: string;
  legacy: LegacyFinancialSummary | null;
};

/** Detalhe sem PII/provenance: liberado para operadores. */
export type ReservationDetailSafe = ReservationSummary;

/** Detalhe completo: liberado apenas para admin autenticado. */
export type ReservationDetailAuthorized = ReservationSummary & {
  phone: string;
  notes: string;
  source: 'manual' | 'import';
  sourceFile: string | null;
  sourceSheet: string | null;
  sourceRow: number | null;
  sourceRaw: ImportSourceRaw | null;
  statusOverride: AdminStatus | null;
  statusOverrideReason: string | null;
  canceledReason: string | null;
  dataQualityFlags: string[];
};

export type EditionFinancialMetrics = {
  eventId: string;
  eventName: string;
  eventTypeId: string | null;
  editionYear: number | null;
  eventDate: string;
  status: EventStatus;
  includeWaitlist: boolean;
  reservations: number;
  adults: number;
  children: number;
  courtesy: number;
  guests: number;
  soldCents: number;
  receivedCents: number | null;
  pendingCents: number | null;
  financialQuality: FinancialQuality;
  isHistorical: boolean;
  hasDailySnapshots: boolean;
};

export type EditionMetricDifference = {
  absolute: number;
  percentage: number | null;
  direction: 'up' | 'down' | 'flat';
};

export type EditionComparison = {
  eventTypeId: string | null;
  reference: EditionFinancialMetrics;
  comparison: EditionFinancialMetrics;
  differences: {
    reservations: EditionMetricDifference;
    adults: EditionMetricDifference;
    children: EditionMetricDifference;
    courtesy: EditionMetricDifference;
    guests: EditionMetricDifference;
    soldCents: EditionMetricDifference;
    /** null quando um dos lados não permite afirmar o valor recebido. */
    receivedCents: EditionMetricDifference | null;
    /** null quando um dos lados não permite afirmar o saldo. */
    pendingCents: EditionMetricDifference | null;
  };
};
