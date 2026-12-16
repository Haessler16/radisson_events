import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  Actor,
  EventMetricSnapshotRecord,
  EventRecord,
  EventStatus,
  EventTypeRecord,
  ImportCommitInput,
  ImportCommitResult,
  InfoBlockRecord,
  PaymentRecord,
  ReservationRecord,
} from '../domain/types.ts';
import {
  hasDuplicateEdition,
  normalizeEventName,
  uniqueEventSlug,
} from '../domain/event-management.ts';
import { computeEditionMetrics, legacyRowQuality } from '../domain/analytics.ts';
import { buildSnapshot, createSeedData, STORE_SCHEMA_VERSION, type StoreData } from './seed.ts';
import { AppError, makeAudit, requireReason, todayIsoDate } from './audit.ts';
import { totalForCounts } from '../domain/pricing.ts';
import {
  LAST_CURRENT_EDITION_MESSAGE,
  hasAnotherCurrentEdition,
  importBlockedReason,
  isPeriodEligible,
  newReservationBlockedReason,
} from '../domain/event-status.ts';
import { normalizeEmployeeKey } from '../domain/employees.ts';
import {
  extractBookingCodes,
  financialConflicts,
  normalizeName,
  operationalChanges,
  sourceBookingKey,
  sourcePositionKey,
  sourceRowKey,
  sourceSnapshotFromReservation,
  type ImportSourceSnapshot,
} from '../import/identity.ts';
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
} from './types.ts';

function dataFilePath(): string {
  return process.env.DATA_FILE
    ? path.resolve(process.env.DATA_FILE)
    : path.join(process.cwd(), '.data', 'radisson.json');
}

let writeQueue: Promise<unknown> = Promise.resolve();

export function withLock<T>(operation: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(operation, operation);
  writeQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export async function writeData(data: StoreData): Promise<void> {
  const file = dataFilePath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(temporary, file);
}

export async function readData(): Promise<StoreData> {
  const file = dataFilePath();
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as StoreData;
    if (!parsed.version || !Array.isArray(parsed.reservations)) {
      throw new Error('Formato de dados inválido.');
    }
    if (parsed.version !== STORE_SCHEMA_VERSION) {
      parsed.version = STORE_SCHEMA_VERSION;
    }
    // Compatibilidade com arquivos gerados por versões anteriores.
    // Sem `isCurrentPeriod`, só edições abertas entram no período atual — a
    // mesma regra do backfill da migration 0008.
    if (!Array.isArray(parsed.events)) parsed.events = [];
    parsed.events = parsed.events.map((event) => ({
      ...event,
      isCurrentPeriod:
        typeof event.isCurrentPeriod === 'boolean'
          ? event.isCurrentPeriod
          : event.status === 'open',
    }));
    if (!Array.isArray(parsed.eventTypes)) parsed.eventTypes = [];
    if (!Array.isArray(parsed.legacyFinancials)) parsed.legacyFinancials = [];
    if (!Array.isArray(parsed.metricSnapshots)) parsed.metricSnapshots = [];
    if (!Array.isArray(parsed.eventTables)) parsed.eventTables = [];
    if (!Array.isArray(parsed.tableAssignments)) parsed.tableAssignments = [];
    return parsed;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'EISDIR') {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('ENOENT')) {
        // Arquivo corrompido não deve ser sobrescrito silenciosamente.
        if (code !== 'ENOENT') throw error;
      }
    }
    const seeded = createSeedData();
    await writeData(seeded);
    return seeded;
  }
}

function findEvent(data: StoreData, eventId: string) {
  const event = data.events.find((item) => item.id === eventId);
  if (!event) throw new AppError('Evento não encontrado.', 404);
  return event;
}

function findEmployee(data: StoreData, employeeId: string) {
  const employee = data.employees.find((item) => item.id === employeeId);
  if (!employee) throw new AppError('Funcionário responsável não encontrado.', 404);
  return employee;
}

/**
 * Atribuição operacional resolvida no servidor: existência + estado ativo.
 * Um header forjado com id inexistente/inativo é recusado, e o label sempre
 * vem do cadastro (nunca do cliente).
 */
function resolveActor(data: StoreData, actor: Actor): Actor {
  if (!actor.employeeId) return { ...actor, employeeId: null, label: 'Operação compartilhada' };
  const employee = data.employees.find((item) => item.id === actor.employeeId);
  if (!employee) throw new AppError('Funcionário responsável não encontrado.', 422);
  if (!employee.active) {
    throw new AppError(
      'O funcionário selecionado está inativo. Selecione um funcionário ativo.',
      422,
    );
  }
  return { ...actor, employeeId: employee.id, label: employee.name };
}

function findReservation(data: StoreData, id: string) {
  const index = data.reservations.findIndex((item) => item.id === id);
  if (index < 0) throw new AppError('Reserva não encontrada.', 404);
  return { reservation: data.reservations[index], index };
}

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

