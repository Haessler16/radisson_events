/**
 * Serviço de aplicação somente leitura de Mesas (usado pelo MCP).
 *
 * Recebe apenas `TablesReadRepository` (sem métodos de escrita), valida o
 * Principal pela matriz central (`tables.view`), valida parâmetros com Zod,
 * reutiliza as regras de ocupação de `lib/domain/tables.ts` e devolve DTOs
 * seguros sem dados privados ou identificadores internos.
 */
import { z } from 'zod';
import { normalizePrincipal, principalHasPermission, type Principal } from '../access/principal.ts';
import { EventReadError } from '../events/errors.ts';
import {
  reservationPeople,
  tableArrivalStatus,
  tableOccupancy,
  type EventTableRecord,
  type TableReservationOccupancy,
} from '../../domain/tables.ts';
import { TableError } from './errors.ts';
import type {
  ReservationTableAssignmentReadDTO,
  TableAssignmentReadDTO,
  TableMapReadDTO,
  TableReadDTO,
} from './read-dto.ts';
import type {
  TableAssignmentReadModel,
  TablesReadRepository,
} from './ports.ts';
import {
  getReservationAssignmentInputSchema,
  getTableMapInputSchema,
  listTableAssignmentsInputSchema,
  listTablesInputSchema,
  parseInput,
} from './schemas.ts';

const DEFAULT_ASSIGNMENT_LIMIT = 50;

function mapReadError(error: unknown): EventReadError {
  if (error instanceof EventReadError) return error;
  if (error instanceof TableError) {
    switch (error.code) {
      case 'FORBIDDEN':
        return new EventReadError('FORBIDDEN');
      case 'INVALID_INPUT':
        return new EventReadError('INVALID_INPUT');
      case 'EVENT_NOT_FOUND':
      case 'TABLE_NOT_FOUND':
      case 'RESERVATION_NOT_FOUND':
        return new EventReadError('NOT_FOUND');
      default:
        return new EventReadError('UPSTREAM_UNAVAILABLE');
    }
  }
  return new EventReadError('UPSTREAM_UNAVAILABLE');
}

function parseReadInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  try {
    return parseInput(schema, input);
  } catch (error) {
    throw mapReadError(error);
  }
}

function assertCanReadTables(principal: Principal): Principal {
  const normalized = normalizePrincipal(principal);
  if (!normalized) {
    throw new EventReadError('FORBIDDEN', 'Identidade inválida.');
  }
  if (!principalHasPermission(normalized, 'tables.view')) {
    throw new EventReadError('FORBIDDEN');
  }
  return normalized;
}

function toTableReadDTO(
  table: EventTableRecord,
  assignments: readonly TableAssignmentReadModel[],
): TableReadDTO {
  const occupancy = tableOccupancy(table, assignments);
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
    occupancy: {
      assignedPeople: occupancy.assignedPeople,
      availableSeats: occupancy.availableSeats,
      status: occupancy.status,
    },
  };
}

function toAssignmentReadDTO(assignment: TableAssignmentReadModel): TableAssignmentReadDTO {
  const reservation: TableReservationOccupancy = assignment.reservation;
  return {
    reservationId: assignment.reservationId,
    tableId: assignment.eventTableId,
    eventId: assignment.eventId,
    assignedAt: assignment.assignedAt,
    checkedInAt: assignment.checkedInAt,
    checkedOutAt: assignment.checkedOutAt,
    arrivalStatus: tableArrivalStatus(assignment),
    reservation: {
      guestName: reservation.guestName,
      bookingCode: reservation.bookingCode,
      adults: reservation.adults,
      children: reservation.children,
      courtesy: reservation.courtesy,
      totalGuests: reservationPeople(reservation),
    },
  };
}

function compareTables(a: EventTableRecord, b: EventTableRecord): number {
  return a.tableNumber - b.tableNumber || a.id.localeCompare(b.id);
}

function compareAssignments(a: TableAssignmentReadModel, b: TableAssignmentReadModel): number {
  return a.assignedAt.localeCompare(b.assignedAt) || a.id.localeCompare(b.id);
}

