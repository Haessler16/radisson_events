import { randomUUID } from 'node:crypto';
import type {
  Actor,
  EmployeeRecord,
  EventMetricSnapshotRecord,
  EventRecord,
  EventStatus,
  EventTypeRecord,
  ImportCommitInput,
  ImportCommitResult,
  InfoBlockRecord,
  LegacyFinancialRecord,
  PaymentRecord,
  ReservationRecord,
} from '../domain/types.ts';
import {
  hasDuplicateEdition,
  normalizeEventName,
  slugifyEventName,
  uniqueEventSlug,
} from '../domain/event-management.ts';
import { computeEditionMetrics } from '../domain/analytics.ts';
import { buildSnapshot, type StoreData } from '../store/seed.ts';
import { AppError, makeAudit, requireReason, todayIsoDate } from '../store/audit.ts';
import { totalForCounts } from '../domain/pricing.ts';
import {
  LAST_CURRENT_EDITION_MESSAGE,
  hasAnotherCurrentEdition,
  importBlockedReason,
  isPeriodEligible,
  newReservationBlockedReason,
} from '../domain/event-status.ts';
import { normalizeEmployeeKey } from '../domain/employees.ts';
import type {
  CreateEventEditionInput,
  CreateEventTypeInput,
  CreatePaymentInput,
  CreateReservationInput,
  DataStore,
  InfoBlockInput,
  ReservationStateInput,
  UpdateEventEditionInput,
  UpdateEventTypeInput,
  UpdateReservationInput,
} from '../store/types.ts';
import { SupabaseRest, eq, type SupabaseConfig } from './rest.ts';
import type { Permission } from '../security/permissions.ts';
import {
  auditToRow,
  employeeToRow,
  infoBlockToRow,
  paymentToRow,
  reservationToRow,
  toAuditLog,
  toEmployee,
  toEvent,
  toEventType,
  toImportBatch,
  toInfoBlock,
  toLegacyFinancial,
  toMetricSnapshot,
  metricSnapshotToRow,
  toPayment,
  toReservation,
} from './mappers.ts';

function normalizeName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Tabelas opcionais ausentes já foram avisadas nesta instância do servidor.
 * Evita repetir o mesmo aviso a cada requisição enquanto a migration não é
 * aplicada.
 */
const warnedMissingOptionalTables = new Set<string>();

/**
 * Ambientes sem a migration 0008 ainda não têm `is_current_period`. Nesse caso
 * usamos exatamente a regra do backfill (somente `open` é atual) e avisamos no
 * log. Depois da migration, a flag persistida é a única fonte de verdade.
 */
let warnedMissingCurrentPeriod = false;

function validateCounts(adults: number, children: number, courtesy: number): void {
  for (const value of [adults, children, courtesy]) {
    if (!Number.isInteger(value) || value < 0) {
      throw new AppError('As quantidades de convidados devem ser números inteiros não negativos.', 422);
    }
  }
}

function validateOverride(status: string | null, reason: string | null): void {
  if (status && (!reason || reason.trim().length < 5)) {
    throw new AppError('Ajuste manual de status exige um motivo auditável.', 422);
  }
}

function validateEventPrices(adultPriceCents: number, childPriceCents: number): void {
  for (const value of [adultPriceCents, childPriceCents]) {
    if (!Number.isInteger(value) || value < 0) {
      throw new AppError('Os preços devem ser inteiros em centavos e não negativos.', 422);
    }
  }
}

function validateEditionYear(year: number): void {
  if (!Number.isInteger(year) || year < 1900 || year > 2200) {
    throw new AppError('O ano da edição deve estar entre 1900 e 2200.', 422);
  }
}

function validateEventStatus(status: EventStatus): void {
  if (!['planning', 'open', 'closed', 'archived'].includes(status)) {
    throw new AppError('Estado de edição inválido.', 422);
  }
}

function assertEventAcceptsNewReservation(event: { status?: EventRecord['status'] }): void {
  const reason = newReservationBlockedReason(event);
  if (reason) throw new AppError(reason, 422);
}

/**
 * Registros históricos são somente leitura no fluxo operacional.
 *
 * A regra roda no servidor, então uma chamada HTTP direta não consegue alterar
 * uma reserva histórica. Correções legítimas exigem um fluxo administrativo
 * separado, explícito e auditado.
 */
function assertReservationOperational(
  reservation: { isHistorical: boolean },
  event: { status?: string } | null,
  action: string,
): void {
  const status = event?.status ?? 'open';
  if (reservation.isHistorical || status === 'archived' || status === 'closed') {
    throw new AppError(
      `Registros históricos são somente leitura: não é possível ${action}. Use um fluxo administrativo autorizado para correções.`,
      422,
    );
  }
}

function assertEventAcceptsImport(event: { status?: EventRecord['status'] }, historical: boolean): void {
  const reason = importBlockedReason(event, historical);
  if (reason) throw new AppError(reason, 422);
}

/**
 * Traduz erros do gatilho PostgreSQL que protege a capacidade de mesas ao
 * alterar uma reserva já atribuída. O cliente recebe um erro de domínio claro,
 * sem mensagens internas do banco.
 */
function mapReservationTableCapacityError(error: unknown): never {
  if (error instanceof AppError) {
    const details = error.details as
      | { postgresCode?: string | null; postgresMessage?: string | null }
      | undefined;
    const message = details?.postgresMessage;
    if (message === 'TABLE_CAPACITY_EXCEEDED') {
      throw new AppError('A capacidade da mesa foi excedida.', 409);
    }
    if (message === 'TABLE_ASSIGNMENT_EVENT_MISMATCH') {
      throw new AppError(
        'Não é possível alterar a edição de uma reserva com mesa atribuída.',
        409,
      );
    }
    if (message === 'EVENT_MISMATCH') {
      throw new AppError('A reserva e a mesa pertencem a edições diferentes.', 409);
    }
  }
  throw error;
}