function findEventType(data: StoreData, id: string): EventTypeRecord {
  const type = (data.eventTypes ?? []).find((item) => item.id === id);
  if (!type) throw new AppError('Tipo de evento não encontrado.', 404);
  return type;
}

/**
 * Regras de status aplicadas no servidor (nunca confiar no evento/flag do
 * navegador). Somente `open` aceita reservas novas. Importação segue a matriz
 * de `importBlockedReason` (planning/closed não importam; archived só histórico).
 */
function assertEventAcceptsNewReservation(event: { status?: EventRecord['status'] }): void {
  const reason = newReservationBlockedReason(event);
  if (reason) throw new AppError(reason, 422);
}

/**
 * Registros históricos são somente leitura no fluxo operacional. A validação
 * fica no store (servidor), não na interface, para que uma chamada direta à
 * API não consiga alterar dados históricos.
 */
function assertReservationOperational(
  data: StoreData,
  reservation: { isHistorical: boolean; eventId: string },
  action: string,
): void {
  const event = data.events.find((item) => item.id === reservation.eventId);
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

function applyNewTotal(
  reservation: ReservationRecord,
  input: UpdateReservationInput,
  adultPriceCents: number,
  childPriceCents: number,
): number {
  if (reservation.isHistorical && !input.recalculateHistorical) {
    if (input.eventId !== reservation.eventId) {
      throw new AppError(
        'Reserva histórica não pode mudar de evento sem recálculo explícito do valor original.',
        422,
      );
    }
    return reservation.totalCents;
  }
  return totalForCounts(input.adults, input.children, adultPriceCents, childPriceCents);
}

export class JsonStore implements DataStore {
  readonly kind = 'json' as const;

  async snapshot() {
    const data = await readData();
    return buildSnapshot(data);
  }

  async createReservation(input: CreateReservationInput, actor: Actor): Promise<ReservationRecord> {
    return withLock(async () => {
      const data = await readData();
      validateCounts(input.adults, input.children, input.courtesy);
      const event = findEvent(data, input.eventId);
      assertEventAcceptsNewReservation(event);
      const owner = findEmployee(data, input.employeeId);
      if (!owner.active) {
        throw new AppError(
          'O funcionário responsável está inativo. Selecione um funcionário ativo.',
          422,
        );
      }
      const actorContext = resolveActor(data, actor);
      validateOverride(input.statusOverride, input.statusOverrideReason);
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
      data.reservations.push(reservation);

      if (input.initialPaymentCents > 0) {
        data.payments.push({
          id: randomUUID(),
          reservationId: reservation.id,
          amountCents: input.initialPaymentCents,
          method: input.paymentMethod,
          paidAt: input.paidAt,
          note: 'Pagamento inicial no cadastro.',
          origin: 'manual',
          createdByEmployeeId: actorContext.employeeId,
          createdAt: now,
        });
      }

      data.auditLogs.push(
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
      await writeData(data);
      return reservation;
    });
  }

  async updateReservation(
    id: string,
    input: UpdateReservationInput,
    actor: Actor,
  ): Promise<ReservationRecord> {
    return withLock(async () => {
      const data = await readData();
      const { reservation, index } = findReservation(data, id);
      assertReservationOperational(data, reservation, 'alterar a reserva');
      validateCounts(input.adults, input.children, input.courtesy);
      const event = findEvent(data, input.eventId);
      // Mover uma reserva para outra edição é equivalente a criá-la naquela
      // edição: a edição de destino precisa aceitar novas reservas.
      if (event.id !== reservation.eventId) {
        assertEventAcceptsNewReservation(event);
      }
      const owner = findEmployee(data, input.employeeId);
      if (!owner.active) {
        throw new AppError(
          'O funcionário responsável está inativo. Selecione um funcionário ativo.',
          422,
        );
      }
      const actorContext = resolveActor(data, actor);
      validateOverride(input.statusOverride, input.statusOverrideReason);
      const before = { ...reservation };
      const totalCents = applyNewTotal(
        reservation,
        input,
        event.adultPriceCents,
        event.childPriceCents,
      );
      const updated: ReservationRecord = {
        ...reservation,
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
      data.reservations[index] = updated;
      data.auditLogs.push(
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
      await writeData(data);
      return updated;
    });
  }

  async setReservationState(
    id: string,
    input: ReservationStateInput,
    actor: Actor,
  ): Promise<ReservationRecord> {
    return withLock(async () => {
      const data = await readData();
      const { reservation, index } = findReservation(data, id);
      assertReservationOperational(data, reservation, 'alterar o estado da reserva');
      const actorContext = resolveActor(data, actor);
      const reason = requireReason(input.reason, 'alterar o estado da reserva');
      validateOverride(input.statusOverride ?? null, input.statusOverrideReason ?? reason);
      const before = { ...reservation };
      const updated: ReservationRecord = {
        ...reservation,
        waitlist:
          typeof input.waitlist === 'boolean' ? input.waitlist : reservation.waitlist,
        canceledAt:
          typeof input.canceled === 'boolean'
            ? input.canceled
              ? new Date().toISOString()
              : null
            : reservation.canceledAt,
        canceledReason:
          typeof input.canceled === 'boolean'
            ? input.canceled
              ? reason
              : null
            : reservation.canceledReason,
        statusOverride:
          input.statusOverride === undefined
            ? reservation.statusOverride
            : input.statusOverride,
        statusOverrideReason:
          input.statusOverride === undefined
            ? reservation.statusOverrideReason
            : input.statusOverride
              ? requireReason(input.statusOverrideReason ?? reason, 'ajustar o status')
              : null,
        updatedAt: new Date().toISOString(),
      };
      data.reservations[index] = updated;
      data.auditLogs.push(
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
      await writeData(data);
      return updated;
    });
  }

  async addPayment(
    reservationId: string,
    input: CreatePaymentInput,
    actor: Actor,
  ): Promise<PaymentRecord> {
    return withLock(async () => {
      const data = await readData();
      const { reservation, index } = findReservation(data, reservationId);
      assertReservationOperational(data, reservation, 'lançar pagamento');
      const actorContext = resolveActor(data, actor);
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
      data.payments.push(payment);
      data.reservations[index] = { ...reservation, updatedAt: now };
      data.auditLogs.push(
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
      await writeData(data);
      return payment;
    });
  }

  async deletePayment(
    reservationId: string,
    paymentId: string,
    actor: Actor,
  ): Promise<void> {
    return withLock(async () => {
      const data = await readData();
      const index = data.payments.findIndex(
        (payment) => payment.id === paymentId && payment.reservationId === reservationId,
      );
      if (index < 0) throw new AppError('Pagamento não encontrado.', 404);
      const reservation = data.reservations.find((item) => item.id === reservationId);
      if (!reservation) throw new AppError('Reserva não encontrada.', 404);
      assertReservationOperational(data, reservation, 'excluir pagamento');
      const actorContext = resolveActor(data, actor);
      const before = data.payments[index];
      data.payments.splice(index, 1);
      data.auditLogs.push(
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
      await writeData(data);
    });
  }

  async setCurrentPeriod(eventIds: string[], actor: Actor): Promise<{ eventIds: string[] }> {
    return withLock(async () => {
      const data = await readData();
      const actorContext = resolveActor(data, actor);
      const unique = [...new Set(eventIds)];
      if (unique.length === 0) {
        throw new AppError('Selecione ao menos uma edição para o período atual.', 422);
      }
      if (unique.length > 50) {
        throw new AppError('Selecione no máximo 50 edições para o período atual.', 422);
      }
      const selected = unique.map((id) => findEvent(data, id));
      for (const event of selected) {
        const status = event.status ?? 'open';
        if (status === 'archived' || status === 'closed') {
          throw new AppError(
            `A edição ${event.name} está ${status === 'archived' ? 'arquivada' : 'encerrada'} e não pode fazer parte do período atual.`,
            422,
          );
        }
      }
      const selectedIds = new Set(unique);
      const before = data.events.filter((event) => event.isCurrentPeriod).map((event) => event.id);
      const changed = data.events.filter(
        (event) => Boolean(event.isCurrentPeriod) !== selectedIds.has(event.id),
      );
      data.events = data.events.map((event) => ({
        ...event,
        isCurrentPeriod: selectedIds.has(event.id),
      }));
      if (changed.length > 0) {
        data.auditLogs.push(
          makeAudit({
            entityType: 'event_period',
            entityId: 'current',
            action: 'periodo_atual_alterado',
            actor: actorContext,
            beforeState: { eventIds: before },
            afterState: { eventIds: unique },
            metadata: { edicoes: selected.map((event) => event.name) },
          }),
        );
        await writeData(data);
      }
      return { eventIds: unique };
    });
  }

  async createEventType(input: CreateEventTypeInput, actor: Actor): Promise<EventTypeRecord> {
    return withLock(async () => {
      const data = await readData();
      const actorContext = resolveActor(data, actor);
      const name = input.name.trim();
      if (name.length < 2) {
        throw new AppError('O nome do tipo de evento é obrigatório.', 422);
      }
      if (
        data.eventTypes.some(
          (type) => normalizeEventName(type.name) === normalizeEventName(name),
        )
      ) {
        throw new AppError('Já existe um tipo de evento com esse nome.', 409);
      }
      const record: EventTypeRecord = {
        id: randomUUID(),
        slug: uniqueEventSlug(name, data.eventTypes.map((type) => type.slug)),
        name,
        description: input.description?.trim() || null,
        active: true,
        createdAt: new Date().toISOString(),
      };
      data.eventTypes.push(record);
      data.auditLogs.push(
        makeAudit({
          entityType: 'event_type',
          entityId: record.id,
          action: 'tipo_evento_criado',
          actor: actorContext,
          beforeState: null,
          afterState: record,
        }),
      );
      await writeData(data);
      return record;
    });
  }

  async updateEventType(
    id: string,
    input: UpdateEventTypeInput,
    actor: Actor,
  ): Promise<EventTypeRecord> {
    return withLock(async () => {
      const data = await readData();
      const actorContext = resolveActor(data, actor);
      const index = data.eventTypes.findIndex((type) => type.id === id);
      if (index < 0) throw new AppError('Tipo de evento não encontrado.', 404);
      const before = data.eventTypes[index];
      const name = input.name?.trim() ?? before.name;
      if (name.length < 2) {
        throw new AppError('O nome do tipo de evento é obrigatório.', 422);
      }
      const others = data.eventTypes.filter((type) => type.id !== id);
      if (others.some((type) => normalizeEventName(type.name) === normalizeEventName(name))) {
        throw new AppError('Já existe um tipo de evento com esse nome.', 409);
      }
      const nameChanged = normalizeEventName(name) !== normalizeEventName(before.name);
      const updated: EventTypeRecord = {
        ...before,
        name,
        slug: nameChanged
          ? uniqueEventSlug(name, others.map((type) => type.slug))
          : before.slug,
        description:
          input.description === undefined ? before.description : input.description?.trim() || null,
        active: typeof input.active === 'boolean' ? input.active : before.active,
      };
      data.eventTypes[index] = updated;
      data.auditLogs.push(
        makeAudit({
          entityType: 'event_type',
          entityId: id,
          action:
            input.active !== undefined && input.active !== before.active
              ? updated.active
                ? 'tipo_evento_ativado'
                : 'tipo_evento_desativado'
              : 'tipo_evento_atualizado',
          actor: actorContext,
          beforeState: before,
          afterState: updated,
        }),
      );
      await writeData(data);
      return updated;
    });
  }

  async deleteEventType(id: string, actor: Actor): Promise<void> {
    return withLock(async () => {
      const data = await readData();
      const actorContext = resolveActor(data, actor);
      const index = data.eventTypes.findIndex((type) => type.id === id);
      if (index < 0) throw new AppError('Tipo de evento não encontrado.', 404);
      if (data.events.some((event) => event.eventTypeId === id)) {
        throw new AppError(
          'Este tipo possui edições associadas e não pode ser excluído. Desative-o para impedir novas edições.',
          409,
        );
      }
      const before = data.eventTypes[index];
      data.eventTypes.splice(index, 1);
      data.auditLogs.push(
        makeAudit({
          entityType: 'event_type',
          entityId: id,
          action: 'tipo_evento_excluido',
          actor: actorContext,
          beforeState: before,
          afterState: null,
        }),
      );
      await writeData(data);
    });
  }

  async createEventEdition(
    input: CreateEventEditionInput,
    actor: Actor,
  ): Promise<EventRecord> {
    return withLock(async () => {
      const data = await readData();
      const actorContext = resolveActor(data, actor);
      validateEditionYear(input.editionYear);
      validateEventPrices(input.adultPriceCents, input.childPriceCents);
      validateEventStatus(input.status);
      const type = findEventType(data, input.eventTypeId);
      if (!type.active) {
        throw new AppError(
          'O tipo de evento está inativo. Reative-o antes de criar novas edições.',
          422,
        );
      }
      const name = input.name.trim();
      if (name.length < 2) {
        throw new AppError('O nome da edição é obrigatório.', 422);
      }
      if (
        hasDuplicateEdition(data.events, {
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
      if (input.includeInCurrentPeriod && !isPeriodEligible({ status: input.status })) {
        throw new AppError(
          'Uma edição encerrada ou arquivada não pode entrar no período operacional atual.',
          422,
        );
      }
      const beforePeriod = data.events
        .filter((event) => event.isCurrentPeriod)
        .map((event) => event.id);
      const record: EventRecord = {
        id: randomUUID(),
        slug: uniqueEventSlug(
          `${type.slug}-${input.editionYear}`,
          data.events.map((event) => event.slug),
        ),
        name,
        eventDate: input.eventDate ?? '',
        adultPriceCents: input.adultPriceCents,
        childPriceCents: input.childPriceCents,
        createdAt: new Date().toISOString(),
        eventTypeId: type.id,
        editionYear: input.editionYear,
        status: input.status,
        description: input.description?.trim() || null,
        isCurrentPeriod: input.includeInCurrentPeriod,
      };
      data.events.push(record);
      data.auditLogs.push(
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
      if (input.includeInCurrentPeriod && !beforePeriod.includes(record.id)) {
        data.auditLogs.push(
          makeAudit({
            entityType: 'event_period',
            entityId: 'current',
            action: 'periodo_atual_alterado',
            actor: actorContext,
            beforeState: { eventIds: beforePeriod },
            afterState: { eventIds: [...beforePeriod, record.id] },
            metadata: { edicoes: [...beforePeriod, record.id] },
          }),
        );
      }
      await writeData(data);
      return record;
    });
  }

  async updateEventEdition(
    id: string,
    input: UpdateEventEditionInput,
    actor: Actor,
  ): Promise<EventRecord> {
    return withLock(async () => {
      const data = await readData();
      const actorContext = resolveActor(data, actor);
      const index = data.events.findIndex((event) => event.id === id);
      if (index < 0) throw new AppError('Evento não encontrado.', 404);
      const before = data.events[index];

      const nextTypeId = input.eventTypeId ?? before.eventTypeId ?? null;
      if (!nextTypeId) {
        throw new AppError('Selecione um tipo de evento para a edição.', 422);
      }
      if (input.eventTypeId && input.eventTypeId !== before.eventTypeId) {
        const targetType = findEventType(data, input.eventTypeId);
        if (!targetType.active) {
          throw new AppError(
            'O tipo de evento selecionado está inativo e não pode receber edições.',
            422,
          );
        }
      }
      const year = input.editionYear ?? before.editionYear;
      if (typeof year !== 'number') {
        throw new AppError('O ano da edição é obrigatório.', 422);
      }
      validateEditionYear(year);
      const name = (input.name ?? before.name).trim();
      if (name.length < 2) {
        throw new AppError('O nome da edição é obrigatório.', 422);
      }
      const adultPriceCents = input.adultPriceCents ?? before.adultPriceCents;
      const childPriceCents = input.childPriceCents ?? before.childPriceCents;
      validateEventPrices(adultPriceCents, childPriceCents);
      const status = input.status ?? before.status ?? 'open';
      validateEventStatus(status);
      if (
        hasDuplicateEdition(data.events, {
          eventTypeId: nextTypeId,
          editionYear: year,
          name,
          ignoreId: id,
        })
      ) {
        throw new AppError('Já existe outra edição deste tipo com o mesmo ano e nome.', 409);
      }

      // Encerrar/arquivar a última edição do período atual deixaria o período
      // vazio. A checagem e a escrita acontecem sob o mesmo `withLock`, então
      // duas operações concorrentes não conseguem burlar a invariante.
      const statusChanged = status !== (before.status ?? 'open');
      if (
        statusChanged &&
        !isPeriodEligible({ status }) &&
        before.isCurrentPeriod === true &&
        !hasAnotherCurrentEdition(data.events, id)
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
        editionYear: year,
        status,
        description:
          input.description === undefined ? before.description : input.description?.trim() || null,
        isCurrentPeriod: isPeriodEligible({ status })
          ? before.isCurrentPeriod === true
          : false,
      };
      data.events[index] = updated;
      data.auditLogs.push(
        makeAudit({
          entityType: 'event',
          entityId: id,
          action:
            input.status && input.status !== before.status
              ? 'estado_edicao_alterado'
              : 'edicao_atualizada',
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
      await writeData(data);
      return updated;
    });
  }

  async createEmployee(name: string, actor: Actor): Promise<{ id: string; name: string }> {
    return withLock(async () => {
      const data = await readData();
      const actorContext = resolveActor(data, actor);
      const trimmed = name.trim();
      if (data.employees.some((employee) => normalizeEmployeeKey(employee.name) === normalizeEmployeeKey(trimmed))) {
        throw new AppError('Já existe um funcionário com esse nome.', 409);
      }
      const employee = {
        id: randomUUID(),
        name: trimmed,
        active: true,
        createdAt: new Date().toISOString(),
      };
      data.employees.push(employee);
      data.auditLogs.push(
        makeAudit({
          entityType: 'employee',
          entityId: employee.id,
          action: 'funcionario_criado',
          actor: actorContext,
          beforeState: null,
          afterState: employee,
        }),
      );
      await writeData(data);
      return { id: employee.id, name: employee.name };
    });
  }

  async updateEmployee(
    id: string,
    input: { name?: string; active?: boolean },
    actor: Actor,
  ): Promise<void> {
    return withLock(async () => {
      const data = await readData();
      const index = data.employees.findIndex((employee) => employee.id === id);
      if (index < 0) throw new AppError('Funcionário não encontrado.', 404);
      const actorContext = resolveActor(data, actor);
      const before = { ...data.employees[index] };
      const updated = {
        ...before,
        name: input.name?.trim() || before.name,
        active: typeof input.active === 'boolean' ? input.active : before.active,
      };
      if (
        input.name &&
        data.employees.some(
          (employee, employeeIndex) =>
            employeeIndex !== index &&
            normalizeEmployeeKey(employee.name) === normalizeEmployeeKey(updated.name),
        )
      ) {
        throw new AppError('Já existe um funcionário com esse nome.', 409);
      }
      data.employees[index] = updated;
      data.auditLogs.push(
        makeAudit({
          entityType: 'employee',
          entityId: id,
          action: 'funcionario_atualizado',
          actor: actorContext,
          beforeState: before,
          afterState: updated,
        }),
      );
      await writeData(data);
    });
  }

  async saveInfoBlocks(blocks: InfoBlockInput[], actor: Actor): Promise<InfoBlockRecord[]> {
    return withLock(async () => {
      const data = await readData();
      const actorContext = resolveActor(data, actor);
      const before = data.infoBlocks;
      const now = new Date().toISOString();
      const updated: InfoBlockRecord[] = blocks.map((block, index) => ({
        id: block.id || randomUUID(),
        title: block.title.trim(),
        subtitle: block.subtitle.trim(),
        content: block.content,
        position: block.position || index + 1,
        updatedAt: now,
      }));
      data.infoBlocks = updated;
      data.auditLogs.push(
        makeAudit({
          entityType: 'info_block',
          entityId: 'todos',
          action: 'informacoes_atualizadas',
          actor: actorContext,
          beforeState: before,
          afterState: updated,
        }),
      );
      await writeData(data);
      return updated;
    });
  }

  async captureSnapshots(actor: Actor): Promise<{ captured: number; date: string }> {
    return withLock(async () => {
      const data = await readData();
      const actorContext = resolveActor(data, actor);
      const date = todayIsoDate();
      const now = new Date().toISOString();
      let captured = 0;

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
        const record: EventMetricSnapshotRecord = {
          id:
            data.metricSnapshots.find(
              (snapshot) => snapshot.eventId === event.id && snapshot.snapshotDate === date,
            )?.id ?? randomUUID(),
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
        };
        const index = data.metricSnapshots.findIndex(
          (snapshot) => snapshot.eventId === event.id && snapshot.snapshotDate === date,
        );
        if (index >= 0) data.metricSnapshots[index] = record;
        else data.metricSnapshots.push(record);
        captured += 1;
      }

      data.auditLogs.push(
        makeAudit({
          entityType: 'event_metric_snapshot',
          entityId: date,
          action: 'snapshots_capturados',
          actor: actorContext,
          beforeState: null,
          afterState: { data: date, capturados: captured },
        }),
      );
      await writeData(data);
      return { captured, date };
    });
  }

  async commitImport(input: ImportCommitInput, actor: Actor): Promise<ImportCommitResult> {
    return withLock(async () => {
      const data = await readData();
      const event = findEvent(data, input.eventId);
      // O status e a flag histórica são validados no servidor. Uma edição
      // arquivada só aceita importação quando o fluxo histórico é explícito;
      // uma edição encerrada não aceita nenhuma importação.
      assertEventAcceptsImport(event, input.isHistoricalImport === true);
      const actorContext = resolveActor(data, actor);

      // Idempotência: repetir a confirmação do mesmo lote devolve o resultado
      // anterior (inclusive atualizações/sem alterações) sem tocar em dados.
      const existingBatch = input.idempotencyKey
        ? data.importBatches.find((batch) => batch.idempotencyKey === input.idempotencyKey)
        : undefined;
      if (existingBatch) {
        if (existingBatch.result) {
          return { ...existingBatch.result, replayed: true };
        }
        return {
          batchId: existingBatch.id,
          imported: existingBatch.importedRows,
          updated: 0,
          unchanged: 0,
          skipped: existingBatch.skippedRows,
          createdEmployees: [],
          duplicates: [],
          conflicts: [],
          replayed: true,
        };
      }

      const employeeByName = new Map(
        data.employees.map((employee) => [normalizeEmployeeKey(employee.name), employee]),
      );
      const employeeNameById = new Map(
        data.employees.map((employee) => [employee.id, employee.name]),
      );
      const paidByReservation = new Map<string, number>();
      for (const payment of data.payments) {
        paidByReservation.set(
          payment.reservationId,
          (paidByReservation.get(payment.reservationId) ?? 0) + payment.amountCents,
        );
      }
      // O valor pago de uma reserva histórica vem do registro legado. Somar
      // `payments` aqui faria a reimportação acusar conflito falso, porque a
      // planilha não cria mais transações de pagamento.
      const legacyPaidByReservation = new Map<string, number | null>(
        data.legacyFinancials.map((record) => [record.reservationId, record.paidCents]),
      );

      const createdEmployees: string[] = [];
      const duplicates: ImportCommitResult['duplicates'] = [];
      const conflicts: ImportCommitResult['conflicts'] = [];
      const now = new Date().toISOString();
      let imported = 0;
      let updated = 0;
      let unchanged = 0;

      type SourceEntry = {
        snapshot: ImportSourceSnapshot;
        reservation: ReservationRecord;
        index: number;
      };
      const sourceEntries = new Map<string, SourceEntry>();
      const sourceRowPositions = new Map<string, SourceEntry>();

      // O índice de 0001 é (event_id, booking_code): o mesmo código pode existir
      // em eventos diferentes, mas não duas vezes no mesmo evento.
      const existingBookings = new Set<string>();
      const existingNames = new Set<string>();

      for (const [index, reservation] of data.reservations.entries()) {
        const code = extractBookingCodes(reservation.bookingCode)[0] ?? '';
        if (code) existingBookings.add(`${reservation.eventId}|${code}`);
        existingNames.add(
          `${reservation.eventId}|${normalizeName(reservation.guestName)}|${reservation.totalCents}`,
        );

        if (
          reservation.source !== 'import' ||
          !reservation.sourceFile ||
          !reservation.sourceSheet
        ) {
          continue;
        }

        const snapshot = sourceSnapshotFromReservation({
          ...reservation,
          employeeName: reservation.employeeId
            ? employeeNameById.get(reservation.employeeId) ?? ''
            : '',
          paidCents: legacyPaidByReservation.has(reservation.id)
            ? legacyPaidByReservation.get(reservation.id) ?? null
            : paidByReservation.get(reservation.id) ?? 0,
        });
        const entry: SourceEntry = { snapshot, reservation, index };

        if (code) {
          sourceEntries.set(
            sourceBookingKey(
              reservation.eventId,
              reservation.sourceFile,
              reservation.sourceSheet,
              code,
            ),
            entry,
          );
        }
        if (reservation.sourceRow !== null) {
          sourceEntries.set(
            sourceRowKey(
              reservation.eventId,
              reservation.sourceFile,
              reservation.sourceSheet,
              reservation.sourceRow,
              reservation.guestName,
            ),
            entry,
          );
          sourceRowPositions.set(
            sourcePositionKey(
              reservation.eventId,
              reservation.sourceFile,
              reservation.sourceSheet,
              reservation.sourceRow,
            ),
            entry,
          );
        }
      }

      const processedReservations = new Set<string>();

      for (const row of input.rows) {
        validateCounts(row.adults, row.children, row.courtesy);
        const codes = extractBookingCodes(row.bookingCode);
        const bookingCode = codes.length === 1 ? codes[0] : '';
        const scopedBookingKey = bookingCode ? `${input.eventId}|${bookingCode}` : '';
        const nameKey = `${input.eventId}|${normalizeName(row.guestName)}|${row.totalCents}`;
        const codeKey = bookingCode
          ? sourceBookingKey(input.eventId, input.fileName, row.sheetName, bookingCode)
          : '';
        const rowKey = sourceRowKey(
          input.eventId,
          input.fileName,
          row.sheetName,
          row.rowNumber,
          row.guestName,
        );
        const positionKey = sourcePositionKey(
          input.eventId,
          input.fileName,
          row.sheetName,
          row.rowNumber,
        );
        const codeEntry = codeKey ? sourceEntries.get(codeKey) : undefined;
        const rowEntry = sourceEntries.get(rowKey);
        const positionEntry = sourceRowPositions.get(positionKey);
        const sourceEntry = codeEntry ?? (bookingCode ? undefined : rowEntry);
        const employee = row.employeeName
          ? employeeByName.get(normalizeEmployeeKey(row.employeeName))
          : undefined;

        if (sourceEntry) {
          if (processedReservations.has(sourceEntry.reservation.id)) {
            duplicates.push({
              rowNumber: row.rowNumber,
              guestName: row.guestName,
              reason: 'A mesma reserva de origem foi processada mais de uma vez neste lote.',
            });
            continue;
          }
          processedReservations.add(sourceEntry.reservation.id);

          const financial = financialConflicts(sourceEntry.snapshot, row);
          if (financial.length > 0) {
            conflicts.push({
              rowNumber: row.rowNumber,
              guestName: row.guestName,
              reason: financial.join(' '),
            });
            continue;
          }

          const changes = operationalChanges(
            sourceEntry.snapshot,
            row,
            employee ? { id: employee.id } : null,
          );
          if (changes.length === 0) {
            unchanged += 1;
            continue;
          }

          const before = { ...sourceEntry.reservation };
          const reservation: ReservationRecord = {
            ...sourceEntry.reservation,
            guestName: row.guestName.trim(),
            phone: row.phone.trim(),
            employeeId: employee?.id ?? sourceEntry.reservation.employeeId,
            stay: row.stay,
            adults: row.adults,
            children: row.children,
            courtesy: row.courtesy,
            notes: row.notes.trim(),
            waitlist: row.waitlist,
            dataQualityFlags: row.flags,
            sourceRaw: row.sourceRaw ?? sourceEntry.reservation.sourceRaw ?? null,
            updatedAt: now,
          };
          data.reservations[sourceEntry.index] = reservation;
          data.auditLogs.push(
            makeAudit({
              entityType: 'reservation',
              entityId: reservation.id,
              action: 'reserva_atualizada_importacao',
              actor: actorContext,
              beforeState: before,
              afterState: reservation,
              metadata: {
                arquivo: input.fileName,
                linha: row.rowNumber,
                campos: changes,
              },
            }),
          );
          updated += 1;
          continue;
        }

        if (scopedBookingKey && existingBookings.has(scopedBookingKey)) {
          duplicates.push({
            rowNumber: row.rowNumber,
            guestName: row.guestName,
            reason: `Número de reserva ${bookingCode} já cadastrado em outra reserva.`,
          });
          continue;
        }
        if (positionEntry) {
          duplicates.push({
            rowNumber: row.rowNumber,
            guestName: row.guestName,
            reason: `A fila física ${row.rowNumber} já está associada a outra reserva deste arquivo/aba.`,
          });
          continue;
        }
        if (existingNames.has(nameKey)) {
          duplicates.push({
            rowNumber: row.rowNumber,
            guestName: row.guestName,
            reason: 'Nome, evento e valor já cadastrados.',
          });
          continue;
        }

        const reservationId = randomUUID();
        const reservation: ReservationRecord = {
          id: reservationId,
          eventId: input.eventId,
          employeeId: employee?.id ?? null,
          guestName: row.guestName.trim(),
          phone: row.phone.trim(),
          bookingCode: row.bookingCode.trim(),
          stay: row.stay,
          adults: row.adults,
          children: row.children,
          courtesy: row.courtesy,
          notes: row.notes.trim(),
          totalCents: row.totalCents,
          legacyDueCents: row.legacyDueCents,
          // Só é histórica quando o fluxo histórico foi autorizado. A flag não
          // pode ser inferida apenas por a reserva vir de planilha.
          isHistorical: input.isHistoricalImport === true,
          source: 'import',
          sourceFile: input.fileName,
          sourceSheet: row.sheetName,
          sourceRow: row.rowNumber,
          statusOverride: null,
          statusOverrideReason: null,
          waitlist: row.waitlist,
          canceledAt: null,
          canceledReason: null,
          dataQualityFlags: row.flags,
          sourceRaw: row.sourceRaw ?? null,
          createdByEmployeeId: actor.employeeId,
          createdAt: now,
          updatedAt: now,
        };
        const reservationIndex = data.reservations.length;
        data.reservations.push(reservation);
        // A planilha não informa transações individuais (método, data, origem).
        // O agregado "VALOR PAGO" fica guardado como dado legado, com qualidade
        // e proveniência; nenhum pagamento transacional é fabricado.
        data.legacyFinancials.push({
          reservationId,
          totalCents: row.totalCents,
          paidCents: row.paidCents,
          dueCents: row.legacyDueCents,
          quality: legacyRowQuality({
            totalCents: row.totalCents,
            paidCents: row.paidCents,
            dueCents: row.legacyDueCents,
          }),
          sourceFile: input.fileName,
          sourceSheet: row.sheetName,
          sourceRow: row.rowNumber,
          note: 'Valores financeiros informados na planilha histórica. Não são pagamentos transacionais.',
          createdAt: now,
          updatedAt: now,
        });

        const snapshot = sourceSnapshotFromReservation({
          ...reservation,
          employeeName: employee?.name ?? '',
          paidCents: row.paidCents ?? 0,
        });
        const entry: SourceEntry = { snapshot, reservation, index: reservationIndex };
        if (bookingCode) sourceEntries.set(codeKey, entry);
        sourceEntries.set(rowKey, entry);
        sourceRowPositions.set(positionKey, entry);
        if (scopedBookingKey) existingBookings.add(scopedBookingKey);
        // NÃO adicionar o nome recém-criado a `existingNames`: nomes repetidos
        // dentro do MESMO lote são reservas distintas (famílias/hóspedes
        // homônimos) e não devem ser deduplicados. A checagem por nome+valor
        // vale apenas contra o que já existia antes deste lote.
        processedReservations.add(reservation.id);
        imported += 1;
      }

      const skipped = duplicates.length + conflicts.length;
      const batchId = randomUUID();
      const result: ImportCommitResult = {
        batchId,
        imported,
        updated,
        unchanged,
        skipped,
        createdEmployees,
        duplicates,
        conflicts,
        replayed: false,
      };
      data.importBatches.unshift({
        id: batchId,
        fileName: input.fileName,
        eventId: input.eventId,
        totalRows: input.rows.length + input.skippedRows,
        importedRows: imported,
        skippedRows: input.skippedRows + skipped,
        reviewRows: input.reviewRows,
        errors: input.errors,
        createdByEmployeeId: actorContext.employeeId,
        idempotencyKey: input.idempotencyKey ?? null,
        result,
        createdAt: now,
      });
      data.auditLogs.push(
        makeAudit({
          entityType: 'import_batch',
          entityId: batchId,
          action: 'importacao_confirmada',
          actor: actorContext,
          beforeState: null,
          afterState: {
            fileName: input.fileName,
            imported,
            updated,
            unchanged,
            skipped,
            reviewRows: input.reviewRows,
          },
          metadata: {
            duplicados: duplicates.length,
            conflitos: conflicts.length,
            funcionariosCriados: createdEmployees,
          },
        }),
      );
      if (input.sync) {
        data.auditLogs.push(
          makeAudit({
            entityType: 'import_batch',
            entityId: batchId,
            action: 'importacao_sincronizada',
            actor: actorContext,
            beforeState: null,
            afterState: { fileName: input.fileName, imported, preserved: input.skippedRows },
            metadata: {
              origem: 'navegador',
              fileHash: input.sync.fileHash,
              sizeBytes: input.sync.sizeBytes,
            },
          }),
        );
      }
      await writeData(data);
      return result;
    });
  }
}
