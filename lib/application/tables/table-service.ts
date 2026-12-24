/**
 * Serviço de aplicação de Mesas.
 *
 * Autoriza pela matriz central (`lib/security/permissions.ts`), valida entrada
 * com Zod, delega a persistência ao port e deriva ocupação/estado pela única
 * regra de domínio (`lib/domain/tables.ts`). A validação transacional de
 * capacidade continua no PostgreSQL.
 */
import { randomUUID } from 'node:crypto';
import {
  normalizePrincipal,
  principalHasPermission,
  type Principal,
} from '../access/principal.ts';
import {
  isReservationAssignable,
  reservationPeople,
  tableArrivalStatus,
  tableOccupancy,
  type EventTableRecord,
  type TableReservationOccupancy,
} from '../../domain/tables.ts';
import type {
  AssignReservationResultDTO,
  CheckInReservationResultDTO,
  CheckOutReservationResultDTO,
  ReopenCheckoutResultDTO,
  TableAssignmentDTO,
  TableDTO,
  TableDeleteResultDTO,
  TableMapDTO,
  TableMutationCountDTO,
  TableReservationDTO,
  UnassignReservationResultDTO,
} from './dto.ts';
import { TableError } from './errors.ts';
import type { TableAssignmentReadModel, TablesRepository } from './ports.ts';
import {
  assignReservationInputSchema,
  checkInReservationInputSchema,
  checkOutReservationInputSchema,
  createTableInputSchema,
  createTablesBulkInputSchema,
  deleteTablesInputSchema,
  getReservationAssignmentInputSchema,
  getTableMapInputSchema,
  listAssignmentsInputSchema,
  listTablesInputSchema,
  parseInput,
  reopenCheckoutInputSchema,
  renumberTablesInputSchema,
  saveLayoutInputSchema,
  setTableActiveInputSchema,
  unassignReservationInputSchema,
  updateTableInputSchema,
} from './schemas.ts';

function assertValidPrincipal(principal: Principal): Principal {
  const normalized = normalizePrincipal(principal);
  if (!normalized) {
    throw new TableError('FORBIDDEN', 'Identidade inválida.');
  }
  return normalized;
}

export function assertCanViewTables(principal: Principal): Principal {
  const valid = assertValidPrincipal(principal);
  if (!principalHasPermission(valid, 'tables.view')) {
    throw new TableError('FORBIDDEN');
  }
  return valid;
}

export function assertCanManageTables(principal: Principal): Principal {
  const valid = assertValidPrincipal(principal);
  if (!principalHasPermission(valid, 'tables.manage')) {
    throw new TableError('FORBIDDEN');
  }
  return valid;
}

function toReservationDTO(reservation: TableReservationOccupancy): TableReservationDTO {
  return {
    id: reservation.id,
    eventId: reservation.eventId,
    guestName: reservation.guestName,
    bookingCode: reservation.bookingCode,
    adults: reservation.adults,
    children: reservation.children,
    courtesy: reservation.courtesy,
    totalGuests: reservationPeople(reservation),
    waitlist: reservation.waitlist,
    canceledAt: reservation.canceledAt,
    assignable: isReservationAssignable(reservation),
  };
}

function toAssignmentDTO(assignment: TableAssignmentReadModel): TableAssignmentDTO {
  return {
    id: assignment.id,
    eventId: assignment.eventId,
    tableId: assignment.eventTableId,
    reservationId: assignment.reservationId,
    assignedAt: assignment.assignedAt,
    assignedByEmployeeId: assignment.assignedByEmployeeId,
    assignedByUserId: assignment.assignedByUserId,
    checkedInAt: assignment.checkedInAt,
    checkedInByEmployeeId: assignment.checkedInByEmployeeId,
    checkedInByUserId: assignment.checkedInByUserId,
    checkedOutAt: assignment.checkedOutAt,
    checkedOutByEmployeeId: assignment.checkedOutByEmployeeId,
    checkedOutByUserId: assignment.checkedOutByUserId,
    arrivalStatus: tableArrivalStatus(assignment),
    reservation: toReservationDTO(assignment.reservation),
  };
}

function toTableDTO(
  table: EventTableRecord,
  assignments: readonly TableAssignmentReadModel[],
): TableDTO {
  return {
    id: table.id,
    eventId: table.eventId,
    tableNumber: table.tableNumber,
    tableType: table.tableType,
    capacity: table.capacity,
    positionX: table.positionX,
    positionY: table.positionY,
    rotation: table.rotation,
    active: table.active,
    occupancy: tableOccupancy(table, assignments),
    createdAt: table.createdAt,
    updatedAt: table.updatedAt,
  };
}

