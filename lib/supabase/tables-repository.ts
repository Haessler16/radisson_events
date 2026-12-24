/**
 * Repositório de Mesas para produção (Supabase/PostgREST).
 *
 * - Usa SOMENTE a sessão/token do usuário (`authenticated`); nunca service_role.
 * - Leitura respeita RLS (`public.can_manage_tables()`).
 * - Escritas transacionais acontecem exclusivamente via RPC SECURITY DEFINER.
 * - Consultas selecionam apenas colunas necessárias; reservas são buscadas por
 *   vínculo/filtro, nunca em massa.
 */
import {
  isTableType,
  type EventTableRecord,
  type TableAssignmentRecord,
  type TableReservationOccupancy,
  type TableType,
} from '../domain/tables.ts';
import { TableError, mapTableUpstreamError, tableErrorFromCode } from '../application/tables/errors.ts';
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
import { SupabaseRest, type SupabaseConfig } from './rest.ts';

type Row = Record<string, unknown>;

export type TablesRestClient = {
  select<T>(
    table: string,
    query?: string,
    options?: { quiet?: boolean },
  ): Promise<T[]>;
  rpc<T>(fn: string, args: Record<string, unknown>): Promise<T>;
};

const TABLE_COLUMNS =
  'id,event_id,table_number,table_type,capacity,position_x,position_y,rotation,active,created_at,updated_at';
const ASSIGNMENT_COLUMNS =
  'id,event_id,event_table_id,reservation_id,assigned_at,assigned_by_employee_id,assigned_by_user_id,checked_in_at,checked_in_by_employee_id,checked_in_by_user_id,checked_out_at,checked_out_by_employee_id,checked_out_by_user_id';
const RESERVATION_COLUMNS =
  'id,event_id,guest_name,booking_code,adults_count,children_count,courtesy_count,waitlist,canceled_at';

const IN_CHUNK_SIZE = 100;

const str = (value: unknown): string =>
  typeof value === 'string' ? value : value == null ? '' : String(value);
const nullableStr = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;
const num = (value: unknown): number =>
  typeof value === 'number' ? value : Number(value) || 0;
const bool = (value: unknown): boolean => value === true || value === 'true';

const encode = (value: string): string => encodeURIComponent(value);

function tableTypeOf(value: unknown): TableType {
  if (isTableType(value)) return value;
  throw new TableError('UPSTREAM_UNAVAILABLE');
}

function toEventTable(row: Row): EventTableRecord {
  return {
    id: str(row.id),
    eventId: str(row.event_id),
    tableNumber: num(row.table_number),
    tableType: tableTypeOf(row.table_type),
    capacity: num(row.capacity),
    positionX: num(row.position_x),
    positionY: num(row.position_y),
    rotation: num(row.rotation),
    active: bool(row.active),
    createdAt: str(row.created_at),
    updatedAt: str(row.updated_at),
  };
}

function toAssignment(row: Row): TableAssignmentRecord {
  return {
    id: str(row.id),
    eventId: str(row.event_id),
    eventTableId: str(row.event_table_id),
    reservationId: str(row.reservation_id),
    assignedAt: str(row.assigned_at),
    assignedByEmployeeId: nullableStr(row.assigned_by_employee_id),
    assignedByUserId: nullableStr(row.assigned_by_user_id),
    checkedInAt: nullableStr(row.checked_in_at),
    checkedInByEmployeeId: nullableStr(row.checked_in_by_employee_id),
    checkedInByUserId: nullableStr(row.checked_in_by_user_id),
    checkedOutAt: nullableStr(row.checked_out_at),
    checkedOutByEmployeeId: nullableStr(row.checked_out_by_employee_id),
    checkedOutByUserId: nullableStr(row.checked_out_by_user_id),
  };
}

function toReservationOccupancy(row: Row): TableReservationOccupancy {
  return {
    id: str(row.id),
    eventId: str(row.event_id),
    guestName: str(row.guest_name),
    bookingCode: str(row.booking_code),
    adults: num(row.adults_count),
    children: num(row.children_count),
    courtesy: num(row.courtesy_count),
    waitlist: bool(row.waitlist),
    canceledAt: nullableStr(row.canceled_at),
  };
}

