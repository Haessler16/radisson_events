/**
 * Repositório JSON de Mesas para testes e ambiente demo.
 *
 * Simula as mesmas regras de negócio da RPC PostgreSQL (capacidade, uma mesa
 * por reserva, exclusão de canceladas/lista de espera, atomicidade da
 * movimentação, auditoria). Usa o mesmo arquivo do JsonStore para manter
 * reservas, mesas e auditoria consistentes.
 *
 * LIMITAÇÃO: o lock é apenas em memória do processo (`withLock`). Não simula
 * concorrência real de transações PostgreSQL entre processos/instâncias.
 */
import { randomUUID } from 'node:crypto';
import {
  isReservationAssignable,
  isValidCapacityForType,
  reservationPeople,
  TABLE_TYPES,
  type EventTableRecord,
  type TableAssignmentRecord,
  type TableReservationOccupancy,
  type TableType,
} from '../domain/tables.ts';
import type { Actor, ReservationRecord } from '../domain/types.ts';
import { TableError } from '../application/tables/errors.ts';
import type {
  AssignReservationRepositoryInput,
  AssignReservationRepositoryResult,
  AssignmentListQuery,
  CheckInRepositoryResult,
  CheckInReservationRepositoryInput,
  CheckOutRepositoryResult,
  CheckOutReservationRepositoryInput,
  CreateTableRepositoryInput,
  CreateTablesBulkRepositoryInput,
  DeleteTablesRepositoryInput,
  ReopenCheckoutRepositoryInput,
  ReopenCheckoutRepositoryResult,
  RenumberTablesRepositoryInput,
  ReservationAssignmentQuery,
  SaveLayoutRepositoryInput,
  SetTableActiveRepositoryInput,
  TableAssignmentReadModel,
  TableListQuery,
  TableMapQuery,
  TableMapReadModel,
  TablesRepository,
  UnassignReservationRepositoryInput,
  UpdateTableRepositoryInput,
} from '../application/tables/ports.ts';
import type { StoreData } from './seed.ts';
import { makeAudit } from './audit.ts';
import { readData, withLock, writeData } from './json-store.ts';

export type JsonTablesRepositoryOptions = {
  actor?: {
    userId?: string | null;
    employeeId?: string | null;
  };
};

type TablesData = StoreData & {
  eventTables?: EventTableRecord[];
  tableAssignments?: TableAssignmentRecord[];
};

function eventTables(data: TablesData): EventTableRecord[] {
  if (!Array.isArray(data.eventTables)) data.eventTables = [];
  return data.eventTables;
}

function tableAssignments(data: TablesData): TableAssignmentRecord[] {
  if (!Array.isArray(data.tableAssignments)) data.tableAssignments = [];
  // Compatibilidade com arquivos gerados antes do checkout: campos ausentes
  // equivalem a "sem checkout", sem sobrescrever check-ins existentes.
  for (const assignment of data.tableAssignments) {
    if (typeof assignment.checkedInAt !== 'string') assignment.checkedInAt = null;
    if (typeof assignment.checkedInByEmployeeId !== 'string') {
      assignment.checkedInByEmployeeId = null;
    }
    if (typeof assignment.checkedInByUserId !== 'string') assignment.checkedInByUserId = null;
    if (typeof assignment.checkedOutAt !== 'string') assignment.checkedOutAt = null;
    if (typeof assignment.checkedOutByEmployeeId !== 'string') {
      assignment.checkedOutByEmployeeId = null;
    }
    if (typeof assignment.checkedOutByUserId !== 'string') assignment.checkedOutByUserId = null;
  }
  return data.tableAssignments;
}

function assertValidNumber(tableNumber: number): void {
  if (!Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > 9999) {
    throw new TableError('INVALID_INPUT');
  }
}

function assertValidTypeCapacity(tableType: TableType, capacity: number): void {
  if (!TABLE_TYPES.includes(tableType) || !isValidCapacityForType(tableType, capacity)) {
    throw new TableError('INVALID_INPUT');
  }
}

