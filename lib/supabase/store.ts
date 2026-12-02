import { randomUUID } from 'node:crypto';
import type {
  Actor,
  EmployeeRecord,
  ImportCommitInput,
  ImportCommitResult,
  InfoBlockRecord,
  PaymentRecord,
  ReservationRecord,
} from '../domain/types';
import { buildSnapshot, type StoreData } from '../store/seed';
import { AppError, makeAudit, requireReason, todayIsoDate } from '../store/audit';
import { totalForCounts } from '../domain/pricing';
import type {
  CreatePaymentInput,
  CreateReservationInput,
  DataStore,
  InfoBlockInput,
  ReservationStateInput,
  UpdateReservationInput,
} from '../store/types';
import { SupabaseRest, eq, getSupabaseConfig } from './rest';
import {
  auditToRow,
  employeeToRow,
  importBatchToRow,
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
} from './mappers';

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

  constructor() {
    const config = getSupabaseConfig();
    if (!config) throw new Error('Supabase não configurado.');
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

  async createReservation(input: CreateReservationInput, actor: Actor): Promise<ReservationRecord> {
    validateCounts(input.adults, input.children, input.courtesy);
    validateOverride(input.statusOverride, input.statusOverrideReason);
    const event = await this.event(input.eventId);
    await this.employee(input.employeeId);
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
      createdByEmployeeId: actor.employeeId,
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
          created_by_employee_id: actor.employeeId,
          created_at: now,
        });
      }
      await this.audit(
        makeAudit({
          entityType: 'reservation',
          entityId: reservation.id,
          action: 'reserva_criada',
          actor,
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
    await this.employee(input.employeeId);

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
        actor,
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
        actor,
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
      createdByEmployeeId: actor.employeeId,
      createdAt: now,
    };
    await this.rest.insert('payments', paymentToRow(payment));
    await this.rest.update('reservations', `id=${eq(reservationId)}`, { updated_at: now });
    await this.audit(
      makeAudit({
        entityType: 'payment',
        entityId: payment.id,
        action: 'pagamento_lancado',
        actor,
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
        actor,
        beforeState: before,
        afterState: null,
        metadata: { reservaId: reservationId },
      }),
    );
  }

  async createEmployee(name: string, actor: Actor): Promise<{ id: string; name: string }> {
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
        actor,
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
        actor,
        beforeState: before,
        afterState: updated,
      }),
    );
  }

  async saveInfoBlocks(blocks: InfoBlockInput[], actor: Actor): Promise<InfoBlockRecord[]> {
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
        actor,
        beforeState: before,
        afterState: updated,
      }),
    );
    return updated;
  }

  async commitImport(input: ImportCommitInput, actor: Actor): Promise<ImportCommitResult> {
    await this.event(input.eventId);
    const defaultEmployee = await this.employee(input.defaultEmployeeId);
    const employeeRows = await this.rest.select<Record<string, unknown>>('employees', 'select=*');
    const employeeByName = new Map(
      employeeRows.map(toEmployee).map((employee) => [normalizeName(employee.name), employee]),
    );
    const reservationRows = await this.rest.select<Record<string, unknown>>(
      'reservations',
      'select=id,booking_code,guest_name,total_cents,event_id',
    );
    const existingBookings = new Set<string>();
    const existingNames = new Set<string>();
    for (const row of reservationRows) {
      const booking = String(row.booking_code ?? '').replace(/\D/g, '');
      if (booking) existingBookings.add(booking);
      existingNames.add(
        `${String(row.event_id)}|${String(row.guest_name).toLowerCase().trim()}|${Number(row.total_cents)}`,
      );
    }

    const createdEmployees: string[] = [];
    const duplicates: ImportCommitResult['duplicates'] = [];
    const createdReservationIds: string[] = [];
    const createdEmployeeIds: string[] = [];
    const createdPaymentIds: string[] = [];
    const now = new Date().toISOString();
    let batchId: string | null = null;
    let auditId: string | null = null;
    let imported = 0;

    try {
      for (const row of input.rows) {
        validateCounts(row.adults, row.children, row.courtesy);
        const bookingKey = row.bookingCode.replace(/\D/g, '');
        const nameKey = `${input.eventId}|${row.guestName.toLowerCase().trim()}|${row.totalCents}`;
        if (bookingKey && existingBookings.has(bookingKey)) {
          duplicates.push({
            rowNumber: row.rowNumber,
            guestName: row.guestName,
            reason: `Número de reserva ${bookingKey} já cadastrado.`,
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

        let employee = employeeByName.get(normalizeName(row.employeeName));
        if (!employee) {
          employee = {
            id: randomUUID(),
            name: row.employeeName.trim() || defaultEmployee.name,
            active: true,
            createdAt: now,
          };
          await this.rest.insert('employees', employeeToRow(employee));
          createdEmployeeIds.push(employee.id);
          employeeByName.set(normalizeName(employee.name), employee);
          createdEmployees.push(employee.name);
        }

        const reservation: ReservationRecord = {
          id: randomUUID(),
          eventId: input.eventId,
          employeeId: employee.id,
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
          isHistorical: true,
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
          createdByEmployeeId: actor.employeeId,
          createdAt: now,
          updatedAt: now,
        };
        await this.rest.insert('reservations', reservationToRow(reservation));
        createdReservationIds.push(reservation.id);

        if (row.paidCents !== null && row.paidCents > 0) {
          const payment: PaymentRecord = {
            id: randomUUID(),
            reservationId: reservation.id,
            amountCents: row.paidCents,
            method: 'outro',
            paidAt: todayIsoDate(),
            note: 'Pagamento histórico importado da planilha.',
            origin: 'imported',
            createdByEmployeeId: actor.employeeId,
            createdAt: now,
          };
          await this.rest.insert('payments', paymentToRow(payment));
          createdPaymentIds.push(payment.id);
        }
        if (bookingKey) existingBookings.add(bookingKey);
        existingNames.add(nameKey);
        imported += 1;
      }

      batchId = randomUUID();
      const batch = {
        id: batchId,
        fileName: input.fileName,
        eventId: input.eventId,
        totalRows: input.rows.length + input.skippedRows,
        importedRows: imported,
        skippedRows: input.skippedRows + (input.rows.length - imported),
        reviewRows: input.reviewRows,
        errors: input.errors,
        createdByEmployeeId: actor.employeeId,
        createdAt: now,
      };
      await this.rest.insert('import_batches', importBatchToRow(batch));

      const audit = makeAudit({
        entityType: 'import_batch',
        entityId: batchId,
        action: 'importacao_confirmada',
        actor,
        beforeState: null,
        afterState: {
          fileName: input.fileName,
          imported,
          skipped: input.rows.length - imported,
          reviewRows: input.reviewRows,
        },
        metadata: { duplicados: duplicates.length, funcionariosCriados: createdEmployees },
      });
      auditId = audit.id;
      await this.audit(audit);
    } catch (error) {
      for (const id of createdPaymentIds) {
        await this.rest.delete('payments', `id=${eq(id)}`).catch(() => undefined);
      }
      for (const id of createdReservationIds) {
        await this.rest.delete('reservations', `id=${eq(id)}`).catch(() => undefined);
      }
      for (const id of createdEmployeeIds) {
        await this.rest.delete('employees', `id=${eq(id)}`).catch(() => undefined);
      }
      if (batchId) {
        await this.rest.delete('import_batches', `id=${eq(batchId)}`).catch(() => undefined);
      }
      if (auditId) {
        await this.rest.delete('audit_logs', `id=${eq(auditId)}`).catch(() => undefined);
      }
      throw error;
    }

    return {
      batchId: batchId as string,
      imported,
      skipped: input.rows.length - imported,
      createdEmployees,
      duplicates,
    };
  }
}