export class TableReadService {
  private readonly repository: TablesReadRepository;
  private readonly principal: Principal;

  constructor(repository: TablesReadRepository, principal: Principal) {
    const normalized = normalizePrincipal(principal);
    if (!normalized) {
      throw new EventReadError('FORBIDDEN', 'Identidade inválida.');
    }
    this.repository = repository;
    this.principal = normalized;
  }

  async listTables(input: unknown = {}): Promise<TableReadDTO[]> {
    assertCanReadTables(this.principal);
    const parsed = parseReadInput(listTablesInputSchema, input) as {
      eventId: string;
      includeInactive?: boolean;
    };
    const includeInactive = parsed.includeInactive ?? false;
    try {
      const [tables, assignments] = await Promise.all([
        this.repository.listTables({ eventId: parsed.eventId, includeInactive }),
        this.repository.listAssignments({ eventId: parsed.eventId }),
      ]);
      return [...tables]
        .sort(compareTables)
        .map((table) => toTableReadDTO(table, assignments));
    } catch (error) {
      throw mapReadError(error);
    }
  }

  async getTableMap(input: unknown = {}): Promise<TableMapReadDTO> {
    assertCanReadTables(this.principal);
    const parsed = parseReadInput(getTableMapInputSchema, input) as { eventId: string };
    try {
      const map = await this.repository.getTableMap({ eventId: parsed.eventId });
      const tables = [...map.tables].sort(compareTables).map((table) => {
        const ownAssignments = map.assignments
          .filter((assignment) => assignment.eventTableId === table.id)
          .sort(compareAssignments)
          .map(toAssignmentReadDTO);
        return {
          ...toTableReadDTO(table, map.assignments),
          assignments: ownAssignments,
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
    } catch (error) {
      throw mapReadError(error);
    }
  }

  async listTableAssignments(input: unknown = {}): Promise<TableAssignmentReadDTO[]> {
    assertCanReadTables(this.principal);
    const parsed = parseReadInput(listTableAssignmentsInputSchema, input) as {
      eventId: string;
      tableId?: string;
      checkedIn?: boolean;
      limit?: number;
    };
    const limit = parsed.limit ?? DEFAULT_ASSIGNMENT_LIMIT;
    try {
      const assignments = await this.repository.listAssignments({
        eventId: parsed.eventId,
        tableId: parsed.tableId,
        checkedIn: parsed.checkedIn,
        limit,
      });
      return [...assignments]
        .sort(compareAssignments)
        .slice(0, limit)
        .map(toAssignmentReadDTO);
    } catch (error) {
      throw mapReadError(error);
    }
  }

  /** Alias compatível com o nome usado pelo TableService. */
  async listAssignments(input: unknown = {}): Promise<TableAssignmentReadDTO[]> {
    return this.listTableAssignments(input);
  }

  async getReservationTableAssignment(
    input: unknown = {},
  ): Promise<ReservationTableAssignmentReadDTO | null> {
    assertCanReadTables(this.principal);
    const parsed = parseReadInput(getReservationAssignmentInputSchema, input) as {
      reservationId: string;
    };
    try {
      const assignment = await this.repository.getReservationAssignment({
        reservationId: parsed.reservationId,
      });
      if (!assignment) return null;
      const map = await this.repository.getTableMap({ eventId: assignment.eventId });
      const table = map.tables.find((item) => item.id === assignment.eventTableId);
      if (!table) throw new TableError('TABLE_NOT_FOUND');
      return {
        assignment: toAssignmentReadDTO(assignment),
        table: toTableReadDTO(table, map.assignments),
      };
    } catch (error) {
      throw mapReadError(error);
    }
  }

  /** Alias compatível com o nome usado pelo TableService. */
  async getReservationAssignment(
    input: unknown = {},
  ): Promise<ReservationTableAssignmentReadDTO | null> {
    return this.getReservationTableAssignment(input);
  }
}