function assertValidPosition(value: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new TableError('INVALID_INPUT');
  }
}

function assertValidRotation(value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 359) {
    throw new TableError('INVALID_INPUT');
  }
}

function toReservationOccupancy(reservation: ReservationRecord): TableReservationOccupancy {
  return {
    id: reservation.id,
    eventId: reservation.eventId,
    guestName: reservation.guestName,
    bookingCode: reservation.bookingCode,
    adults: reservation.adults,
    children: reservation.children,
    courtesy: reservation.courtesy,
    waitlist: reservation.waitlist,
    canceledAt: reservation.canceledAt,
  };
}

export class JsonTablesRepository implements TablesRepository {
  private readonly actor: { userId: string | null; employeeId: string | null };

  constructor(options: JsonTablesRepositoryOptions = {}) {
    this.actor = {
      userId: options.actor?.userId ?? null,
      employeeId: options.actor?.employeeId ?? null,
    };
  }

  private resolveActor(data: TablesData, requestId: string | null): Actor {
    let employeeId = this.actor.employeeId;
    let label = 'Operação compartilhada';
    if (employeeId) {
      const employee = data.employees.find((item) => item.id === employeeId && item.active);
      if (employee) {
        label = employee.name;
      } else {
        employeeId = null;
      }
    } else if (this.actor.userId) {
      label = 'Operação autenticada';
    }
    return {
      userId: this.actor.userId,
      employeeId,
      label,
      requestId: requestId ?? undefined,
    };
  }

  private requireEvent(data: TablesData, eventId: string): void {
    if (!data.events.some((event) => event.id === eventId)) {
      throw new TableError('EVENT_NOT_FOUND');
    }
  }

  private findTable(data: TablesData, tableId: string): EventTableRecord {
    const table = eventTables(data).find((item) => item.id === tableId);
    if (!table) throw new TableError('TABLE_NOT_FOUND');
    return table;
  }

  private readModel(data: TablesData, assignment: TableAssignmentRecord): TableAssignmentReadModel {
    const reservation = data.reservations.find((item) => item.id === assignment.reservationId);
    if (!reservation) throw new TableError('RESERVATION_NOT_FOUND');
    return { ...assignment, reservation: toReservationOccupancy(reservation) };
  }

  private occupancyFor(data: TablesData, tableId: string, excludeReservationId?: string): number {
    let people = 0;
    for (const assignment of tableAssignments(data)) {
      if (assignment.eventTableId !== tableId) continue;
      if (excludeReservationId && assignment.reservationId === excludeReservationId) continue;
      if (assignment.checkedOutAt !== null && assignment.checkedOutAt !== undefined) continue;
      const reservation = data.reservations.find((item) => item.id === assignment.reservationId);
      if (!reservation) continue;
      if (!isReservationAssignable(reservation)) continue;
      people += reservationPeople(reservation);
    }
    return people;
  }

  private tableHasAssignments(data: TablesData, tableId: string): boolean {
    return tableAssignments(data).some((assignment) => assignment.eventTableId === tableId);
  }

  private pushAudit(
    data: TablesData,
    actor: Actor,
    input: {
      entityType: string;
      entityId: string;
      action: string;
      beforeState: unknown;
      afterState: unknown;
      metadata?: Record<string, unknown>;
    },
  ): void {
    data.auditLogs.push(makeAudit({ ...input, actor }));
  }

  async listTables(query: TableListQuery): Promise<EventTableRecord[]> {
    const data = (await readData()) as TablesData;
    this.requireEvent(data, query.eventId);
    return eventTables(data)
      .filter((table) => table.eventId === query.eventId)
      .filter((table) => query.includeInactive || table.active)
      .sort((a, b) => a.tableNumber - b.tableNumber || a.id.localeCompare(b.id))
      .map((table) => ({ ...table }));
  }