export class SupabaseStore implements DataStore {
  readonly kind = 'supabase' as const;
  private readonly rest: SupabaseRest;
  /**
   * Permissões efetivas do usuário. `null` = contexto de sistema
   * (service_role), que pode carregar todas as seções. Com permissões, apenas
   * as tabelas autorizadas são consultadas (evita 403/RLS e não desperdiça
   * chamadas); o filtro final ainda é aplicado em `/api/state`.
   */
  private readonly permissions: readonly Permission[] | null;

  constructor(
    config: SupabaseConfig,
    options: { permissions?: readonly Permission[] } = {},
  ) {
    this.rest = new SupabaseRest(config);
    this.permissions = options.permissions ? [...options.permissions] : null;
  }

  private can(permission: Permission): boolean {
    return this.permissions === null || this.permissions.includes(permission);
  }

  private async loadData(): Promise<StoreData> {
    const canEvents = this.can('events.view');
    const canEmployees = this.can('employees.view');
    const canReservations = this.can('reservations.view');
    const canInfo = this.can('information.view');
    const canAudit = this.can('audit.view');
    const canImport = this.can('import.use');

    const [events, employees, reservations, payments, infoBlocks, auditLogs, importBatches] =
      await Promise.all([
        canEvents
          ? this.rest.select<Record<string, unknown>>('events', 'select=*&order=created_at.asc')
          : Promise.resolve([] as Record<string, unknown>[]),
        canEmployees
          ? this.rest.select<Record<string, unknown>>('employees', 'select=*&order=name.asc')
          : Promise.resolve([] as Record<string, unknown>[]),
        canReservations
          ? this.rest.select<Record<string, unknown>>(
              'reservations',
              'select=*&order=created_at.desc',
            )
          : Promise.resolve([] as Record<string, unknown>[]),
        canReservations
          ? this.rest.select<Record<string, unknown>>('payments', 'select=*&order=created_at.asc')
          : Promise.resolve([] as Record<string, unknown>[]),
        canInfo
          ? this.rest.select<Record<string, unknown>>('info_blocks', 'select=*&order=position.asc')
          : Promise.resolve([] as Record<string, unknown>[]),
        canAudit
          ? this.rest.select<Record<string, unknown>>(
              'audit_logs',
              'select=*&order=created_at.desc&limit=200',
            )
          : Promise.resolve([] as Record<string, unknown>[]),
        canImport
          ? this.rest.select<Record<string, unknown>>(
              'import_batches',
              'select=*&order=created_at.desc&limit=100',
            )
          : Promise.resolve([] as Record<string, unknown>[]),
      ]);
    const hasCurrentPeriodColumn = events.some((row) => 'is_current_period' in row);
    if (!hasCurrentPeriodColumn && events.length > 0 && !warnedMissingCurrentPeriod) {
      warnedMissingCurrentPeriod = true;
      console.warn(
        '[supabase] coluna events.is_current_period ausente. Aplique a migration 0008; até lá, só edições "open" contam como período atual.',
      );
    }
    const canLegacy = canReservations || this.can('analytics.view');
    const canAnalytics = this.can('analytics.view');
    return {
      version: 2,
      events: events.map((row) => {
        const event = toEvent(row);
        return hasCurrentPeriodColumn
          ? event
          : { ...event, isCurrentPeriod: (event.status ?? 'open') === 'open' };
      }),
      eventTypes: canEvents
        ? await this.selectOptional('event_types', 'select=*&order=name.asc', toEventType)
        : [],
      legacyFinancials: canLegacy
        ? await this.selectOptional(
            'reservation_legacy_financials',
            'select=*',
            toLegacyFinancial,
          )
        : [],
      metricSnapshots: canAnalytics
        ? await this.selectOptional(
            'event_metric_snapshots',
            'select=*&order=snapshot_date.asc',
            toMetricSnapshot,
          )
        : [],
      employees: employees.map(toEmployee),
      reservations: reservations.map(toReservation),
      payments: payments.map(toPayment),
      guests: [],
      infoBlocks: infoBlocks.map(toInfoBlock),
      auditLogs: auditLogs.map(toAuditLog),
      importBatches: importBatches.map(toImportBatch),
    };
  }

  async snapshot() {
    const data = await this.loadData();
    return buildSnapshot(data);
  }

  /**
   * Tabelas da migration 0005 podem ainda não estar aplicadas em um ambiente.
   * Nesse caso a aplicação continua funcionando com listas vazias, sem esconder
   * o problema: a ausência só afeta análise histórica e snapshots.
   *
   * Apenas 404 (tabela ausente) é degradado para lista vazia e avisado uma vez.
   * Falhas de conexão ou de permissão sobem como erro controlado: devolver []
   * esconderia um banco inacessível e misturaria "sem dados" com "sem conexão".
   */
  private async selectOptional<T>(
    table: string,
    query: string,
    mapper: (row: Record<string, unknown>) => T,
  ): Promise<T[]> {
    try {
      const rows = await this.rest.select<Record<string, unknown>>(table, query, {
        quiet: true,
      });
      return rows.map(mapper);
    } catch (error) {
      if (error instanceof AppError && error.status === 404) {
        if (!warnedMissingOptionalTables.has(table)) {
          warnedMissingOptionalTables.add(table);
          console.warn(
            `[supabase] tabela opcional ausente: ${table}. Aplique as migrations 0005–0007 para habilitar análise histórica e snapshots.`,
          );
        }
        return [];
      }
      throw error;
    }
  }

  private async event(eventId: string) {
    const rows = await this.rest.select<Record<string, unknown>>(
      'events',
      `select=*&id=${eq(eventId)}`,
    );
    if (!rows[0]) throw new AppError('Evento não encontrado.', 404);
    return toEvent(rows[0]);
  }

  private async employee(employeeId: string) {
    const rows = await this.rest.select<Record<string, unknown>>(
      'employees',
      `select=*&id=${eq(employeeId)}`,
    );
    if (!rows[0]) throw new AppError('Funcionário responsável não encontrado.', 404);
    return toEmployee(rows[0]);
  }

