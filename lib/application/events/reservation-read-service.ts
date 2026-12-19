import { assertCanRead, canViewSensitiveReservation, type Principal } from './authorization.ts';
import { normalizePageSize, type CursorPage } from './cursor.ts';
import type {
  ReservationDetailAuthorized,
  ReservationDetailSafe,
  ReservationSummary,
} from './dto.ts';
import { EventReadError } from './errors.ts';
import type { EventReadRepository } from './ports.ts';
import {
  toReservationDetailAuthorized,
  toReservationDetailSafe,
  toReservationSummary,
} from './redaction.ts';
import { getReservationInputSchema, listReservationsInputSchema, parseInput } from './schemas.ts';

export class ReservationReadService {
  private readonly repository: EventReadRepository;
  private readonly principal: Principal;

  constructor(repository: EventReadRepository, principal: Principal) {
    this.repository = repository;
    this.principal = assertCanRead(principal, 'reservations.view');
  }

  async listReservations(input: unknown = {}): Promise<CursorPage<ReservationSummary>> {
    assertCanRead(this.principal, 'reservations.view');
    const parsed = parseInput(listReservationsInputSchema, input);
    const page = await this.repository.listReservations({
      limit: normalizePageSize(parsed.limit),
      cursor: parsed.cursor ?? null,
      eventId: parsed.eventId,
      query: parsed.query,
      includeWaitlist: parsed.includeWaitlist ?? false,
      includeCanceled: parsed.includeCanceled ?? false,
    });
    return { items: page.items.map(toReservationSummary), nextCursor: page.nextCursor };
  }

  /**
   * A projeção é escolhida ANTES da consulta: operador faz o repository buscar
   * apenas colunas seguras; admin autoriza a consulta das colunas sensíveis.
   */
  async getReservation(input: unknown): Promise<ReservationDetailSafe | ReservationDetailAuthorized> {
    assertCanRead(this.principal, 'reservations.view');
    const parsed = parseInput(getReservationInputSchema, input);
    const sensitive = canViewSensitiveReservation(this.principal);
    const detail = await this.repository.getReservation({
      id: parsed.reservationId,
      sensitive,
    });
    if (!detail) throw new EventReadError('NOT_FOUND');
    return sensitive
      ? toReservationDetailAuthorized(detail)
      : toReservationDetailSafe(detail);
  }
}
