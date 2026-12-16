/**
 * Adaptador somente leitura para desenvolvimento/testes sobre o repositório
 * JSON de Mesas. Expõe apenas as quatro consultas do contrato MCP; não usa o
 * snapshot geral nem adiciona mesas/atribuições ao DataSnapshot.
 */
import type {
  AssignmentListQuery,
  ReservationAssignmentQuery,
  TableAssignmentReadModel,
  TableListQuery,
  TableMapQuery,
  TableMapReadModel,
  TablesReadRepository,
} from '../application/tables/ports.ts';
import type { EventTableRecord } from '../domain/tables.ts';
import { JsonTablesRepository } from './json-tables-repository.ts';

export class JsonTablesReadRepository implements TablesReadRepository {
  private readonly repository: JsonTablesRepository;

  constructor(repository: JsonTablesRepository = new JsonTablesRepository()) {
    this.repository = repository;
  }

  listTables(query: TableListQuery): Promise<EventTableRecord[]> {
    return this.repository.listTables(query);
  }

  getTableMap(query: TableMapQuery): Promise<TableMapReadModel> {
    return this.repository.getTableMap(query);
  }

  listAssignments(query: AssignmentListQuery): Promise<TableAssignmentReadModel[]> {
    return this.repository.listAssignments(query);
  }

  getReservationAssignment(
    query: ReservationAssignmentQuery,
  ): Promise<TableAssignmentReadModel | null> {
    return this.repository.getReservationAssignment(query);
  }
}