  private async eventType(eventTypeId: string) {
    const rows = await this.rest.select<Record<string, unknown>>(
      'event_types',
      `select=*&id=${eq(eventTypeId)}`,
    );
    if (!rows[0]) throw new AppError('Tipo de evento não encontrado.', 404);
    return toEventType(rows[0]);
  }

  private async reservation(id: string) {
    const rows = await this.rest.select<Record<string, unknown>>(
      'reservations',
      `select=*&id=${eq(id)}`,
    );
    if (!rows[0]) throw new AppError('Reserva não encontrada.', 404);
    return toReservation(rows[0]);
  }

  private async audit(log: ReturnType<typeof makeAudit>) {
    await this.rest.insert('audit_logs', auditToRow(log));
  }

  /**
   * Resolve a atribuição operacional no servidor: o funcionário precisa existir
   * e estar ativo. O label vem do banco, nunca do header enviado pelo cliente.
   */
  private async actorContext(actor: Actor): Promise<Actor> {
    if (!actor.employeeId) {
      return { ...actor, employeeId: null, label: 'Operação compartilhada' };
    }
    const rows = await this.rest.select<Record<string, unknown>>(
      'employees',
      `select=*&id=${eq(actor.employeeId)}`,
    );
    const employee = rows[0] ? toEmployee(rows[0]) : null;
    if (!employee) {
      throw new AppError('Funcionário responsável não encontrado.', 422);
    }
    if (!employee.active) {
      throw new AppError(
        'O funcionário selecionado está inativo. Selecione um funcionário ativo.',
        422,
      );
    }
    return { ...actor, employeeId: employee.id, label: employee.name };
  }

  async createReservation(input: CreateReservationInput, actor: Actor): Promise<ReservationRecord> {
    validateCounts(input.adults, input.children, input.courtesy);
    validateOverride(input.statusOverride, input.statusOverrideReason);
    const event = await this.event(input.eventId);
    assertEventAcceptsNewReservation(event);
    const owner = await this.employee(input.employeeId);
    if (!owner.active) {
      throw new AppError(
        'O funcionário responsável está inativo. Selecione um funcionário ativo.',
        422,
      );
    }
    const actorContext = await this.actorContext(actor);
    const now = new Date().toISOString();
    const totalCents = totalForCounts(
      input.adults,
      input.children,
      event.adultPriceCents,
      event.childPriceCents,
    );
    const reservation: ReservationRecord = {
      id: randomUUID(),
      eventId: event.id,
      employeeId: input.employeeId,
      guestName: input.guestName.trim(),
      phone: input.phone.trim(),
      bookingCode: input.bookingCode.trim(),
      stay: input.stay,
      adults: input.adults,
      children: input.children,
      courtesy: input.courtesy,
      notes: input.notes.trim(),
      totalCents,
      legacyDueCents: null,
      isHistorical: false,
      source: 'manual',
      sourceFile: null,
      sourceSheet: null,
      sourceRow: null,
      statusOverride: input.statusOverride,
      statusOverrideReason: input.statusOverrideReason?.trim() || null,
      waitlist: false,
      canceledAt: null,
      canceledReason: null,
      dataQualityFlags: [],
      createdByEmployeeId: actorContext.employeeId,
      createdAt: now,
      updatedAt: now,
    };
    await this.rest.insert('reservations', reservationToRow(reservation));
    try {
      if (input.initialPaymentCents > 0) {
        await this.rest.insert('payments', {
          id: randomUUID(),
          reservation_id: reservation.id,
          amount_cents: input.initialPaymentCents,
          method: input.paymentMethod,
          paid_at: input.paidAt,
          note: 'Pagamento inicial no cadastro.',
          origin: 'manual',
          created_by_employee_id: actorContext.employeeId,
          created_at: now,
        });
      }
      await this.audit(
        makeAudit({
          entityType: 'reservation',
          entityId: reservation.id,
          action: 'reserva_criada',
          actor: actorContext,
          beforeState: null,
          afterState: reservation,
          metadata: { valorTotalCentavos: totalCents },
        }),
      );
    } catch (error) {
      await this.rest.delete('reservations', `id=${eq(reservation.id)}`).catch(() => undefined);
      await this.rest
        .delete('payments', `reservation_id=${eq(reservation.id)}`)
        .catch(() => undefined);
      throw error;
    }
    return reservation;
  }

  async updateReservation(
    id: string,
    input: UpdateReservationInput,
    actor: Actor,
  ): Promise<ReservationRecord> {
    validateCounts(input.adults, input.children, input.courtesy);
    validateOverride(input.statusOverride, input.statusOverrideReason);
    const before = await this.reservation(id);
    const beforeEvent = await this.event(before.eventId);
    assertReservationOperational(before, beforeEvent, 'alterar a reserva');
    const event = await this.event(input.eventId);
    if (event.id !== before.eventId) {
      assertEventAcceptsNewReservation(event);
    }
    const owner = await this.employee(input.employeeId);
    if (!owner.active) {
      throw new AppError(
        'O funcionário responsável está inativo. Selecione um funcionário ativo.',
        422,
      );
    }
    const actorContext = await this.actorContext(actor);

    let totalCents = before.totalCents;
    if (!before.isHistorical || input.recalculateHistorical) {
      totalCents = totalForCounts(
        input.adults,
        input.children,
        event.adultPriceCents,
        event.childPriceCents,
      );
    } else if (input.eventId !== before.eventId) {
      throw new AppError(
        'Reserva histórica não pode mudar de evento sem recálculo explícito do valor original.',
        422,
      );
    }

    const updated: ReservationRecord = {
      ...before,
      eventId: input.eventId,
      employeeId: input.employeeId,
      guestName: input.guestName.trim(),
      phone: input.phone.trim(),
      bookingCode: input.bookingCode.trim(),
      stay: input.stay,
      adults: input.adults,
      children: input.children,
      courtesy: input.courtesy,
      notes: input.notes.trim(),
      totalCents,
      statusOverride: input.statusOverride,
      statusOverrideReason: input.statusOverrideReason?.trim() || null,
      updatedAt: new Date().toISOString(),
    };
    try {
      await this.rest.update('reservations', `id=${eq(id)}`, reservationToRow(updated));
    } catch (error) {
      mapReservationTableCapacityError(error);
    }
    await this.audit(
      makeAudit({
        entityType: 'reservation',
        entityId: id,
        action: 'reserva_atualizada',
        actor: actorContext,
        beforeState: before,
        afterState: updated,
        metadata: {
          valorAnteriorCentavos: before.totalCents,
          valorNovoCentavos: totalCents,
          recalculoHistorico: Boolean(input.recalculateHistorical),
        },
      }),
    );
    return updated;
  }

