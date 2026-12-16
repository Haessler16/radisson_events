import {
  computeEditionMetrics,
  metricDifference,
  type EditionMetrics,
} from '../../domain/analytics.ts';
import { assertCanViewAnalytics, assertValidPrincipal, type Principal } from './authorization.ts';
import type { EditionComparison, EditionFinancialMetrics } from './dto.ts';
import { EventReadError } from './errors.ts';
import type { EditionMetricsData, EventReadRepository } from './ports.ts';
import {
  compareEditionsInputSchema,
  getEditionMetricsInputSchema,
  parseInput,
} from './schemas.ts';

/** Limite duro por edição; acima disso a resposta é RESULT_TOO_LARGE. */
export const MAX_EDITION_RESERVATIONS = 5_000;

function toMetricsDto(data: EditionMetricsData, includeWaitlist: boolean): EditionFinancialMetrics {
  const metrics: EditionMetrics = computeEditionMetrics({
    event: data.event,
    reservations: data.reservations,
    payments: data.payments,
    legacyFinancials: data.legacyFinancials,
    snapshots: data.snapshots,
    includeWaitlist,
  });
  return {
    eventId: data.event.id,
    eventName: data.event.name,
    eventTypeId: data.event.eventTypeId ?? null,
    editionYear:
      typeof data.event.editionYear === 'number' && Number.isFinite(data.event.editionYear)
        ? Math.trunc(data.event.editionYear)
        : null,
    eventDate: data.event.eventDate,
    status: data.event.status ?? 'open',
    includeWaitlist,
    ...metrics,
  };
}

function sameEventType(a: EditionMetricsData, b: EditionMetricsData): boolean {
  const typeA = a.event.eventTypeId ?? null;
  const typeB = b.event.eventTypeId ?? null;
  if (typeA && typeB) return typeA === typeB;
  return a.event.name.trim().toLocaleLowerCase('pt-BR') ===
    b.event.name.trim().toLocaleLowerCase('pt-BR');
}

export class MetricsService {
  private readonly repository: EventReadRepository;
  private readonly principal: Principal;

  constructor(repository: EventReadRepository, principal: Principal) {
    this.repository = repository;
    // A identidade é validada aqui; a permissão de Analytics é exigida em cada
    // operação para que os demais serviços sigam disponíveis a todos os papéis.
    this.principal = assertValidPrincipal(principal);
  }

  async getEditionMetrics(input: unknown): Promise<EditionFinancialMetrics> {
    assertCanViewAnalytics(this.principal);
    const parsed = parseInput(getEditionMetricsInputSchema, input);
    const includeWaitlist = parsed.includeWaitlist ?? false;
    const data = await this.repository.getEditionMetricsData({
      eventId: parsed.eventId,
      includeWaitlist,
      maxReservations: MAX_EDITION_RESERVATIONS,
    });
    if (!data) throw new EventReadError('NOT_FOUND');
    return toMetricsDto(data, includeWaitlist);
  }

  async compareEditions(input: unknown): Promise<EditionComparison> {
    assertCanViewAnalytics(this.principal);
    const parsed = parseInput(compareEditionsInputSchema, input);
    const includeWaitlist = parsed.includeWaitlist ?? false;

    const [referenceData, comparisonData] = await Promise.all([
      this.repository.getEditionMetricsData({
        eventId: parsed.referenceEventId,
        includeWaitlist,
        maxReservations: MAX_EDITION_RESERVATIONS,
      }),
      this.repository.getEditionMetricsData({
        eventId: parsed.comparisonEventId,
        includeWaitlist,
        maxReservations: MAX_EDITION_RESERVATIONS,
      }),
    ]);

    if (!referenceData || !comparisonData) throw new EventReadError('NOT_FOUND');
    if (!sameEventType(referenceData, comparisonData)) {
      throw new EventReadError(
        'INVALID_INPUT',
        'As edições devem ser do mesmo tipo de evento para comparação.',
      );
    }

    const reference = toMetricsDto(referenceData, includeWaitlist);
    const comparison = toMetricsDto(comparisonData, includeWaitlist);

    return {
      eventTypeId: reference.eventTypeId,
      reference,
      comparison,
      differences: {
        reservations: metricDifference(reference.reservations, comparison.reservations),
        adults: metricDifference(reference.adults, comparison.adults),
        children: metricDifference(reference.children, comparison.children),
        courtesy: metricDifference(reference.courtesy, comparison.courtesy),
        guests: metricDifference(reference.guests, comparison.guests),
        soldCents: metricDifference(reference.soldCents, comparison.soldCents),
        receivedCents:
          reference.receivedCents !== null && comparison.receivedCents !== null
            ? metricDifference(reference.receivedCents, comparison.receivedCents)
            : null,
        pendingCents:
          reference.pendingCents !== null && comparison.pendingCents !== null
            ? metricDifference(reference.pendingCents, comparison.pendingCents)
            : null,
      },
    };
  }
}
