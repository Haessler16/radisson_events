/**
 * Contrato do repositório de Mesas, independente de Supabase/SDK.
 *
 * Os repositórios devolvem registros de domínio e o vínculo mínimo da reserva
 * (sem telefone, notas ou dados financeiros). A ocupação é calculada pela
 * camada de domínio/serviço; o PostgreSQL valida a capacidade de forma
 * transacional na RPC.
 */
import type {
  EventTableRecord,
  TableAssignmentRecord,
  TableReservationOccupancy,
  TableType,
} from '../../domain/tables.ts';

export type TableListQuery = {
  eventId: string;
  includeInactive: boolean;
};

export type TableMapQuery = {
  eventId: string;
};

export type TableMapReadModel = {
  eventId: string;
  tables: EventTableRecord[];
  assignments: TableAssignmentReadModel[];
};

export type AssignmentListQuery = {
  eventId: string;
  tableId?: string;
  checkedIn?: boolean;
  limit?: number;
};

export type ReservationAssignmentQuery = {
  reservationId: string;
};

export type TableAssignmentReadModel = TableAssignmentRecord & {
  reservation: TableReservationOccupancy;
};

export type CreateTableRepositoryInput = {
  eventId: string;
  tableNumber: number;
  tableType: TableType;
  capacity: number;
  positionX: number;
  positionY: number;
  rotation: number;
  requestId: string | null;
};

export type CreateTablesBulkRepositoryInput = {
  eventId: string;
  tables: Array<{
    tableNumber: number;
    tableType: TableType;
    capacity: number;
    positionX: number;
    positionY: number;
    rotation: number;
  }>;
  requestId: string | null;
};

export type DeleteTablesRepositoryInput = {
  eventId: string;
  tableIds: string[];
  requestId: string | null;
};

export type UpdateTableRepositoryInput = {
  eventId: string;
  tableId: string;
  tableNumber: number;
  tableType: TableType;
  capacity: number;
  active: boolean;
  requestId: string | null;
};

export type SetTableActiveRepositoryInput = {
  eventId: string;
  tableId: string;
  active: boolean;
  requestId: string | null;
};

export type RenumberTablesRepositoryInput = {
  eventId: string;
  items: { tableId: string; tableNumber: number }[];
  requestId: string | null;
};

export type SaveLayoutRepositoryInput = {
  eventId: string;
  items: { tableId: string; positionX: number; positionY: number; rotation: number }[];
  requestId: string | null;
};

export type AssignReservationRepositoryInput = {
  reservationId: string;
  tableId: string;
  requestId: string | null;
};

export type AssignReservationRepositoryResult = {
  assignment: TableAssignmentReadModel;
  previousTableId: string | null;
};

export type UnassignReservationRepositoryInput = {
  reservationId: string;
  eventId: string;
  requestId: string | null;
};

export type CheckInReservationRepositoryInput = {
  reservationId: string;
  eventId: string;
  requestId: string | null;
};

export type CheckInRepositoryResult = {
  assignment: TableAssignmentReadModel;
  alreadyCheckedIn: boolean;
};

export type CheckOutReservationRepositoryInput = {
  reservationId: string;
  eventId: string;
  requestId: string | null;
};

export type CheckOutRepositoryResult = {
  assignment: TableAssignmentReadModel;
  alreadyCheckedOut: boolean;
};

export type ReopenCheckoutRepositoryInput = {
  reservationId: string;
  eventId: string;
  reason: string;
  requestId: string | null;
};

export type ReopenCheckoutRepositoryResult = {
  assignment: TableAssignmentReadModel;
};

/**
 * Contrato somente leitura para MCP e consultas operacionais.
 *
 * Não inclui nenhum método de escrita; o serviço de leitura recebe apenas
 * esta interface.
 */
export type TablesReadRepository = {
  listTables(query: TableListQuery): Promise<EventTableRecord[]>;
  getTableMap(query: TableMapQuery): Promise<TableMapReadModel>;
  listAssignments(query: AssignmentListQuery): Promise<TableAssignmentReadModel[]>;
  getReservationAssignment(
    query: ReservationAssignmentQuery,
  ): Promise<TableAssignmentReadModel | null>;
};

export type TablesRepository = TablesReadRepository & {
  createTable(input: CreateTableRepositoryInput): Promise<EventTableRecord>;
  createTablesBulk(input: CreateTablesBulkRepositoryInput): Promise<EventTableRecord[]>;
  deleteTables(input: DeleteTablesRepositoryInput): Promise<number>;
  updateTable(input: UpdateTableRepositoryInput): Promise<EventTableRecord>;
  setTableActive(input: SetTableActiveRepositoryInput): Promise<EventTableRecord>;
  renumberTables(input: RenumberTablesRepositoryInput): Promise<number>;
  saveLayout(input: SaveLayoutRepositoryInput): Promise<number>;
  assignReservation(
    input: AssignReservationRepositoryInput,
  ): Promise<AssignReservationRepositoryResult>;
  unassignReservation(
    input: UnassignReservationRepositoryInput,
  ): Promise<{ previousTableId: string }>;
  checkInReservation(input: CheckInReservationRepositoryInput): Promise<CheckInRepositoryResult>;
  checkOutReservation(input: CheckOutReservationRepositoryInput): Promise<CheckOutRepositoryResult>;
  reopenCheckout(input: ReopenCheckoutRepositoryInput): Promise<ReopenCheckoutRepositoryResult>;
};