  async setReservationState(
    id: string,
    input: ReservationStateInput,
    actor: Actor,
  ): Promise<ReservationRecord> {
    const before = await this.reservation(id);
    const beforeEvent = await this.event(before.eventId);
    assertReservationOperational(before, beforeEvent, 'alterar o estado da reserva');
    const actorContext = await this.actorContext(actor);
    const reason = requireReason(input.reason, 'alterar o estado da reserva');
    const updated: ReservationRecord = {
      ...before,
      waitlist: typeof input.waitlist === 'boolean' ? input.waitlist : before.waitlist,
      canceledAt:
        typeof input.canceled === 'boolean'
          ? input.canceled
            ? new Date().toISOString()
            : null
          : before.canceledAt,
      canceledReason:
        typeof input.canceled === 'boolean'
          ? input.canceled
            ? reason
            : null
          : before.canceledReason,
      statusOverride:
        input.statusOverride === undefined ? before.statusOverride : input.statusOverride,
      statusOverrideReason:
        input.statusOverride === undefined
          ? before.statusOverrideReason
          : input.statusOverride
            ? requireReason(input.statusOverrideReason ?? reason, 'ajustar o status')
            : null,
      updatedAt: new Date().toISOString(),
    };
    try {
      await this.rest.update('reservations', `id=${eq(id)}`, reservationToRow(updated));
    } catch (error) {
      mapReservationTableCapacityError(error);
    }
    await this.audit(
      makeAudit({
        entityType: 'reservation',
        entityId: id,
        action: input.canceled
          ? 'reserva_cancelada'
          : input.waitlist === false
            ? 'reserva_reativada'
            : 'estado_alterado',
        actor: actorContext,
        beforeState: before,
        afterState: updated,
        metadata: { motivo: reason },
      }),
    );
    return updated;
  }

