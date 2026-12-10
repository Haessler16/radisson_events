import type {
  AdminStatus,
  LegacyFinancialRecord,
  PaymentRecord,
  ReservationRecord,
  ReservationStatus,
  ReservationView,
  EventRecord,
  EmployeeRecord,
} from './types.ts';

/**
 * Tabela comercial aprovada para novas reservas (1º lote / PDF).
 * Todos os valores são inteiros em centavos para evitar ponto flutuante.
 */
export const PRICE_TABLE = {
  Natal: { adultCents: 89650, childCents: 44825 },
  'Réveillon': { adultCents: 108900, childCents: 54450 },
} as const;

export type PriceEventName = keyof typeof PRICE_TABLE;

export function isEventName(value: string): value is PriceEventName {
  return value === 'Natal' || value === 'Réveillon';
}

export function totalForCounts(
  adults: number,
  children: number,
  adultPriceCents: number,
  childPriceCents: number,
): number {
  const safeAdults = Math.max(0, Math.trunc(adults || 0));
  const safeChildren = Math.max(0, Math.trunc(children || 0));
  return safeAdults * adultPriceCents + safeChildren * childPriceCents;
}

export function totalForEventName(
  eventName: PriceEventName,
  adults: number,
  children: number,
): number {
  const price = PRICE_TABLE[eventName];
  return totalForCounts(adults, children, price.adultCents, price.childCents);
}

export type PaymentSummary = {
  paidCents: number;
  balanceCents: number;
  creditCents: number;
  paymentCount: number;
  lastPaymentAt: string | null;
};

export function summarizePayments(
  totalCents: number,
  payments: Pick<PaymentRecord, 'amountCents' | 'paidAt'>[],
): PaymentSummary {
  const paidCents = payments.reduce((sum, payment) => sum + payment.amountCents, 0);
  const safeTotal = Math.max(0, totalCents);
  return {
    paidCents,
    balanceCents: Math.max(0, safeTotal - paidCents),
    creditCents: Math.max(0, paidCents - safeTotal),
    paymentCount: payments.length,
    lastPaymentAt:
      payments.length > 0
        ? payments
            .map((payment) => payment.paidAt)
            .sort((a, b) => (a < b ? 1 : -1))[0]
        : null,
  };
}

export type StatusInput = {
  totalCents: number;
  paidCents: number;
  adults: number;
  children: number;
  courtesy: number;
  canceledAt: string | null;
  waitlist: boolean;
  statusOverride: AdminStatus | null;
};

/**
 * O status é derivado do saldo e dos estados de cancelamento/lista de espera.
 * Ajustes administrativos são explícitos e auditados (statusOverride).
 * Reservas somente cortesia (total zero, com convidados) são consideradas pagas.
 * Reservas sem convidados não são tratadas como pagas — ficam pendentes de revisão.
 */
export function deriveStatus(input: StatusInput): ReservationStatus {
  if (input.canceledAt) return 'Cancelado';
  if (input.waitlist) return 'Lista de espera';
  if (input.statusOverride) return input.statusOverride;

  const guestsTotal = input.adults + input.children + input.courtesy;
  if (input.totalCents <= 0) {
    return guestsTotal > 0 ? 'Pago' : 'Aguardando pagamento';
  }
  if (input.paidCents <= 0) return 'Aguardando pagamento';
  if (input.paidCents >= input.totalCents) return 'Pago';
  return 'Pagamento parcial';
}

export function buildReservationView(
  reservation: ReservationRecord,
  payments: PaymentRecord[],
  event: EventRecord | undefined,
  employee: EmployeeRecord | undefined,
  legacy?: LegacyFinancialRecord | null,
): ReservationView {
  const ownPayments = payments.filter((payment) => payment.reservationId === reservation.id);
  const summary = summarizePayments(reservation.totalCents, ownPayments);
  return {
    ...reservation,
    eventName: event?.name ?? 'Evento removido',
    eventSlug: event?.slug ?? '',
    employeeName: employee?.name ?? 'Não informado',
    ...summary,
    legacyTotalCents: legacy?.totalCents ?? null,
    legacyPaidCents: legacy?.paidCents ?? null,
    legacyDueCents: legacy?.dueCents ?? null,
    legacyQuality: legacy?.quality ?? null,
    status: deriveStatus({
      totalCents: reservation.totalCents,
      paidCents: summary.paidCents,
      adults: reservation.adults,
      children: reservation.children,
      courtesy: reservation.courtesy,
      canceledAt: reservation.canceledAt,
      waitlist: reservation.waitlist,
      statusOverride: reservation.statusOverride,
    }),
    guestsTotal: reservation.adults + reservation.children + reservation.courtesy,
  };
}

export function sortReservationsNewestFirst(
  reservations: ReservationView[],
): ReservationView[] {
  return [...reservations].sort((a, b) => {
    if (a.createdAt === b.createdAt) return a.guestName.localeCompare(b.guestName, 'pt-BR');
    return a.createdAt < b.createdAt ? 1 : -1;
  });
}

/**
 * Desempenho por funcionário. A interface não exibe o ranking nesta fase,
 * mas o cálculo permanece no domínio para reutilização e conferência.
 * Exclui canceladas e, por padrão, lista de espera.
 */
export function rankEmployeesByReservations(
  reservations: Pick<ReservationView, 'employeeId' | 'totalCents' | 'canceledAt' | 'waitlist'>[],
  employees: EmployeeRecord[],
  options: { includeWaitlist?: boolean } = {},
) {
  return employees
    .filter((employee) => employee.active)
    .map((employee) => {
      const rows = reservations.filter(
        (reservation) =>
          reservation.employeeId === employee.id &&
          !reservation.canceledAt &&
          (options.includeWaitlist || !reservation.waitlist),
      );
      return {
        employee,
        count: rows.length,
        revenue: rows.reduce((sum, reservation) => sum + reservation.totalCents, 0),
      };
    })
    .sort((a, b) => b.count - a.count || b.revenue - a.revenue);
}

/** Formata centavos como moeda brasileira. */
export function formatMoney(cents: number): string {
  return (Math.round(cents) / 100).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

/** Converte reais digitados (string) para centavos inteiros. */
export function reaisToCents(value: string | number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round(value * 100);
  }
  const raw = String(value ?? '').trim();
  if (!raw) return 0;
  const normalized = raw
    .replace(/\s/g, '')
    .replace(/R\$/gi, '')
    .replace(/\./g, '')
    .replace(',', '.');
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0;
}

export function centsToInput(cents: number): string {
  return (Math.round(cents) / 100).toFixed(2).replace('.', ',');
}