  async getTableMap(query: TableMapQuery): Promise<TableMapReadModel> {
    const data = (await readData()) as TablesData;
    this.requireEvent(data, query.eventId);
    const tables = eventTables(data)
      .filter((table) => table.eventId === query.eventId)
      .sort((a, b) => a.tableNumber - b.tableNumber || a.id.localeCompare(b.id))
      .map((table) => ({ ...table }));
    const assignments = tableAssignments(data)
      .filter((assignment) => assignment.eventId === query.eventId)
      .sort((a, b) => a.assignedAt.localeCompare(b.assignedAt) || a.id.localeCompare(b.id))
      .map((assignment) => this.readModel(data, assignment));
    return { eventId: query.eventId, tables, assignments };
  }

  async listAssignments(query: AssignmentListQuery): Promise<TableAssignmentReadModel[]> {
    const data = (await readData()) as TablesData;
    this.requireEvent(data, query.eventId);
    let assignments = tableAssignments(data)
      .filter((assignment) => assignment.eventId === query.eventId)
      .filter((assignment) => !query.tableId || assignment.eventTableId === query.tableId)
      .filter((assignment) =>
        query.checkedIn === undefined
          ? true
          : query.checkedIn
            ? assignment.checkedInAt !== null
            : assignment.checkedInAt === null,
      )
      .sort((a, b) => a.assignedAt.localeCompare(b.assignedAt) || a.id.localeCompare(b.id))
      .map((assignment) => this.readModel(data, assignment));
    if (query.limit !== undefined) assignments = assignments.slice(0, query.limit);
    return assignments;
  }

  async getReservationAssignment(
    query: ReservationAssignmentQuery,
  ): Promise<TableAssignmentReadModel | null> {
    const data = (await readData()) as TablesData;
    if (!data.reservations.some((reservation) => reservation.id === query.reservationId)) {
      throw new TableError('RESERVATION_NOT_FOUND');
    }
    const assignment = tableAssignments(data).find(
      (item) => item.reservationId === query.reservationId,
    );
    return assignment ? this.readModel(data, assignment) : null;
  }

  async createTable(input: CreateTableRepositoryInput): Promise<EventTableRecord> {
    assertValidNumber(input.tableNumber);
    assertValidTypeCapacity(input.tableType, input.capacity);
    assertValidPosition(input.positionX);
    assertValidPosition(input.positionY);
    assertValidRotation(input.rotation);
    return withLock(async () => {
      const data = (await readData()) as TablesData;
      this.requireEvent(data, input.eventId);
      if (
        eventTables(data).some(
          (table) =>
            table.eventId === input.eventId && table.tableNumber === input.tableNumber,
        )
      ) {
        throw new TableError('TABLE_NUMBER_CONFLICT');
      }
      const actor = this.resolveActor(data, input.requestId);
      const now = new Date().toISOString();
      const record: EventTableRecord = {
        id: randomUUID(),
        eventId: input.eventId,
        tableNumber: input.tableNumber,
        tableType: input.tableType,
        capacity: input.capacity,
        positionX: input.positionX,
        positionY: input.positionY,
        rotation: input.rotation,
        active: true,
        createdAt: now,
        updatedAt: now,
      };
      eventTables(data).push(record);
      this.pushAudit(data, actor, {
        entityType: 'event_table',
        entityId: record.id,
        action: 'mesa_criada',
        beforeState: null,
        afterState: record,
        metadata: { eventId: record.eventId, tableNumber: record.tableNumber },
      });
      await writeData(data);
      return { ...record };
    });
  }