  async addPayment(
    reservationId: string,
    input: CreatePaymentInput,
    actor: Actor,
  ): Promise<PaymentRecord> {
    const reservation = await this.reservation(reservationId);
    const reservationEvent = await this.event(reservation.eventId);
    assertReservationOperational(reservation, reservationEvent, 'lançar pagamento');
    const actorContext = await this.actorContext(actor);
    if (reservation.canceledAt) {
      throw new AppError('Não é possível lançar pagamento em reserva cancelada.', 422);
    }
    if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
      throw new AppError('O valor do pagamento deve ser maior que zero.', 422);
    }
    const now = new Date().toISOString();
    const payment: PaymentRecord = {
      id: randomUUID(),
      reservationId,
      amountCents: input.amountCents,
      method: input.method,
      paidAt: input.paidAt || todayIsoDate(),
      note: input.note.trim(),
      origin: 'manual',
      createdByEmployeeId: actorContext.employeeId,
      createdAt: now,
    };
    await this.rest.insert('payments', paymentToRow(payment));
    await this.rest.update('reservations', `id=${eq(reservationId)}`, { updated_at: now });
    await this.audit(
      makeAudit({
        entityType: 'payment',
        entityId: payment.id,
        action: 'pagamento_lancado',
        actor: actorContext,
        beforeState: null,
        afterState: payment,
        metadata: { reservaId: reservationId, valorCentavos: payment.amountCents },
      }),
    );
    return payment;
  }

  async deletePayment(
    reservationId: string,
    paymentId: string,
    actor: Actor,
  ): Promise<void> {
    const rows = await this.rest.select<Record<string, unknown>>(
      'payments',
      `select=*&id=${eq(paymentId)}&reservation_id=${eq(reservationId)}`,
    );
    if (!rows[0]) throw new AppError('Pagamento não encontrado.', 404);
    const reservation = await this.reservation(reservationId);
    const reservationEvent = await this.event(reservation.eventId);
    assertReservationOperational(reservation, reservationEvent, 'excluir pagamento');
    const actorContext = await this.actorContext(actor);
    const before = toPayment(rows[0]);
    await this.rest.delete(
      'payments',
      `id=${eq(paymentId)}&reservation_id=${eq(reservationId)}`,
    );
    await this.audit(
      makeAudit({
        entityType: 'payment',
        entityId: paymentId,
        action: 'pagamento_excluido',
        actor: actorContext,
        beforeState: before,
        afterState: null,
        metadata: { reservaId: reservationId },
      }),
    );
  }

  async setCurrentPeriod(eventIds: string[], actor: Actor): Promise<{ eventIds: string[] }> {
    const unique = [...new Set(eventIds)];
    if (unique.length === 0) {
      throw new AppError('Selecione ao menos uma edição para o período atual.', 422);
    }
    if (unique.length > 50) {
      throw new AppError('Selecione no máximo 50 edições para o período atual.', 422);
    }

    // A troca de período é uma única transação SQL: valida, atualiza todas as
    // bandeiras, registra auditoria e faz rollback completo em qualquer falha.
    // Nenhuma chamada REST independente por edição é feita aqui.
    const actorContext = await this.actorContext(actor);
    try {
      await this.rest.rpc<{ eventIds?: string[]; changed?: number }>('set_current_period', {
        p_event_ids: unique,
        p_actor_employee_id: actorContext.employeeId,
        p_actor_user_id: actorContext.userId ?? null,
        p_request_id: actorContext.requestId ?? null,
      });
    } catch (error) {
      const missingFunction =
        error instanceof AppError &&
        (error.status === 404 ||
          /could not find the function|schema cache|function public\./i.test(error.message));
      if (missingFunction) {
        throw new AppError(
          'A alteração do período atual requer a migration 0010 aplicada no Supabase.',
          503,
        );
      }
      throw error;
    }

    return { eventIds: unique };
  }

  async createEventType(input: CreateEventTypeInput, actor: Actor): Promise<EventTypeRecord> {
    const actorContext = await this.actorContext(actor);
    const name = input.name.trim();
    if (name.length < 2) {
      throw new AppError('O nome do tipo de evento é obrigatório.', 422);
    }
    const rows = await this.rest.select<Record<string, unknown>>('event_types', 'select=*');
    const existing = rows.map(toEventType);
    if (existing.some((type) => normalizeEventName(type.name) === normalizeEventName(name))) {
      throw new AppError('Já existe um tipo de evento com esse nome.', 409);
    }
    const now = new Date().toISOString();
    const record: EventTypeRecord = {
      id: randomUUID(),
      slug: uniqueEventSlug(name, existing.map((type) => type.slug)),
      name,
      description: input.description?.trim() || null,
      active: true,
      createdAt: now,
    };
    await this.rest.insert('event_types', {
      id: record.id,
      slug: record.slug,
      name: record.name,
      description: record.description,
      active: true,
      created_at: now,
    });
    await this.audit(
      makeAudit({
        entityType: 'event_type',
        entityId: record.id,
        action: 'tipo_evento_criado',
        actor: actorContext,
        beforeState: null,
        afterState: record,
      }),
    );
    return record;
  }

  async updateEventType(
    id: string,
    input: UpdateEventTypeInput,
    actor: Actor,
  ): Promise<EventTypeRecord> {
    const actorContext = await this.actorContext(actor);
    const before = await this.eventType(id);
    const name = input.name?.trim() ?? before.name;
    if (name.length < 2) {
      throw new AppError('O nome do tipo de evento é obrigatório.', 422);
    }
    const rows = await this.rest.select<Record<string, unknown>>('event_types', 'select=*');
    const others = rows.map(toEventType).filter((type) => type.id !== id);
    if (others.some((type) => normalizeEventName(type.name) === normalizeEventName(name))) {
      throw new AppError('Já existe um tipo de evento com esse nome.', 409);
    }
    const nameChanged = normalizeEventName(name) !== normalizeEventName(before.name);
    const slug = nameChanged
      ? uniqueEventSlug(name, others.map((type) => type.slug))
      : before.slug;
    const updated: EventTypeRecord = {
      ...before,
      name,
      slug,
      description: input.description === undefined ? before.description : input.description?.trim() || null,
      active: typeof input.active === 'boolean' ? input.active : before.active,
    };
    await this.rest.update('event_types', `id=${eq(id)}`, {
      name: updated.name,
      slug: updated.slug,
      description: updated.description,
      active: updated.active,
    });
    await this.audit(
      makeAudit({
        entityType: 'event_type',
        entityId: id,
        action: input.active !== undefined && input.active !== before.active
          ? updated.active
            ? 'tipo_evento_ativado'
            : 'tipo_evento_desativado'
          : 'tipo_evento_atualizado',
        actor: actorContext,
        beforeState: before,
        afterState: updated,
      }),
    );
    return updated;
  }

  async deleteEventType(id: string, actor: Actor): Promise<void> {
    const actorContext = await this.actorContext(actor);
    const before = await this.eventType(id);
    const linked = await this.rest.select<Record<string, unknown>>(
      'events',
      `select=id&event_type_id=${eq(id)}&limit=1`,
    );
    if (linked.length > 0) {
      throw new AppError(
        'Este tipo possui edições associadas e não pode ser excluído. Desative-o para impedir novas edições.',
        409,
      );
    }
    await this.rest.delete('event_types', `id=${eq(id)}`);
    await this.audit(
      makeAudit({
        entityType: 'event_type',
        entityId: id,
        action: 'tipo_evento_excluido',
        actor: actorContext,
        beforeState: before,
        afterState: null,
      }),
    );
  }

  async createEventEdition(
    input: CreateEventEditionInput,
    actor: Actor,
  ): Promise<EventRecord> {
    validateEditionYear(input.editionYear);
    validateEventPrices(input.adultPriceCents, input.childPriceCents);
    validateEventStatus(input.status);
    if (input.includeInCurrentPeriod && !isPeriodEligible({ status: input.status })) {
      throw new AppError(
        'Uma edição encerrada ou arquivada não pode entrar no período operacional atual.',
        422,
      );
    }
    const actorContext = await this.actorContext(actor);
    const type = await this.eventType(input.eventTypeId);
    if (!type.active) {
      throw new AppError(
        'O tipo de evento está inativo. Reative-o antes de criar novas edições.',
        422,
      );
    }
    const rows = await this.rest.select<Record<string, unknown>>('events', 'select=*');
    const events = rows.map(toEvent);
    const name = input.name.trim();
    if (name.length < 2) {
      throw new AppError('O nome da edição é obrigatório.', 422);
    }
    if (
      hasDuplicateEdition(events, {
        eventTypeId: input.eventTypeId,
        editionYear: input.editionYear,
        name,
      })
    ) {
      throw new AppError(
        'Já existe uma edição deste tipo com o mesmo ano e nome. Diferencie o nome se forem edições distintas.',
        409,
      );
    }
    const now = new Date().toISOString();
    const record: EventRecord = {
      id: randomUUID(),
      slug: uniqueEventSlug(`${type.slug}-${input.editionYear}`, events.map((event) => event.slug)),
      name,
      eventDate: input.eventDate ?? '',
      adultPriceCents: input.adultPriceCents,
      childPriceCents: input.childPriceCents,
      createdAt: now,
      eventTypeId: type.id,
      editionYear: input.editionYear,
      status: input.status,
      description: input.description?.trim() || null,
      isCurrentPeriod: false,
    };
    await this.rest.insert('events', {
      id: record.id,
      slug: record.slug,
      name: record.name,
      event_date: input.eventDate ?? null,
      adult_price_cents: record.adultPriceCents,
      child_price_cents: record.childPriceCents,
      created_at: now,
      event_type_id: type.id,
      edition_year: record.editionYear,
      status: record.status,
      description: record.description,
      is_current_period: false,
    });

    if (input.includeInCurrentPeriod) {
      try {
        const currentRows = await this.rest.select<Record<string, unknown>>(
          'events',
          'select=*&is_current_period=eq.true',
        );
        const currentIds = currentRows.map((row) => String(row.id));
        const result = await this.setCurrentPeriod([...new Set([...currentIds, record.id])], actor);
        record.isCurrentPeriod = result.eventIds.includes(record.id);
      } catch (error) {
        // A edição acabou de ser criada e ainda não tem reservas: desfaz para
        // que a operação não fique parcial.
        await this.rest.delete('events', `id=${eq(record.id)}`).catch(() => undefined);
        throw error;
      }
    }

    await this.audit(
      makeAudit({
        entityType: 'event',
        entityId: record.id,
        action: 'edicao_criada',
        actor: actorContext,
        beforeState: null,
        afterState: record,
        metadata: { tipo: type.name, ano: record.editionYear },
      }),
    );
    return record;
  }

  async updateEventEdition(
    id: string,
    input: UpdateEventEditionInput,
    actor: Actor,
  ): Promise<EventRecord> {
    const actorContext = await this.actorContext(actor);
    const before = await this.event(id);
    const rows = await this.rest.select<Record<string, unknown>>('events', 'select=*');
    const events = rows.map(toEvent);

    const nextTypeId = input.eventTypeId ?? before.eventTypeId ?? null;
    if (!nextTypeId) {
      throw new AppError('Selecione um tipo de evento para a edição.', 422);
    }
    if (input.eventTypeId && input.eventTypeId !== before.eventTypeId) {
      const targetType = await this.eventType(input.eventTypeId);
      if (!targetType.active) {
        throw new AppError(
          'O tipo de evento selecionado está inativo e não pode receber edições.',
          422,
        );
      }
    }

    const editionYearValue = input.editionYear ?? before.editionYear;
    if (typeof editionYearValue !== 'number') {
      throw new AppError('O ano da edição é obrigatório.', 422);
    }
    validateEditionYear(editionYearValue);
    const name = (input.name ?? before.name).trim();
    if (name.length < 2) {
      throw new AppError('O nome da edição é obrigatório.', 422);
    }
    const adultPriceCents = input.adultPriceCents ?? before.adultPriceCents;
    const childPriceCents = input.childPriceCents ?? before.childPriceCents;
    validateEventPrices(adultPriceCents, childPriceCents);
    const status = input.status ?? before.status ?? 'open';
    validateEventStatus(status);
    const statusChanged = status !== (before.status ?? 'open');

    if (
      hasDuplicateEdition(events, {
        eventTypeId: nextTypeId,
        editionYear: editionYearValue,
        name,
        ignoreId: id,
      })
    ) {
      throw new AppError(
        'Já existe outra edição deste tipo com o mesmo ano e nome.',
        409,
      );
    }

    // Pré-checagem para devolver a mensagem exata no caso comum. A RPC abaixo
    // repete a validação sob lock, que é a garantia contra concorrência.
    if (
      statusChanged &&
      !isPeriodEligible({ status }) &&
      before.isCurrentPeriod === true &&
      !hasAnotherCurrentEdition(events, id)
    ) {
      throw new AppError(LAST_CURRENT_EDITION_MESSAGE, 422);
    }

    const updated: EventRecord = {
      ...before,
      name,
      eventDate: input.eventDate === undefined ? before.eventDate : input.eventDate ?? '',
      adultPriceCents,
      childPriceCents,
      eventTypeId: nextTypeId,
      editionYear: editionYearValue,
      status,
      description:
        input.description === undefined ? before.description : input.description?.trim() || null,
      // Encerrada/arquivada nunca continua no período atual.
      isCurrentPeriod: isPeriodEligible({ status })
        ? before.isCurrentPeriod === true
        : false,
    };

    // A transição de estado e a saída do período atual são uma única operação
    // transacional no PostgreSQL (migration 0012). O PATCH abaixo não mexe em
    // `status` nem em `is_current_period` quando a RPC já os atualizou.
    let statusHandledByRpc = false;
    if (statusChanged) {
      let result: { ok?: boolean; code?: string; isCurrentPeriod?: boolean } | undefined;
      try {
        result = await this.rest.rpc('change_event_edition_status', {
          p_event_id: id,
          p_status: status,
          p_actor_employee_id: actorContext.employeeId,
          p_actor_user_id: actorContext.userId ?? null,
          p_request_id: actorContext.requestId ?? null,
        });
      } catch (error) {
        const missingFunction =
          error instanceof AppError &&
          (error.status === 404 ||
            /could not find the function|schema cache|function public\./i.test(error.message));
        if (missingFunction) {
          throw new AppError(
            'A alteração de estado da edição requer a migration 0012 aplicada no Supabase.',
            503,
          );
        }
        throw error;
      }
      if (result?.ok === false && result.code === 'last_current_edition') {
        throw new AppError(LAST_CURRENT_EDITION_MESSAGE, 422);
      }
      if (result && typeof result.isCurrentPeriod === 'boolean') {
        updated.isCurrentPeriod = result.isCurrentPeriod;
      }
      statusHandledByRpc = true;
    }

    const patch: Record<string, unknown> = {
      name: updated.name,
      event_date: updated.eventDate || null,
      adult_price_cents: updated.adultPriceCents,
      child_price_cents: updated.childPriceCents,
      event_type_id: updated.eventTypeId,
      edition_year: updated.editionYear,
      description: updated.description,
      ...(statusHandledByRpc
        ? {}
        : { status: updated.status, is_current_period: updated.isCurrentPeriod }),
    };
    await this.rest.update('events', `id=${eq(id)}`, patch);

    // A RPC registra a transição de estado/periodo. Só emitimos um segundo log
    // quando a mesma requisição também alterou outros campos da edição.
    const otherFieldsChanged =
      before.name !== updated.name ||
      before.eventDate !== updated.eventDate ||
      before.adultPriceCents !== updated.adultPriceCents ||
      before.childPriceCents !== updated.childPriceCents ||
      before.eventTypeId !== updated.eventTypeId ||
      before.editionYear !== updated.editionYear ||
      before.description !== updated.description;
    if (!statusChanged || otherFieldsChanged) {
      await this.audit(
        makeAudit({
          entityType: 'event',
          entityId: id,
          action: 'edicao_atualizada',
          actor: actorContext,
          beforeState: before,
          afterState: updated,
          metadata: {
            precosAlterados:
              before.adultPriceCents !== updated.adultPriceCents ||
              before.childPriceCents !== updated.childPriceCents,
          },
        }),
      );
    }
    return updated;
  }

  async createEmployee(name: string, actor: Actor): Promise<{ id: string; name: string }> {
    const actorContext = await this.actorContext(actor);
    const trimmed = name.trim();
    const rows = await this.rest.select<Record<string, unknown>>('employees', 'select=*');
    if (rows.map(toEmployee).some((employee) => normalizeName(employee.name) === normalizeName(trimmed))) {
      throw new AppError('Já existe um funcionário com esse nome.', 409);
    }
    const employee: EmployeeRecord = {
      id: randomUUID(),
      name: trimmed,
      active: true,
      createdAt: new Date().toISOString(),
    };
    await this.rest.insert('employees', employeeToRow(employee));
    await this.audit(
      makeAudit({
        entityType: 'employee',
        entityId: employee.id,
        action: 'funcionario_criado',
        actor: actorContext,
        beforeState: null,
        afterState: employee,
      }),
    );
    return { id: employee.id, name: employee.name };
  }

  async updateEmployee(
    id: string,
    input: { name?: string; active?: boolean },
    actor: Actor,
  ): Promise<void> {
    const rows = await this.rest.select<Record<string, unknown>>(
      'employees',
      `select=*&id=${eq(id)}`,
    );
    if (!rows[0]) throw new AppError('Funcionário não encontrado.', 404);
    const actorContext = await this.actorContext(actor);
    const before = toEmployee(rows[0]);
    const updated: EmployeeRecord = {
      ...before,
      name: input.name?.trim() || before.name,
      active: typeof input.active === 'boolean' ? input.active : before.active,
    };
    if (input.name) {
      const all = await this.rest.select<Record<string, unknown>>('employees', 'select=*');
      if (
        all
          .map(toEmployee)
          .some(
            (employee) =>
              employee.id !== id &&
              normalizeName(employee.name) === normalizeName(updated.name),
          )
      ) {
        throw new AppError('Já existe um funcionário com esse nome.', 409);
      }
    }
    await this.rest.update('employees', `id=${eq(id)}`, {
      name: updated.name,
      active: updated.active,
    });
    await this.audit(
      makeAudit({
        entityType: 'employee',
        entityId: id,
        action: 'funcionario_atualizado',
        actor: actorContext,
        beforeState: before,
        afterState: updated,
      }),
    );
  }

  async saveInfoBlocks(blocks: InfoBlockInput[], actor: Actor): Promise<InfoBlockRecord[]> {
    const actorContext = await this.actorContext(actor);
    const existingRows = await this.rest.select<Record<string, unknown>>(
      'info_blocks',
      'select=*',
    );
    const before = existingRows.map(toInfoBlock);
    const now = new Date().toISOString();
    const updated: InfoBlockRecord[] = blocks.map((block, index) => ({
      id: block.id || randomUUID(),
      title: block.title.trim(),
      subtitle: block.subtitle.trim(),
      content: block.content,
      position: block.position || index + 1,
      updatedAt: now,
    }));
    await this.rest.upsert('info_blocks', updated.map(infoBlockToRow));
    const keep = new Set(updated.map((block) => block.id));
    for (const block of before) {
      if (!keep.has(block.id)) {
        await this.rest.delete('info_blocks', `id=${eq(block.id)}`);
      }
    }
    await this.audit(
      makeAudit({
        entityType: 'info_block',
        entityId: 'todos',
        action: 'informacoes_atualizadas',
        actor: actorContext,
        beforeState: before,
        afterState: updated,
      }),
    );
    return updated;
  }

  async captureSnapshots(actor: Actor): Promise<{ captured: number; date: string }> {
    const data = await this.loadData();
    const actorContext = await this.actorContext(actor);
    const date = todayIsoDate();
    const now = new Date().toISOString();
    const rows: EventMetricSnapshotRecord[] = [];

    for (const event of data.events) {
      // Edições arquivadas já têm resultado final: não fabricar "evolução".
      if (event.status === 'archived') continue;
      const metrics = computeEditionMetrics({
        event,
        reservations: data.reservations,
        payments: data.payments,
        legacyFinancials: data.legacyFinancials,
        snapshots: data.metricSnapshots,
      });
      rows.push({
        id: randomUUID(),
        eventId: event.id,
        snapshotDate: date,
        reservationsCount: metrics.reservations,
        adultsCount: metrics.adults,
        childrenCount: metrics.children,
        courtesyCount: metrics.courtesy,
        guestsCount: metrics.guests,
        soldCents: metrics.soldCents,
        receivedCents: metrics.receivedCents,
        pendingCents: metrics.pendingCents,
        financialQuality: metrics.financialQuality,
        createdAt: now,
      });
    }

    if (rows.length > 0) {
      try {
        // Escrita somente via RPC SECURITY DEFINER executável por service_role.
        // A tabela é somente-leitura para o cliente autenticado (migration 0007).
        const payload = rows.map((row) => {
          const mapped = metricSnapshotToRow(row);
          return {
            event_id: mapped.event_id,
            reservations_count: mapped.reservations_count,
            adults_count: mapped.adults_count,
            children_count: mapped.children_count,
            courtesy_count: mapped.courtesy_count,
            guests_count: mapped.guests_count,
            sold_cents: mapped.sold_cents,
            received_cents: mapped.received_cents,
            pending_cents: mapped.pending_cents,
            financial_quality: mapped.financial_quality,
          };
        });
        await this.rest.rpc<number>('capture_event_metric_snapshots', {
          p_date: date,
          p_rows: payload,
        });
      } catch (error) {
        if (error instanceof AppError && error.status === 404) {
          throw new AppError(
            'Os snapshots de métricas requerem a migration 0007 aplicada no Supabase.',
            503,
          );
        }
        throw error;
      }
    }

    await this.audit(
      makeAudit({
        entityType: 'event_metric_snapshot',
        entityId: date,
        action: 'snapshots_capturados',
        actor: actorContext,
        beforeState: null,
        afterState: { data: date, capturados: rows.length },
      }),
    );
    return { captured: rows.length, date };
  }

  async commitImport(input: ImportCommitInput, actor: Actor): Promise<ImportCommitResult> {
    const event = await this.event(input.eventId);
    assertEventAcceptsImport(event, input.isHistoricalImport === true);
    // A importação pode ser concedida sem `employees.view`; nesse caso não
    // consultamos funcionários (RLS devolveria vazio e perderíamos a
    // atribuição de forma confusa) e seguimos com atribuição compartilhada.
    const canReadEmployees = this.can('employees.view');
    const actorContext = canReadEmployees
      ? await this.actorContext(actor)
      : { ...actor, employeeId: null, label: 'Operação compartilhada' };
    const employeeRows = canReadEmployees
      ? await this.rest.select<Record<string, unknown>>('employees', 'select=*')
      : [];
    const employees = employeeRows.map(toEmployee);
    const rows = input.rows.map((row) => {
      const employee = row.employeeName
        ? employees.find(
            (item) => normalizeEmployeeKey(item.name) === normalizeEmployeeKey(row.employeeName),
          )
        : undefined;
      return {
        source_sheet: row.sheetName,
        source_row: row.rowNumber,
        guest_name: row.guestName.trim(),
        phone: row.phone.trim(),
        booking_code: row.bookingCode.trim(),
        employee_id: employee?.id ?? null,
        stay: row.stay,
        adults: row.adults,
        children: row.children,
        courtesy: row.courtesy,
        notes: row.notes.trim(),
        total_cents: row.totalCents,
        legacy_due_cents: row.legacyDueCents,
        paid_cents: row.paidCents,
        waitlist: row.waitlist,
        flags: row.flags,
        source_raw: row.sourceRaw ?? null,
      };
    });

    // Caminho atômico: reservas, valores legados, lote e auditoria na mesma
    // transação. Requer as migrations 0002–0007 aplicadas no projeto Supabase.
    try {
      const result = await this.rest.rpc<{
        batch_id: string;
        imported: number;
        updated?: number;
        unchanged?: number;
        skipped?: number;
        duplicates: { rowNumber: number; guestName: string; reason: string }[];
        conflicts?: { rowNumber: number; guestName: string; reason: string }[];
        replayed?: boolean;
      }>('import_reservations_batch_authorized', {
        p_event_id: input.eventId,
        p_file_name: input.fileName,
        p_rows: rows,
        p_skipped_rows: input.skippedRows,
        p_review_rows: input.reviewRows,
        p_errors: input.errors,
        p_actor_employee_id: actorContext.employeeId,
        p_actor_user_id: actorContext.userId ?? null,
        p_idempotency_key: input.idempotencyKey,
        p_request_id: actorContext.requestId ?? null,
        p_is_historical: input.isHistoricalImport === true,
      });

      // A sincronização registra o hash do arquivo em auditoria. O lote já foi
      // confirmado de forma atômica; uma falha neste registro complementar não
      // pode transformar uma importação concluída em erro para o cliente.
      if (input.sync) {
        try {
          await this.audit(
            makeAudit({
              entityType: 'import_batch',
              entityId: result.batch_id,
              action: 'importacao_sincronizada',
              actor: actorContext,
              beforeState: null,
              afterState: {
                fileName: input.fileName,
                imported: result.imported,
                preserved: input.skippedRows,
              },
              metadata: {
                origem: 'navegador',
                fileHash: input.sync.fileHash,
                sizeBytes: input.sync.sizeBytes,
              },
            }),
          );
        } catch (auditError) {
          console.error('[import] auditoria de sincronização não registrada', { auditError });
        }
      }
      return {
        batchId: result.batch_id,
        imported: result.imported ?? 0,
        updated: result.updated ?? 0,
        unchanged: result.unchanged ?? 0,
        skipped:
          result.skipped ??
          input.rows.length - (result.imported ?? 0) - (result.updated ?? 0) - (result.unchanged ?? 0),
        createdEmployees: [],
        duplicates: result.duplicates ?? [],
        conflicts: result.conflicts ?? [],
        replayed: result.replayed === true,
      };
    } catch (error) {
      const missingFunction =
        error instanceof AppError &&
        (error.status === 404 ||
          /could not find the function|schema cache|function public\./i.test(error.message));
      if (missingFunction) {
        throw new AppError(
          'A importação em lote requer as migrations 0002–0007 e 0018 aplicadas no Supabase (função import_reservations_batch_authorized).',
          503,
        );
      }
      throw error;
    }
  }
}