function resolveRequestId(requestId: string | undefined): string {
  return requestId ?? randomUUID();
}

export class TableService {
  private readonly repository: TablesRepository;
  private readonly principal: Principal;

  constructor(repository: TablesRepository, principal: Principal) {
    this.repository = repository;
    this.principal = assertValidPrincipal(principal);
  }

  async listTables(input: unknown = {}): Promise<TableDTO[]> {
    assertCanViewTables(this.principal);
    const parsed = parseInput(listTablesInputSchema, input);
    const includeInactive = parsed.includeInactive ?? true;
    const [tables, assignments] = await Promise.all([
      this.repository.listTables({ eventId: parsed.eventId, includeInactive }),
      this.repository.listAssignments({ eventId: parsed.eventId }),
    ]);
    return tables.map((table) => toTableDTO(table, assignments));
  }

  async getTableMap(input: unknown): Promise<TableMapDTO> {
    assertCanViewTables(this.principal);
    const parsed = parseInput(getTableMapInputSchema, input);
    const map = await this.repository.getTableMap({ eventId: parsed.eventId });
    const tables = map.tables.map((table) => {
      const ownAssignments = map.assignments.filter(
        (assignment) => assignment.eventTableId === table.id,
      );
      return {
        ...toTableDTO(table, map.assignments),
        assignments: ownAssignments.map(toAssignmentDTO),
      };
    });
    const activeTables = tables.filter((table) => table.active);
    return {
      eventId: map.eventId,
      tables,
      summary: {
        tableCount: tables.length,
        activeTableCount: activeTables.length,
        totalCapacity: activeTables.reduce((total, table) => total + table.capacity, 0),
        assignedPeople: activeTables.reduce(
          (total, table) => total + table.occupancy.assignedPeople,
          0,
        ),
        availableSeats: activeTables.reduce(
          (total, table) => total + table.occupancy.availableSeats,
          0,
        ),
      },
    };
  }

  async listAssignments(input: unknown): Promise<TableAssignmentDTO[]> {
    assertCanViewTables(this.principal);
    const parsed = parseInput(listAssignmentsInputSchema, input);
    const assignments = await this.repository.listAssignments({
      eventId: parsed.eventId,
      tableId: parsed.tableId,
      checkedIn: parsed.checkedIn,
      limit: parsed.limit,
    });
    return assignments.map(toAssignmentDTO);
  }

  async getReservationAssignment(input: unknown): Promise<TableAssignmentDTO | null> {
    assertCanViewTables(this.principal);
    const parsed = parseInput(getReservationAssignmentInputSchema, input);
    const assignment = await this.repository.getReservationAssignment({
      reservationId: parsed.reservationId,
    });
    return assignment ? toAssignmentDTO(assignment) : null;
  }

  async createTable(input: unknown): Promise<TableDTO> {
    assertCanManageTables(this.principal);
    const parsed = parseInput(createTableInputSchema, input);
    const table = await this.repository.createTable({
      eventId: parsed.eventId,
      tableNumber: parsed.tableNumber,
      tableType: parsed.tableType,
      capacity: parsed.capacity,
      positionX: parsed.positionX,
      positionY: parsed.positionY,
      rotation: parsed.rotation,
      requestId: resolveRequestId(parsed.requestId),
    });
    return toTableDTO(table, []);
  }

  async createTablesBulk(input: unknown): Promise<TableDTO[]> {
    assertCanManageTables(this.principal);
    const parsed = parseInput(createTablesBulkInputSchema, input);
    const created = await this.repository.createTablesBulk({
      eventId: parsed.eventId,
      tables: parsed.tables,
      requestId: resolveRequestId(parsed.requestId),
    });
    return created.map((table) => toTableDTO(table, []));
  }

  async deleteTables(input: unknown): Promise<TableDeleteResultDTO> {
    assertCanManageTables(this.principal);
    const parsed = parseInput(deleteTablesInputSchema, input);
    const deletedCount = await this.repository.deleteTables({
      eventId: parsed.eventId,
      tableIds: parsed.tableIds,
      requestId: resolveRequestId(parsed.requestId),
    });
    return { eventId: parsed.eventId, deletedCount };
  }