  async createTablesBulk(input: CreateTablesBulkRepositoryInput): Promise<EventTableRecord[]> {
    return withLock(async () => {
      if (
        !Array.isArray(input.tables) ||
        input.tables.length === 0 ||
        input.tables.length > 200
      ) {
        throw new TableError('INVALID_INPUT');
      }
      const seenNumbers = new Set<number>();
      for (const item of input.tables) {
        assertValidNumber(item.tableNumber);
        assertValidTypeCapacity(item.tableType, item.capacity);
        assertValidPosition(item.positionX);
        assertValidPosition(item.positionY);
        assertValidRotation(item.rotation);
        if (seenNumbers.has(item.tableNumber)) throw new TableError('INVALID_INPUT');
        seenNumbers.add(item.tableNumber);
      }

      const data = (await readData()) as TablesData;
      this.requireEvent(data, input.eventId);
      const tables = eventTables(data);
      const existingNumbers = new Set(
        tables
          .filter((table) => table.eventId === input.eventId)
          .map((table) => table.tableNumber),
      );
      for (const item of input.tables) {
        if (existingNumbers.has(item.tableNumber)) {
          throw new TableError('TABLE_NUMBER_CONFLICT');
        }
      }

      const actor = this.resolveActor(data, input.requestId);
      const now = new Date().toISOString();
      const records: EventTableRecord[] = input.tables.map((item) => ({
        id: randomUUID(),
        eventId: input.eventId,
        tableNumber: item.tableNumber,
        tableType: item.tableType,
        capacity: item.capacity,
        positionX: item.positionX,
        positionY: item.positionY,
        rotation: item.rotation,
        active: true,
        createdAt: now,
        updatedAt: now,
      }));

      // Toda a validação ocorreu acima: só então alteramos o store e gravamos
      // uma única vez (lote atômico, sem escritas intermediárias).
      for (const record of records) {
        tables.push(record);
        this.pushAudit(data, actor, {
          entityType: 'event_table',
          entityId: record.id,
          action: 'mesa_criada',
          beforeState: null,
          afterState: record,
          metadata: { eventId: record.eventId, tableNumber: record.tableNumber },
        });
      }
      await writeData(data);
      return records.map((record) => ({ ...record }));
    });
  }

  async deleteTables(input: DeleteTablesRepositoryInput): Promise<number> {
    if (
      !Array.isArray(input.tableIds) ||
      input.tableIds.length === 0 ||
      input.tableIds.length > 500 ||
      new Set(input.tableIds).size !== input.tableIds.length
    ) {
      throw new TableError('INVALID_INPUT');
    }
    return withLock(async () => {
      const data = (await readData()) as TablesData;
      this.requireEvent(data, input.eventId);
      const tables = eventTables(data);
      const selected: EventTableRecord[] = [];
      for (const tableId of input.tableIds) {
        const table = tables.find((entry) => entry.id === tableId);
        if (!table) throw new TableError('TABLE_NOT_FOUND');
        if (table.eventId !== input.eventId) throw new TableError('EVENT_MISMATCH');
        if (this.tableHasAssignments(data, tableId)) {
          throw new TableError('TABLE_HAS_ASSIGNMENTS');
        }
        selected.push(table);
      }
      const actor = this.resolveActor(data, input.requestId);
      const selectedIds = new Set(selected.map((table) => table.id));
      data.eventTables = tables.filter((table) => !selectedIds.has(table.id));
      for (const table of selected) {
        this.pushAudit(data, actor, {
          entityType: 'event_table',
          entityId: table.id,
          action: 'mesa_excluida',
          beforeState: { ...table },
          afterState: null,
          metadata: { eventId: table.eventId, tableNumber: table.tableNumber },
        });
      }
      await writeData(data);
      return selected.length;
    });
  }

  async updateTable(input: UpdateTableRepositoryInput): Promise<EventTableRecord> {
    assertValidNumber(input.tableNumber);
    assertValidTypeCapacity(input.tableType, input.capacity);
    return withLock(async () => {
      const data = (await readData()) as TablesData;
      const index = eventTables(data).findIndex((table) => table.id === input.tableId);
      if (index < 0) throw new TableError('TABLE_NOT_FOUND');
      const before = eventTables(data)[index];
      if (before.eventId !== input.eventId) throw new TableError('EVENT_MISMATCH');
      if (
        eventTables(data).some(
          (table) =>
            table.id !== before.id &&
            table.eventId === input.eventId &&
            table.tableNumber === input.tableNumber,
        )
      ) {
        throw new TableError('TABLE_NUMBER_CONFLICT');
      }
      const occupancy = this.occupancyFor(data, before.id);
      if (input.capacity < occupancy) {
        throw new TableError('TABLE_CAPACITY_BELOW_OCCUPANCY');
      }
      if (!input.active && this.tableHasAssignments(data, before.id)) {
        throw new TableError('TABLE_HAS_ASSIGNMENTS');
      }
      const actor = this.resolveActor(data, input.requestId);
      const updated: EventTableRecord = {
        ...before,
        tableNumber: input.tableNumber,
        tableType: input.tableType,
        capacity: input.capacity,
        active: input.active,
        updatedAt: new Date().toISOString(),
      };
      eventTables(data)[index] = updated;
      this.pushAudit(data, actor, {
        entityType: 'event_table',
        entityId: updated.id,
        action: 'mesa_atualizada',
        beforeState: before,
        afterState: updated,
        metadata: { eventId: updated.eventId },
      });
      await writeData(data);
      return { ...updated };
    });
  }

