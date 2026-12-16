/**
 * Redução explícita de dados para DTOs. A projeção é decidida antes da
 * consulta; estas funções são a segunda barreira contra vazamentos acidentais.
 */
import type { LegacyFinancialRecord } from '../../domain/types.ts';
import { deriveStatus, summarizePayments } from '../../domain/pricing.ts';
import type {
  AuthorizedReservationRow,
  EventEditionReadModel,
  EventTypeReadModel,
  ReservationDetailData,
  ReservationListItem,
  SafeReservationRow,
} from './ports.ts';
import type {
  EventEditionDetail,
  EventEditionSummary,
  EventTypeSummary,
  LegacyFinancialSummary,
  ReservationDetailAuthorized,
  ReservationDetailSafe,
  ReservationSummary,
} from './dto.ts';

/** Chaves que nunca podem aparecer em resumos/listas de reservas. */
export const FORBIDDEN_RESERVATION_LIST_KEYS = [
  'phone',
  'notes',
  'source',
  'sourceRaw',
  'sourceFile',
  'sourceSheet',
  'sourceRow',
  'statusOverride',
  'statusOverrideReason',
  'canceledReason',
  'dataQualityFlags',
] as const;

export function toEventTypeSummary(eventType: EventTypeReadModel): EventTypeSummary {
  return {
    id: eventType.id,
    slug: eventType.slug,
    name: eventType.name,
    description: eventType.description ?? null,
    active: eventType.active,
  };
}

export function toEventEditionSummary(event: EventEditionReadModel): EventEditionSummary {
  return {
    id: event.id,
    eventTypeId: event.eventTypeId ?? null,
    name: event.name,
    slug: event.slug,
    editionYear:
      typeof event.editionYear === 'number' && Number.isFinite(event.editionYear)
        ? Math.trunc(event.editionYear)
        : null,
    eventDate: event.eventDate,
    status: event.status ?? 'open',
    isCurrentPeriod: event.isCurrentPeriod ?? false,
    adultPriceCents: event.adultPriceCents,
    childPriceCents: event.childPriceCents,
    description: event.description ?? null,
  };
}

export function toEventEditionDetail(event: EventEditionReadModel): EventEditionDetail {
  return { ...toEventEditionSummary(event), createdAt: event.createdAt };
}

function toLegacySummary(legacy: LegacyFinancialRecord | null): LegacyFinancialSummary | null {
  if (!legacy) return null;
  return {
    totalCents: legacy.totalCents,
    paidCents: legacy.paidCents,
    dueCents: legacy.dueCents,
    quality: legacy.quality,
  };
}

function summaryFromRow(
  reservation: SafeReservationRow,
  item: Pick<ReservationListItem, 'eventName' | 'employeeName' | 'payments'>,
  legacy: LegacyFinancialRecord | null,
): ReservationSummary {
  const paymentSummary = summarizePayments(reservation.totalCents, item.payments);
  return {
    id: reservation.id,
    eventId: reservation.eventId,
    eventName: item.eventName,
    guestName: reservation.guestName,
    employeeName: item.employeeName,
    bookingCode: reservation.bookingCode,
    stay: reservation.stay,
    adults: reservation.adults,
    children: reservation.children,
    courtesy: reservation.courtesy,
    guestsTotal: reservation.adults + reservation.children + reservation.courtesy,
    totalCents: reservation.totalCents,
    paidCents: paymentSummary.paidCents,
    balanceCents: paymentSummary.balanceCents,
    creditCents: paymentSummary.creditCents,
    status: deriveStatus({
      totalCents: reservation.totalCents,
      paidCents: paymentSummary.paidCents,
      adults: reservation.adults,
      children: reservation.children,
      courtesy: reservation.courtesy,
      canceledAt: reservation.canceledAt,
      waitlist: reservation.waitlist,
      statusOverride: reservation.statusOverride,
    }),
    isHistorical: reservation.isHistorical,
    waitlist: reservation.waitlist,
    canceledAt: reservation.canceledAt,
    createdAt: reservation.createdAt,
    legacy: toLegacySummary(legacy),
  };
}

export function toReservationSummary(item: ReservationListItem): ReservationSummary {
  return summaryFromRow(item.reservation, item, null);
}

export function toReservationDetailSafe(detail: ReservationDetailData): ReservationDetailSafe {
  const reservation = detail.reservation as SafeReservationRow;
  return summaryFromRow(
    reservation,
    {
      eventName: detail.eventName,
      employeeName: detail.employeeName,
      payments: detail.payments,
    },
    detail.legacy,
  );
}

export function toReservationDetailAuthorized(
  detail: ReservationDetailData,
): ReservationDetailAuthorized {
  const reservation = detail.reservation as AuthorizedReservationRow;
  return {
    ...summaryFromRow(
      reservation,
      {
        eventName: detail.eventName,
        employeeName: detail.employeeName,
        payments: detail.payments,
      },
      detail.legacy,
    ),
    phone: reservation.phone ?? '',
    notes: reservation.notes ?? '',
    source: reservation.source,
    sourceFile: reservation.sourceFile ?? null,
    sourceSheet: reservation.sourceSheet ?? null,
    sourceRow: reservation.sourceRow ?? null,
    sourceRaw: reservation.sourceRaw ?? null,
    statusOverride: reservation.statusOverride,
    statusOverrideReason: reservation.statusOverrideReason ?? null,
    canceledReason: reservation.canceledReason ?? null,
    dataQualityFlags: reservation.dataQualityFlags ?? [],
  };
}

/** Guarda de programação usada pelos testes de segurança. */
export function assertNoForbiddenReservationListFields(record: Record<string, unknown>): void {
  const found = FORBIDDEN_RESERVATION_LIST_KEYS.filter((key) => key in record);
  if (found.length > 0) {
    throw new Error(`Campos proibidos no resumo de reserva: ${found.join(', ')}`);
  }
}
