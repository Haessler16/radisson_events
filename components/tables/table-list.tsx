'use client';

import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Eye,
  Pencil,
  Power,
} from 'lucide-react';
import type { TableMapTableDTO } from '@/lib/application/tables/dto';
import {
  TABLE_TYPE_LABELS,
  type TableSortDirection,
  type TableSortKey,
} from '@/lib/ui/table-view-model';
import { TableStatusBadge } from './table-status';

function SortHeader({
  label,
  column,
  activeKey,
  direction,
  onSort,
}: {
  label: string;
  column: TableSortKey;
  activeKey: TableSortKey;
  direction: TableSortDirection;
  onSort: (key: TableSortKey) => void;
}) {
  const active = activeKey === column;
  return (
    <th aria-sort={active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        className="inline-flex min-h-11 items-center gap-1 text-[10px] font-bold uppercase tracking-[0.1em] text-muted hover:text-ink"
        onClick={() => onSort(column)}
      >
        {label}
        {active &&
          (direction === 'asc' ? (
            <ArrowUp size={11} aria-hidden />
          ) : (
            <ArrowDown size={11} aria-hidden />
          ))}
      </button>
    </th>
  );
}

function toggleTitle(table: TableMapTableDTO, occupied: boolean): string {
  if (!table.active) return 'Reativar mesa';
  if (occupied) return 'Não é possível desativar: há reservas atribuídas à mesa.';
  return 'Desativar mesa';
}

export function TableList({
  tables,
  selectedTableId,
  canManage,
  sortKey,
  sortDirection,
  onSort,
  onSelect,
  onEdit,
  onToggleActive,
}: {
  tables: TableMapTableDTO[];
  selectedTableId: string | null;
  canManage: boolean;
  sortKey: TableSortKey;
  sortDirection: TableSortDirection;
  onSort: (key: TableSortKey) => void;
  onSelect: (tableId: string) => void;
  onEdit: (table: TableMapTableDTO) => void;
  onToggleActive: (table: TableMapTableDTO) => void;
}) {
  return (
    <>
      {/* Telefones: cartões compactos, sem rolagem horizontal. */}
      <ul className="space-y-2 p-3 md:hidden" aria-label="Lista de mesas">
        {tables.map((table) => {
          const occupied =
            table.assignments.length > 0 || table.occupancy.assignedPeople > 0;
          const selected = selectedTableId === table.id;
          return (
            <li
              key={table.id}
              className={`rounded-xl border bg-surface ${
                selected ? 'border-gold ring-1 ring-gold' : 'border-line'
              }`}
            >
              <button
                type="button"
                className="flex min-h-[44px] w-full items-start gap-3 rounded-t-xl p-3 text-left transition hover:bg-surface-raised active:bg-surface-soft"
                onClick={() => onSelect(table.id)}
                aria-pressed={selected}
                aria-label={`Abrir detalhes da mesa ${table.tableNumber}`}
              >
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-ink-soft">
                      Mesa {table.tableNumber}
                    </span>
                    <TableStatusBadge
                      status={table.occupancy.status}
                      active={table.active}
                    />
                  </div>
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                    <div>
                      <dt className="text-muted">Tipo</dt>
                      <dd className="font-semibold text-ink-soft">
                        {TABLE_TYPE_LABELS[table.tableType]}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">Capacidade</dt>
                      <dd className="font-semibold text-ink-soft">{table.capacity}</dd>
                    </div>
                    <div>
                      <dt className="text-muted">Ocupação atual</dt>
                      <dd className="font-semibold text-ink-soft">
                        {table.occupancy.assignedPeople}/{table.capacity}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">Lugares disponíveis</dt>
                      <dd className="font-semibold text-ink-soft">
                        {table.occupancy.availableSeats}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted">Reservas</dt>
                      <dd className="font-semibold text-ink-soft">
                        {table.assignments.length}
                      </dd>
                    </div>
                  </dl>
                </div>
                <ChevronRight size={16} className="mt-0.5 shrink-0 text-faint" aria-hidden />
              </button>
              {canManage && (
                <div className="flex gap-2 border-t border-line p-2">
                  <button
                    type="button"
                    className="btn-quiet flex min-h-11 flex-1 items-center justify-center gap-1.5 text-xs"
                    onClick={() => onEdit(table)}
                    aria-label={`Editar mesa ${table.tableNumber}`}
                  >
                    <Pencil size={14} aria-hidden /> Editar
                  </button>
                  <button
                    type="button"
                    className={`btn-quiet flex min-h-11 flex-1 items-center justify-center gap-1.5 text-xs ${
                      table.active && !occupied ? 'text-rose-700' : ''
                    }`}
                    onClick={() => onToggleActive(table)}
                    disabled={table.active && occupied}
                    title={toggleTitle(table, occupied)}
                    aria-label={
                      table.active
                        ? `Desativar mesa ${table.tableNumber}`
                        : `Reativar mesa ${table.tableNumber}`
                    }
                  >
                    <Power size={14} aria-hidden />{' '}
                    {table.active ? 'Desativar' : 'Reativar'}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {/* Tablet/escritório: tabela original, com uma única ação de detalhes. */}
      <div className="table-wrap hidden md:block">
        <table className="min-w-[680px]">
          <thead>
            <tr>
              <SortHeader
                label="Mesa"
                column="number"
                activeKey={sortKey}
                direction={sortDirection}
                onSort={onSort}
              />
              <th>Tipo</th>
              <SortHeader
                label="Capacidade"
                column="capacity"
                activeKey={sortKey}
                direction={sortDirection}
                onSort={onSort}
              />
              <SortHeader
                label="Ocupação"
                column="occupancy"
                activeKey={sortKey}
                direction={sortDirection}
                onSort={onSort}
              />
              <th>Disponíveis</th>
              <th>Reservas</th>
              <th>Estado</th>
              <th aria-label="Ações">Ações</th>
            </tr>
          </thead>
          <tbody>
            {tables.map((table) => {
              const occupied =
                table.assignments.length > 0 || table.occupancy.assignedPeople > 0;
              const selected = selectedTableId === table.id;
              return (
                <tr
                  key={table.id}
                  className={`hover:bg-surface-raised ${selected ? 'bg-surface-soft' : ''}`}
                >
                  <td>
                    <span className="font-semibold text-ink-soft">
                      Mesa {table.tableNumber}
                    </span>
                  </td>
                  <td>{TABLE_TYPE_LABELS[table.tableType]}</td>
                  <td>{table.capacity}</td>
                  <td className="whitespace-nowrap font-semibold">
                    {table.occupancy.assignedPeople}/{table.capacity}
                  </td>
                  <td className="whitespace-nowrap">{table.occupancy.availableSeats}</td>
                  <td>{table.assignments.length}</td>
                  <td>
                    <TableStatusBadge
                      status={table.occupancy.status}
                      active={table.active}
                    />
                  </td>
                  <td>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        className="btn-quiet flex h-11 w-11 items-center justify-center !p-0"
                        onClick={() => onSelect(table.id)}
                        title="Abrir detalhes"
                        aria-label={`Abrir detalhes da mesa ${table.tableNumber}`}
                      >
                        <Eye size={15} aria-hidden />
                      </button>
                      {canManage && (
                        <>
                          <button
                            type="button"
                            className="btn-quiet flex h-11 w-11 items-center justify-center !p-0"
                            onClick={() => onEdit(table)}
                            title="Editar configuração"
                            aria-label={`Editar mesa ${table.tableNumber}`}
                          >
                            <Pencil size={15} aria-hidden />
                          </button>
                          <button
                            type="button"
                            className="btn-quiet flex h-11 w-11 items-center justify-center !p-0"
                            onClick={() => onToggleActive(table)}
                            disabled={table.active && occupied}
                            title={toggleTitle(table, occupied)}
                            aria-label={
                              table.active
                                ? `Desativar mesa ${table.tableNumber}`
                                : `Reativar mesa ${table.tableNumber}`
                            }
                          >
                            <Power size={15} aria-hidden />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