  async setTableActive(input: SetTableActiveRepositoryInput): Promise<EventTableRecord> {
    return withLock(async () => {
      const data = (await readData()) as TablesData;
      const index = eventTables(data).findIndex((table) => table.id === input.tableId);
      if (index < 0) throw new TableError('TABLE_NOT_FOUND');
      const before = eventTables(data)[index];
      if (before.eventId !== input.eventId) throw new TableError('EVENT_MISMATCH');
      if (!input.active && this.tableHasAssignments(data, before.id)) {
        throw new TableError('TABLE_HAS_ASSIGNMENTS');
      }
      if (before.active === input.active) return { ...before };
      const actor = this.resolveActor(data, input.requestId);
      const updated: EventTableRecord = {
        ...before,
        active: input.active,
        updatedAt: new Date().toISOString(),
      };
      eventTables(data)[index] = updated;
      this.pushAudit(data, actor, {
        entityType: 'event_table',
        entityId: updated.id,
        action: updated.active ? 'mesa_ativada' : 'mesa_desativada',
        beforeState: before,
        afterState: updated,
        metadata: { eventId: updated.eventId },
      });
      await writeData(data);
      return { ...updated };
    });
  }

  async renumberTables(input: RenumberTablesRepositoryInput): Promise<number> {
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new TableError('INVALID_INPUT');
    }
    for (const item of input.items) assertValidNumber(item.tableNumber);
    if (
      new Set(input.items.map((item) => item.tableId)).size !== input.items.length ||
      new Set(input.items.map((item) => item.tableNumber)).size !== input.items.length
    ) {
      throw new TableError('INVALID_INPUT');
    }
    return withLock(async () => {
      const data = (await readData()) as TablesData;
      this.requireEvent(data, input.eventId);
      const tables = eventTables(data);
      const itemsById = new Map(input.items.map((item) => [item.tableId, item.tableNumber]));
      const selected: EventTableRecord[] = [];
      for (const item of input.items) {
        const table = tables.find((entry) => entry.id === item.tableId);
        if (!table) throw new TableError('TABLE_NOT_FOUND');
        if (table.eventId !== input.eventId) throw new TableError('EVENT_MISMATCH');
        selected.push(table);
      }
      for (const item of input.items) {
        const conflict = tables.find(
          (table) =>
            table.eventId === input.eventId &&
            table.tableNumber === item.tableNumber &&
            table.id !== item.tableId &&
            !itemsById.has(table.id),
        );
        if (conflict) throw new TableError('TABLE_NUMBER_CONFLICT');
      }
      const actor = this.resolveActor(data, input.requestId);
      const now = new Date().toISOString();
      let updatedCount = 0;
      for (const table of selected) {
        const nextNumber = itemsById.get(table.id)!;
        if (table.tableNumber === nextNumber) continue;
        const before = { ...table };
        table.tableNumber = nextNumber;
        table.updatedAt = now;
        updatedCount += 1;
        this.pushAudit(data, actor, {
          entityType: 'event_table',
          entityId: table.id,
          action: 'mesa_renumerada',
          beforeState: before,
          afterState: { ...table },
          metadata: { eventId: input.eventId, previousNumber: before.tableNumber, nextNumber },
        });
      }
      if (updatedCount > 0) await writeData(data);
      return updatedCount;
    });
  }

  async saveLayout(input: SaveLayoutRepositoryInput): Promise<number> {
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new TableError('INVALID_INPUT');
    }
    for (const item of input.items) {
      assertValidPosition(item.positionX);
      assertValidPosition(item.positionY);
      assertValidRotation(item.rotation);
    }
    if (new Set(input.items.map((item) => item.tableId)).size !== input.items.length) {
      throw new TableError('INVALID_INPUT');
    }
    return withLock(async () => {
      const data = (await readData()) as TablesData;
      this.requireEvent(data, input.eventId);
      const tables = eventTables(data);
      const updates: Array<{
        table: EventTableRecord;
        before: EventTableRecord;
        item: SaveLayoutRepositoryInput['items'][number];
      }> = [];
      for (const item of input.items) {
        const table = tables.find((entry) => entry.id === item.tableId);
        if (!table) throw new TableError('TABLE_NOT_FOUND');
        if (table.eventId !== input.eventId) throw new TableError('EVENT_MISMATCH');
        updates.push({ table, before: { ...table }, item });
      }
      const actor = this.resolveActor(data, input.requestId);
      const now = new Date().toISOString();
      let updatedCount = 0;
      const beforeStates: EventTableRecord[] = [];
      const afterStates: EventTableRecord[] = [];
      for (const { table, before, item } of updates) {
        if (
          table.positionX === item.positionX &&
          table.positionY === item.positionY &&
          table.rotation === item.rotation
        ) {
          continue;
        }
        table.positionX = item.positionX;
        table.positionY = item.positionY;
        table.rotation = item.rotation;
        table.updatedAt = now;
        updatedCount += 1;
        beforeStates.push(before);
        afterStates.push({ ...table });
      }
      if (updatedCount > 0) {
        this.pushAudit(data, actor, {
          entityType: 'event_tables',
          entityId: input.eventId,
          action: 'layout_mesas_atualizado',
          beforeState: beforeStates,
          afterState: afterStates,
          metadata: { eventId: input.eventId, changedCount: updatedCount },
        });
        await writeData(data);
      }
      return updatedCount;
    });
  }

  async assignReservation(
    input: AssignReservationRepositoryInput,
  ): Promise<AssignReservationRepositoryResult> {
    return withLock(async () => {
      const data = (await readData()) as TablesData;
      const reservation = data.reservations.find((item) => item.id === input.reservationId);
      if (!reservation) throw new TableError('RESERVATION_NOT_FOUND');
      if (!isReservationAssignable(reservation) || reservationPeople(reservation) < 1) {
        throw new TableError('RESERVATION_NOT_ASSIGNABLE');
      }
      const table = eventTables(data).find((item) => item.id === input.tableId);
      if (!table) throw new TableError('TABLE_NOT_FOUND');
      if (!table.active) throw new TableError('TABLE_INACTIVE');
      if (table.eventId !== reservation.eventId) throw new TableError('EVENT_MISMATCH');

      const assignments = tableAssignments(data);
      const existingIndex = assignments.findIndex(
        (item) => item.reservationId === reservation.id,
      );
      const existing = existingIndex >= 0 ? assignments[existingIndex] : null;
      const occupancy = this.occupancyFor(data, table.id, reservation.id);
      const guests = reservationPeople(reservation);
      if (occupancy + guests > table.capacity) {
        throw new TableError('TABLE_CAPACITY_EXCEEDED');
      }
      const actor = this.resolveActor(data, input.requestId);
      const now = new Date().toISOString();
      let assignment: TableAssignmentRecord;
      if (existing) {
        assignment = {
          ...existing,
          eventId: table.eventId,
          eventTableId: table.id,
          assignedAt: now,
          assignedByEmployeeId: actor.employeeId,
          assignedByUserId: actor.userId ?? null,
        };
        assignments[existingIndex] = assignment;
      } else {
        assignment = {
          id: randomUUID(),
          eventId: table.eventId,
          eventTableId: table.id,
          reservationId: reservation.id,
          assignedAt: now,
          assignedByEmployeeId: actor.employeeId,
          assignedByUserId: actor.userId ?? null,
          checkedInAt: null,
          checkedInByEmployeeId: null,
          checkedInByUserId: null,
          checkedOutAt: null,
          checkedOutByEmployeeId: null,
          checkedOutByUserId: null,
        };
        assignments.push(assignment);
      }
      const moved =
        existing !== null && existing.eventTableId !== assignment.eventTableId;
      this.pushAudit(data, actor, {
        entityType: 'table_assignment',
        entityId: assignment.id,
        action: moved ? 'reserva_movida_mesa' : 'reserva_assinalada_mesa',
        beforeState: existing,
        afterState: assignment,
        metadata: {
          eventId: table.eventId,
          eventTableId: table.id,
          reservationId: reservation.id,
          previousTableId: existing?.eventTableId ?? null,
          guests,
          capacity: table.capacity,
          occupancyBefore: occupancy,
        },
      });
      await writeData(data);
      return {
        assignment: this.readModel(data, assignment),
        previousTableId: existing?.eventTableId ?? null,
      };
    });
  }

  async unassignReservation(
    input: UnassignReservationRepositoryInput,
  ): Promise<{ previousTableId: string }> {
    return withLock(async () => {
      const data = (await readData()) as TablesData;
      const assignments = tableAssignments(data);
      const index = assignments.findIndex(
        (item) => item.reservationId === input.reservationId,
      );
      if (index < 0) throw new TableError('RESERVATION_NOT_ASSIGNED');
      const assignment = assignments[index];
      if (assignment.eventId !== input.eventId) throw new TableError('EVENT_MISMATCH');
      const actor = this.resolveActor(data, input.requestId);
      assignments.splice(index, 1);
      this.pushAudit(data, actor, {
        entityType: 'table_assignment',
        entityId: assignment.id,
        action: 'reserva_desassinalada_mesa',
        beforeState: assignment,
        afterState: null,
        metadata: {
          eventId: assignment.eventId,
          eventTableId: assignment.eventTableId,
          reservationId: assignment.reservationId,
        },
      });
      await writeData(data);
      return { previousTableId: assignment.eventTableId };
    });
  }

  private requireAssignableReservation(data: TablesData, reservationId: string): ReservationRecord {
    const reservation = data.reservations.find((item) => item.id === reservationId);
    if (!reservation) throw new TableError('RESERVATION_NOT_FOUND');
    if (!isReservationAssignable(reservation) || reservationPeople(reservation) < 1) {
      throw new TableError('RESERVATION_NOT_ASSIGNABLE');
    }
    return reservation;
  }

  async checkInReservation(
    input: CheckInReservationRepositoryInput,
  ): Promise<CheckInRepositoryResult> {
    return withLock(async () => {
      const data = (await readData()) as TablesData;
      const assignments = tableAssignments(data);
      const index = assignments.findIndex(
        (item) => item.reservationId === input.reservationId,
      );
      if (index < 0) throw new TableError('RESERVATION_NOT_ASSIGNED');
      const before = assignments[index];
      if (before.eventId !== input.eventId) throw new TableError('EVENT_MISMATCH');
      this.requireAssignableReservation(data, input.reservationId);
      if (before.checkedOutAt !== null) {
        throw new TableError('RESERVATION_ALREADY_CHECKED_OUT');
      }
      if (before.checkedInAt !== null) {
        return {
          assignment: this.readModel(data, before),
          alreadyCheckedIn: true,
        };
      }
      const actor = this.resolveActor(data, input.requestId);
      const updated: TableAssignmentRecord = {
        ...before,
        checkedInAt: new Date().toISOString(),
        checkedInByEmployeeId: actor.employeeId,
        checkedInByUserId: actor.userId ?? null,
      };
      assignments[index] = updated;
      this.pushAudit(data, actor, {
        entityType: 'table_assignment',
        entityId: updated.id,
        action: 'checkin_mesa_registrado',
        beforeState: before,
        afterState: updated,
        metadata: {
          eventId: updated.eventId,
          eventTableId: updated.eventTableId,
          reservationId: updated.reservationId,
        },
      });
      await writeData(data);
      return {
        assignment: this.readModel(data, updated),
        alreadyCheckedIn: false,
      };
    });
  }

  async checkOutReservation(
    input: CheckOutReservationRepositoryInput,
  ): Promise<CheckOutRepositoryResult> {
    return withLock(async () => {
      const data = (await readData()) as TablesData;
      const assignments = tableAssignments(data);
      const index = assignments.findIndex(
        (item) => item.reservationId === input.reservationId,
      );
      if (index < 0) throw new TableError('RESERVATION_NOT_ASSIGNED');
      const before = assignments[index];
      if (before.eventId !== input.eventId) throw new TableError('EVENT_MISMATCH');
      this.requireAssignableReservation(data, input.reservationId);
      if (before.checkedOutAt !== null) {
        return {
          assignment: this.readModel(data, before),
          alreadyCheckedOut: true,
        };
      }
      if (before.checkedInAt === null) {
        throw new TableError('CHECKOUT_REQUIRES_CHECK_IN');
      }
      const actor = this.resolveActor(data, input.requestId);
      const updated: TableAssignmentRecord = {
        ...before,
        checkedOutAt: new Date().toISOString(),
        checkedOutByEmployeeId: actor.employeeId,
        checkedOutByUserId: actor.userId ?? null,
      };
      assignments[index] = updated;
      this.pushAudit(data, actor, {
        entityType: 'table_assignment',
        entityId: updated.id,
        action: 'checkout_mesa_registrado',
        beforeState: before,
        afterState: updated,
        metadata: {
          eventId: updated.eventId,
          eventTableId: updated.eventTableId,
          reservationId: updated.reservationId,
        },
      });
      await writeData(data);
      return {
        assignment: this.readModel(data, updated),
        alreadyCheckedOut: false,
      };
    });
  }

  async reopenCheckout(
    input: ReopenCheckoutRepositoryInput,
  ): Promise<ReopenCheckoutRepositoryResult> {
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 5 || reason.length > 500) throw new TableError('INVALID_INPUT');
    return withLock(async () => {
      const data = (await readData()) as TablesData;
      const assignments = tableAssignments(data);
      const index = assignments.findIndex(
        (item) => item.reservationId === input.reservationId,
      );
      if (index < 0) throw new TableError('RESERVATION_NOT_ASSIGNED');
      const before = assignments[index];
      if (before.eventId !== input.eventId) throw new TableError('EVENT_MISMATCH');
      const reservation = this.requireAssignableReservation(data, input.reservationId);
      if (before.checkedOutAt === null) {
        throw new TableError('RESERVATION_NOT_CHECKED_OUT');
      }
      const table = this.findTable(data, before.eventTableId);
      if (table.eventId !== before.eventId) throw new TableError('EVENT_MISMATCH');
      const occupancy = this.occupancyFor(data, table.id, before.reservationId);
      if (occupancy + reservationPeople(reservation) > table.capacity) {
        throw new TableError('TABLE_CAPACITY_EXCEEDED');
      }
      const actor = this.resolveActor(data, input.requestId);
      const updated: TableAssignmentRecord = {
        ...before,
        checkedOutAt: null,
        checkedOutByEmployeeId: null,
        checkedOutByUserId: null,
      };
      assignments[index] = updated;
      this.pushAudit(data, actor, {
        entityType: 'table_assignment',
        entityId: updated.id,
        action: 'checkout_mesa_reaberto',
        beforeState: before,
        afterState: updated,
        metadata: {
          eventId: updated.eventId,
          eventTableId: updated.eventTableId,
          reservationId: updated.reservationId,
          reason,
        },
      });
      await writeData(data);
      return { assignment: this.readModel(data, updated) };
    });
  }
}
