'use client';

import {
  ArrowDown,
  ArrowUp,
  Eye,
  Pencil,
  Power,
  Users,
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
        className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-[0.1em] text-muted hover:text-ink"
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
    <div className="table-wrap">
      <table>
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
            const occupied = table.assignments.length > 0 || table.occupancy.assignedPeople > 0;
            const selected = selectedTableId === table.id;
            return (
              <tr
                key={table.id}
                className={`hover:bg-surface-raised ${selected ? 'bg-surface-soft' : ''}`}
              >
                <td>
                  <button
                    type="button"
                    className="text-left font-semibold text-ink-soft hover:text-gold"
                    onClick={() => onSelect(table.id)}
                  >
                    Mesa {table.tableNumber}
                  </button>
                </td>
                <td>{TABLE_TYPE_LABELS[table.tableType]}</td>
                <td>{table.capacity}</td>
                <td className="whitespace-nowrap font-semibold">
                  {table.occupancy.assignedPeople}/{table.capacity}
                </td>
                <td className="whitespace-nowrap">{table.occupancy.availableSeats}</td>
                <td>{table.assignments.length}</td>
                <td>
                  <TableStatusBadge status={table.occupancy.status} active={table.active} />
                </td>
                <td>
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      className="btn-quiet !p-2"
                      onClick={() => onSelect(table.id)}
                      title="Abrir detalhes"
                      aria-label={`Abrir detalhes da mesa ${table.tableNumber}`}
                    >
                      <Eye size={14} />
                    </button>
                    <button
                      type="button"
                      className="btn-quiet !p-2"
                      onClick={() => onSelect(table.id)}
                      title="Ver reservas"
                      aria-label={`Ver reservas da mesa ${table.tableNumber}`}
                    >
                      <Users size={14} />
                    </button>
                    {canManage && (
                      <>
                        <button
                          type="button"
                          className="btn-quiet !p-2"
                          onClick={() => onEdit(table)}
                          title="Editar configuração"
                          aria-label={`Editar mesa ${table.tableNumber}`}
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          type="button"
                          className="btn-quiet !p-2"
                          onClick={() => onToggleActive(table)}
                          disabled={table.active && occupied}
                          title={
                            table.active && occupied
                              ? 'Não é possível desativar: há reservas atribuídas à mesa.'
                              : table.active
                                ? 'Desativar mesa'
                                : 'Reativar mesa'
                          }
                          aria-label={
                            table.active
                              ? `Desativar mesa ${table.tableNumber}`
                              : `Reativar mesa ${table.tableNumber}`
                          }
                        >
                          <Power size={14} />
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
  );
}
