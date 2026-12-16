/**
 * Repositório de leitura de Mesas para produção/MCP.
 *
 * Reutiliza as consultas e mapeadores de `SupabaseTablesRepository`, mas expõe
 * somente o contrato `TablesReadRepository` (sem métodos de escrita). Usa o
 * access token do usuário autenticado e a chave publishable; nunca service role.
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
import { mapTableUpstreamError, TableError } from '../application/tables/errors.ts';
import { EventReadError } from '../application/events/errors.ts';
import type { EventTableRecord } from '../domain/tables.ts';
import {
  getSupabasePublishableKey,
  getSupabaseUrl,
  SupabaseRest,
} from './rest.ts';
import {
  SupabaseTablesRepository,
  type TablesRestClient,
} from './tables-repository.ts';

type Row = Record<string, unknown>;

const encode = (value: string): string => encodeURIComponent(value);

export class SupabaseTablesReadRepository implements TablesReadRepository {
  private readonly rest: TablesRestClient;
  private readonly repository: SupabaseTablesRepository;

  constructor(rest: TablesRestClient) {
    this.rest = rest;
    this.repository = new SupabaseTablesRepository(rest);
  }

  private async assertEventExists(eventId: string): Promise<void> {
    try {
      const rows = await this.rest.select<Row>(
        'events',
        `select=id&id=eq.${encode(eventId)}&limit=1`,
      );
      if (rows.length === 0) throw new TableError('EVENT_NOT_FOUND');
    } catch (error) {
      throw mapTableUpstreamError(error);
    }
  }

  async listTables(query: TableListQuery): Promise<EventTableRecord[]> {
    await this.assertEventExists(query.eventId);
    return this.repository.listTables(query);
  }

  async getTableMap(query: TableMapQuery): Promise<TableMapReadModel> {
    await this.assertEventExists(query.eventId);
    return this.repository.getTableMap(query);
  }

  async listAssignments(query: AssignmentListQuery): Promise<TableAssignmentReadModel[]> {
    await this.assertEventExists(query.eventId);
    return this.repository.listAssignments(query);
  }

  private async assertReservationExists(reservationId: string): Promise<void> {
    try {
      const rows = await this.rest.select<Row>(
        'reservations',
        `select=id&id=eq.${encode(reservationId)}&limit=1`,
      );
      if (rows.length === 0) throw new TableError('RESERVATION_NOT_FOUND');
    } catch (error) {
      throw mapTableUpstreamError(error);
    }
  }

  async getReservationAssignment(
    query: ReservationAssignmentQuery,
  ): Promise<TableAssignmentReadModel | null> {
    await this.assertReservationExists(query.reservationId);
    return this.repository.getReservationAssignment(query);
  }
}

/**
 * Fábrica de produção. Exige token de usuário e chave publishable; nunca
 * consulta `SUPABASE_SERVICE_ROLE_KEY`.
 */
export function createSupabaseTablesReadRepository(
  accessToken: string,
): SupabaseTablesReadRepository {
  const token = accessToken.trim();
  if (!token) throw new EventReadError('AUTH_EXPIRED');
  const url = getSupabaseUrl();
  const apiKey = getSupabasePublishableKey();
  if (!url || !apiKey) {
    throw new EventReadError('AUTH_EXPIRED', 'Supabase Auth não configurado para leitura.');
  }
  return new SupabaseTablesReadRepository(
    new SupabaseRest({ url, apiKey, accessToken: token }),
  );
}