  async updateTable(input: unknown): Promise<TableDTO> {
    assertCanManageTables(this.principal);
    const parsed = parseInput(updateTableInputSchema, input);
    const table = await this.repository.updateTable({
      eventId: parsed.eventId,
      tableId: parsed.tableId,
      tableNumber: parsed.tableNumber,
      tableType: parsed.tableType,
      capacity: parsed.capacity,
      active: parsed.active,
      requestId: resolveRequestId(parsed.requestId),
    });
    const assignments = await this.repository.listAssignments({ eventId: parsed.eventId });
    return toTableDTO(table, assignments);
  }

  async setTableActive(input: unknown): Promise<TableDTO> {
    assertCanManageTables(this.principal);
    const parsed = parseInput(setTableActiveInputSchema, input);
    const table = await this.repository.setTableActive({
      eventId: parsed.eventId,
      tableId: parsed.tableId,
      active: parsed.active,
      requestId: resolveRequestId(parsed.requestId),
    });
    const assignments = await this.repository.listAssignments({ eventId: parsed.eventId });
    return toTableDTO(table, assignments);
  }

  async renumberTables(input: unknown): Promise<TableMutationCountDTO> {
    assertCanManageTables(this.principal);
    const parsed = parseInput(renumberTablesInputSchema, input);
    const updatedCount = await this.repository.renumberTables({
      eventId: parsed.eventId,
      items: parsed.items,
      requestId: resolveRequestId(parsed.requestId),
    });
    return { eventId: parsed.eventId, updatedCount };
  }

  async saveLayout(input: unknown): Promise<TableMutationCountDTO> {
    assertCanManageTables(this.principal);
    const parsed = parseInput(saveLayoutInputSchema, input);
    const updatedCount = await this.repository.saveLayout({
      eventId: parsed.eventId,
      items: parsed.items,
      requestId: resolveRequestId(parsed.requestId),
    });
    return { eventId: parsed.eventId, updatedCount };
  }

  async assignReservation(input: unknown): Promise<AssignReservationResultDTO> {
    assertCanManageTables(this.principal);
    const parsed = parseInput(assignReservationInputSchema, input);
    const result = await this.repository.assignReservation({
      reservationId: parsed.reservationId,
      tableId: parsed.tableId,
      requestId: resolveRequestId(parsed.requestId),
    });
    const map = await this.repository.getTableMap({ eventId: result.assignment.eventId });
    const tableRecord = map.tables.find((table) => table.id === result.assignment.eventTableId);
    if (!tableRecord) throw new TableError('TABLE_NOT_FOUND');
    return {
      assignment: toAssignmentDTO(result.assignment),
      table: toTableDTO(tableRecord, map.assignments),
      previousTableId: result.previousTableId,
    };
  }

  async unassignReservation(input: unknown): Promise<UnassignReservationResultDTO> {
    assertCanManageTables(this.principal);
    const parsed = parseInput(unassignReservationInputSchema, input);
    const result = await this.repository.unassignReservation({
      reservationId: parsed.reservationId,
      eventId: parsed.eventId,
      requestId: resolveRequestId(parsed.requestId),
    });
    return {
      reservationId: parsed.reservationId,
      eventId: parsed.eventId,
      previousTableId: result.previousTableId,
      removed: true,
    };
  }

  async checkInReservation(input: unknown): Promise<CheckInReservationResultDTO> {
    assertCanManageTables(this.principal);
    const parsed = parseInput(checkInReservationInputSchema, input);
    const result = await this.repository.checkInReservation({
      reservationId: parsed.reservationId,
      eventId: parsed.eventId,
      requestId: resolveRequestId(parsed.requestId),
    });
    return {
      assignment: toAssignmentDTO(result.assignment),
      alreadyCheckedIn: result.alreadyCheckedIn,
    };
  }

  async checkOutReservation(input: unknown): Promise<CheckOutReservationResultDTO> {
    assertCanManageTables(this.principal);
    const parsed = parseInput(checkOutReservationInputSchema, input);
    const result = await this.repository.checkOutReservation({
      reservationId: parsed.reservationId,
      eventId: parsed.eventId,
      requestId: resolveRequestId(parsed.requestId),
    });
    return {
      assignment: toAssignmentDTO(result.assignment),
      alreadyCheckedOut: result.alreadyCheckedOut,
    };
  }

  async reopenCheckout(input: unknown): Promise<ReopenCheckoutResultDTO> {
    assertCanManageTables(this.principal);
    const parsed = parseInput(reopenCheckoutInputSchema, input);
    const result = await this.repository.reopenCheckout({
      reservationId: parsed.reservationId,
      eventId: parsed.eventId,
      reason: parsed.reason,
      requestId: resolveRequestId(parsed.requestId),
    });
    return {
      assignment: toAssignmentDTO(result.assignment),
      reopened: true,
    };
  }
}
