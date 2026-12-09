import { randomUUID } from 'node:crypto';
import type {
  Actor,
  EmployeeRecord,
  ImportCommitInput,
  ImportCommitResult,
  InfoBlockRecord,
  PaymentRecord,
  ReservationRecord,
} from '../domain/types.ts';
import { buildSnapshot, type StoreData } from '../store/seed.ts';
import { AppError, makeAudit, requireReason, todayIsoDate } from '../store/audit.ts';
import { totalForCounts } from '../domain/pricing.ts';
import { normalizeEmployeeKey } from '../domain/employees.ts';
import type {
  CreatePaymentInput,
  CreateReservationInput,
  DataStore,
  InfoBlockInput,
  ReservationStateInput,
  UpdateReservationInput,
} from '../store/types.ts';
import { SupabaseRest, eq, type SupabaseConfig } from './rest.ts';
import {
  auditToRow,
  employeeToRow,
  infoBlockToRow,
  paymentToRow,
  reservationToRow,
  toAuditLog,
  toEmployee,
  toEvent,
  toImportBatch,
  toInfoBlock,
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

export class SupabaseStore implements DataStore {
  readonly kind = 'supabase' as const;
  private readonly rest: SupabaseRest;

  constructor(config: SupabaseConfig) {
    this.rest = new SupabaseRest(config);
  }

  private async loadData(): Promise<StoreData> {
    const [events, employees, reservations, payments, infoBlocks, auditLogs, importBatches] =
      await Promise.all([
        this.rest.select<Record<string, unknown>>('events', 'select=*&order=created_at.asc'),
        this.rest.select<Record<string, unknown>>('employees', 'select=*&order=name.asc'),
        this.rest.select<Record<string, unknown>>('reservations', 'select=*&order=created_at.desc'),
        this.rest.select<Record<string, unknown>>('payments', 'select=*&order=created_at.asc'),
        this.rest.select<Record<string, unknown>>('info_blocks', 'select=*&order=position.asc'),
        this.rest.select<Record<string, unknown>>(
          'audit_logs',
          'select=*&order=created_at.desc&limit=200',
        ),
        this.rest.select<Record<string, unknown>>(
          'import_batches',
          'select=*&order=created_at.desc&limit=100',
        ),
      ]);
    return {
      version: 1,
      events: events.map(toEvent),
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
    const event = await this.event(input.eventId);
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
    await this.rest.update('reservations', `id=${eq(id)}`, reservationToRow(updated));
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
    await this.rest.update('reservations', `id=${eq(id)}`, reservationToRow(updated));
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

  async commitImport(input: ImportCommitInput, actor: Actor): Promise<ImportCommitResult> {
    await this.event(input.eventId);
    const actorContext = await this.actorContext(actor);
    const employeeRows = await this.rest.select<Record<string, unknown>>('employees', 'select=*');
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
      };
    });

    // Caminho atômico: reservas, pagamentos, lote e auditoria na mesma transação.
    // Requer as migrations 0002–0004 aplicadas no projeto Supabase.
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
      }>('import_reservations_batch', {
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
          'A importação em lote requer as migrations 0002–0004 aplicadas no Supabase (função import_reservations_batch).',
          503,
        );
      }
      throw error;
    }
  }
}