export class SupabaseTablesRepository implements TablesRepository {
  private readonly rest: TablesRestClient;

  constructor(rest: TablesRestClient) {
    this.rest = rest;
  }

  private async withMappedErrors<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw mapTableUpstreamError(error);
    }
  }

  private async callRpc(
    fn: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    try {
      const result = await this.rest.rpc<Record<string, unknown>>(fn, args);
      if (!result || typeof result !== 'object' || Array.isArray(result)) {
        throw new TableError('UPSTREAM_UNAVAILABLE');
      }
      if (result.ok === false) {
        throw tableErrorFromCode(typeof result.code === 'string' ? result.code : '');
      }
      if (result.ok !== true) {
        throw new TableError('UPSTREAM_UNAVAILABLE');
      }
      return result;
    } catch (error) {
      throw mapTableUpstreamError(error);
    }
  }

  private async fetchReservations(ids: string[]): Promise<Map<string, TableReservationOccupancy>> {
    const map = new Map<string, TableReservationOccupancy>();
    const unique = [...new Set(ids)];
    for (let index = 0; index < unique.length; index += IN_CHUNK_SIZE) {
      const chunk = unique.slice(index, index + IN_CHUNK_SIZE);
      if (chunk.length === 0) continue;
      const query = `select=${RESERVATION_COLUMNS}&id=in.(${chunk.map(encode).join(',')})`;
      const rows = await this.rest.select<Row>('reservations', query);
      for (const row of rows) {
        const reservation = toReservationOccupancy(row);
        map.set(reservation.id, reservation);
      }
    }
    return map;
  }

  private async mapAssignmentRows(rows: Row[]): Promise<TableAssignmentReadModel[]> {
    if (rows.length === 0) return [];
    const reservations = await this.fetchReservations(rows.map((row) => str(row.reservation_id)));
    return rows.map((row) => {
      const assignment = toAssignment(row);
      const reservation = reservations.get(assignment.reservationId);
      if (!reservation) throw new TableError('RESERVATION_NOT_FOUND');
      return { ...assignment, reservation };
    });
  }

  private assertEvent(table: EventTableRecord, expectedEventId: string): EventTableRecord {
    if (table.eventId !== expectedEventId) throw new TableError('EVENT_MISMATCH');
    return table;
  }

  async listTables(query: TableListQuery): Promise<EventTableRecord[]> {
    return this.withMappedErrors(async () => {
      const parts = [
        `select=${TABLE_COLUMNS}`,
        `event_id=eq.${encode(query.eventId)}`,
        'order=table_number.asc,id.asc',
      ];
      if (!query.includeInactive) parts.push('active=eq.true');
      const rows = await this.rest.select<Row>('event_tables', parts.join('&'));
      return rows.map(toEventTable);
    });
  }

  async getTableMap(query: TableMapQuery): Promise<TableMapReadModel> {
    return this.withMappedErrors(async () => {
      const [tableRows, assignmentRows] = await Promise.all([
        this.rest.select<Row>(
          'event_tables',
          `select=${TABLE_COLUMNS}&event_id=eq.${encode(query.eventId)}&order=table_number.asc,id.asc`,
        ),
        this.rest.select<Row>(
          'table_assignments',
          `select=${ASSIGNMENT_COLUMNS}&event_id=eq.${encode(query.eventId)}&order=assigned_at.asc,id.asc`,
        ),
      ]);
      const assignments = await this.mapAssignmentRows(assignmentRows);
      return {
        eventId: query.eventId,
        tables: tableRows.map(toEventTable),
        assignments,
      };
    });
  }

  async listAssignments(query: AssignmentListQuery): Promise<TableAssignmentReadModel[]> {
    return this.withMappedErrors(async () => {
      const parts = [
        `select=${ASSIGNMENT_COLUMNS}`,
        `event_id=eq.${encode(query.eventId)}`,
        'order=assigned_at.asc,id.asc',
      ];
      if (query.tableId) parts.push(`event_table_id=eq.${encode(query.tableId)}`);
      if (query.checkedIn === true) parts.push('checked_in_at=not.is.null');
      if (query.checkedIn === false) parts.push('checked_in_at=is.null');
      if (query.limit !== undefined) parts.push(`limit=${query.limit}`);
      const rows = await this.rest.select<Row>('table_assignments', parts.join('&'));
      return this.mapAssignmentRows(rows);
    });
  }

  async getReservationAssignment(
    query: ReservationAssignmentQuery,
  ): Promise<TableAssignmentReadModel | null> {
    return this.withMappedErrors(async () => {
      const rows = await this.rest.select<Row>(
        'table_assignments',
        `select=${ASSIGNMENT_COLUMNS}&reservation_id=eq.${encode(query.reservationId)}&limit=1`,
      );
      if (rows.length === 0) return null;
      const mapped = await this.mapAssignmentRows(rows);
      return mapped[0] ?? null;
    });
  }

  async createTable(input: CreateTableRepositoryInput): Promise<EventTableRecord> {
    const result = await this.callRpc('create_event_table', {
      p_event_id: input.eventId,
      p_table_number: input.tableNumber,
      p_table_type: input.tableType,
      p_capacity: input.capacity,
      p_position_x: input.positionX,
      p_position_y: input.positionY,
      p_rotation: input.rotation,
      p_request_id: input.requestId,
    });
    return this.assertEvent(this.parseTableResult(result), input.eventId);
  }

  async createTablesBulk(input: CreateTablesBulkRepositoryInput): Promise<EventTableRecord[]> {
    const result = await this.callRpc('create_event_tables_bulk', {
      p_event_id: input.eventId,
      p_tables: input.tables,
      p_request_id: input.requestId,
    });
    return this.parseTablesResult(result, input.eventId);
  }

  async deleteTables(input: DeleteTablesRepositoryInput): Promise<number> {
    const result = await this.callRpc('delete_event_tables', {
      p_event_id: input.eventId,
      p_table_ids: input.tableIds,
      p_request_id: input.requestId,
    });
    return this.parseDeletedCount(result);
  }

  async updateTable(input: UpdateTableRepositoryInput): Promise<EventTableRecord> {
    const result = await this.callRpc('update_event_table', {
      p_event_id: input.eventId,
      p_event_table_id: input.tableId,
      p_table_number: input.tableNumber,
      p_table_type: input.tableType,
      p_capacity: input.capacity,
      p_active: input.active,
      p_request_id: input.requestId,
    });
    return this.assertEvent(this.parseTableResult(result), input.eventId);
  }

  async setTableActive(input: SetTableActiveRepositoryInput): Promise<EventTableRecord> {
    const result = await this.callRpc('set_event_table_active', {
      p_event_id: input.eventId,
      p_event_table_id: input.tableId,
      p_active: input.active,
      p_request_id: input.requestId,
    });
    return this.assertEvent(this.parseTableResult(result), input.eventId);
  }

  async renumberTables(input: RenumberTablesRepositoryInput): Promise<number> {
    const result = await this.callRpc('renumber_event_tables', {
      p_event_id: input.eventId,
      p_items: input.items,
      p_request_id: input.requestId,
    });
    return this.parseCount(result);
  }

  async saveLayout(input: SaveLayoutRepositoryInput): Promise<number> {
    const result = await this.callRpc('save_event_tables_layout', {
      p_event_id: input.eventId,
      p_items: input.items,
      p_request_id: input.requestId,
    });
    return this.parseCount(result);
  }

  async assignReservation(
    input: AssignReservationRepositoryInput,
  ): Promise<AssignReservationRepositoryResult> {
    const result = await this.callRpc('assign_reservation_to_table', {
      p_reservation_id: input.reservationId,
      p_event_table_id: input.tableId,
      p_request_id: input.requestId,
    });
    const assignment = await this.parseAssignmentResult(result);
    const previousTableId =
      typeof result.previousTableId === 'string' && result.previousTableId.length > 0
        ? result.previousTableId
        : null;
    return { assignment, previousTableId };
  }

  async unassignReservation(
    input: UnassignReservationRepositoryInput,
  ): Promise<{ previousTableId: string }> {
    const result = await this.callRpc('unassign_reservation_from_table', {
      p_reservation_id: input.reservationId,
      p_event_id: input.eventId,
      p_request_id: input.requestId,
    });
    if (typeof result.previousTableId !== 'string') {
      throw new TableError('UPSTREAM_UNAVAILABLE');
    }
    return { previousTableId: result.previousTableId };
  }

  async checkInReservation(
    input: CheckInReservationRepositoryInput,
  ): Promise<CheckInRepositoryResult> {
    const result = await this.callRpc('check_in_table_reservation', {
      p_reservation_id: input.reservationId,
      p_event_id: input.eventId,
      p_request_id: input.requestId,
    });
    const assignment = await this.parseAssignmentResult(result);
    return { assignment, alreadyCheckedIn: result.alreadyCheckedIn === true };
  }

  async checkOutReservation(
    input: CheckOutReservationRepositoryInput,
  ): Promise<CheckOutRepositoryResult> {
    const result = await this.callRpc('check_out_table_reservation', {
      p_reservation_id: input.reservationId,
      p_event_id: input.eventId,
      p_request_id: input.requestId,
    });
    const assignment = await this.parseAssignmentResult(result);
    return { assignment, alreadyCheckedOut: result.alreadyCheckedOut === true };
  }

  async reopenCheckout(
    input: ReopenCheckoutRepositoryInput,
  ): Promise<ReopenCheckoutRepositoryResult> {
    const result = await this.callRpc('reopen_table_reservation_checkout', {
      p_reservation_id: input.reservationId,
      p_event_id: input.eventId,
      p_reason: input.reason,
      p_request_id: input.requestId,
    });
    const assignment = await this.parseAssignmentResult(result);
    return { assignment };
  }

  private parseTableResult(result: Record<string, unknown>): EventTableRecord {
    const table = result.table;
    if (!table || typeof table !== 'object' || Array.isArray(table)) {
      throw new TableError('UPSTREAM_UNAVAILABLE');
    }
    return toEventTable(table as Row);
  }

  private parseCount(result: Record<string, unknown>): number {
    const value = typeof result.updatedCount === 'number' ? result.updatedCount : Number(result.updatedCount);
    if (!Number.isInteger(value) || value < 0) throw new TableError('UPSTREAM_UNAVAILABLE');
    return value;
  }

  private parseTablesResult(
    result: Record<string, unknown>,
    eventId: string,
  ): EventTableRecord[] {
    if (!Array.isArray(result.tables)) throw new TableError('UPSTREAM_UNAVAILABLE');
    const tables = result.tables.map((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new TableError('UPSTREAM_UNAVAILABLE');
      }
      return this.assertEvent(toEventTable(row as Row), eventId);
    });
    const createdValue =
      typeof result.createdCount === 'number'
        ? result.createdCount
        : Number(result.createdCount);
    if (
      !Number.isInteger(createdValue) ||
      createdValue < 0 ||
      createdValue !== tables.length
    ) {
      throw new TableError('UPSTREAM_UNAVAILABLE');
    }
    return tables;
  }

  private parseDeletedCount(result: Record<string, unknown>): number {
    const value =
      typeof result.deletedCount === 'number' ? result.deletedCount : Number(result.deletedCount);
    if (!Number.isInteger(value) || value < 0) throw new TableError('UPSTREAM_UNAVAILABLE');
    return value;
  }

  private async parseAssignmentResult(
    result: Record<string, unknown>,
  ): Promise<TableAssignmentReadModel> {
    const assignmentRow = result.assignment;
    const reservationRow = result.reservation;
    if (
      !assignmentRow ||
      typeof assignmentRow !== 'object' ||
      Array.isArray(assignmentRow) ||
      !reservationRow ||
      typeof reservationRow !== 'object' ||
      Array.isArray(reservationRow)
    ) {
      throw new TableError('UPSTREAM_UNAVAILABLE');
    }
    const assignment = toAssignment(assignmentRow as Row);
    return { ...assignment, reservation: toReservationOccupancy(reservationRow as Row) };
  }
}

/**
 * Cria o repositório com a sessão do usuário. A config deve vir de
 * `getRequestSession` (accessToken do usuário) e da chave publishable; nunca
 * da service role.
 */
export function createSupabaseTablesRepository(
  config: SupabaseConfig,
): SupabaseTablesRepository {
  return new SupabaseTablesRepository(new SupabaseRest(config));
}
