'use client';

import {
  Eye,
  Loader2,
  LogIn,
  LogOut,
  Pencil,
  Power,
  RotateCcw,
} from 'lucide-react';
import type {
  TableAssignmentDTO,
  TableMapTableDTO,
} from '@/lib/application/tables/dto';
import type { TableListRow } from '@/lib/ui/table-view-model';
import { TableArrivalBadge, TableStatusBadge } from './table-status';

function isOccupied(table: TableMapTableDTO): boolean {
  return table.assignments.length > 0 || table.occupancy.assignedPeople > 0;
}

function toggleTitle(table: TableMapTableDTO): string {
  if (!table.active) return 'Reativar mesa';
  if (isOccupied(table)) return 'Não é possível desativar: há reservas atribuídas à mesa.';
  return 'Desativar mesa';
}

function PrimaryAction({
  row,
  busy,
  fullWidth,
  onCheckIn,
  onCheckOut,
  onReopen,
}: {
  row: TableListRow;
  busy: boolean;
  fullWidth?: boolean;
  onCheckIn: (assignment: TableAssignmentDTO) => Promise<void>;
  onCheckOut: (assignment: TableAssignmentDTO) => Promise<void>;
  onReopen: (assignment: TableAssignmentDTO) => void;
}) {
  const assignment = row.assignment;
  if (!assignment || !row.arrivalStatus) return null;
  const reservation = assignment.reservation;
  const width = fullWidth ? 'w-full' : '';

  if (row.arrivalStatus === 'checked_out') {
    return (
      <button
        type="button"
        className={`btn-quiet flex min-h-11 items-center justify-center gap-1.5 px-3 text-xs ${width}`}
        onClick={() => onReopen(assignment)}
        disabled={busy}
        title="Reabrir checkout com motivo auditável"
        aria-label={`Reabrir checkout de ${reservation.guestName}`}
      >
        <RotateCcw size={14} aria-hidden /> Reabrir
      </button>
    );
  }

  const checkedIn = row.arrivalStatus === 'in_room';
  const label = checkedIn ? 'Checkout' : 'Check-in';
  const Icon = checkedIn ? LogOut : LogIn;

  return (
    <button
      type="button"
      className={`btn-primary ops-primary-btn flex min-h-11 items-center justify-center gap-1.5 px-4 text-xs ${width}`}
      onClick={() =>
        checkedIn ? void onCheckOut(assignment) : void onCheckIn(assignment)
      }
      disabled={busy || !reservation.assignable}
      title={
        !reservation.assignable
          ? 'Reservas canceladas ou em lista de espera não movimentam chegada.'
          : checkedIn
            ? 'Registrar a saída desta reserva'
            : 'Registrar a chegada desta reserva'
      }
      aria-label={`${label} de ${reservation.guestName}`}
      aria-busy={busy}
    >
      {busy ? (
        <Loader2 size={15} className="animate-spin" aria-hidden />
      ) : (
        <Icon size={15} aria-hidden />
      )}
      {label}
    </button>
  );
}

function SecondaryActions({
  row,
  canManage,
  labelsAlwaysVisible,
  onView,
  onEdit,
  onToggleActive,
}: {
  row: TableListRow;
  canManage: boolean;
  labelsAlwaysVisible?: boolean;
  onView: (row: TableListRow) => void;
  onEdit: (table: TableMapTableDTO) => void;
  onToggleActive: (table: TableMapTableDTO) => void;
}) {
  const table = row.table;
  const occupied = isOccupied(table);
  const labelClass = labelsAlwaysVisible ? 'inline' : 'hidden xl:inline';
  const buttonClass = labelsAlwaysVisible
    ? 'btn-quiet ops-secondary-btn ops-secondary-btn--labeled flex min-h-11 flex-1 items-center justify-center'
    : 'btn-quiet ops-secondary-btn flex h-11 w-11 items-center justify-center';
  return (
    <>
      <button
        type="button"
        className={buttonClass}
        onClick={() => onView(row)}
        title="Ver detalhes"
        aria-label={
          row.assignment
            ? `Ver detalhes da reserva de ${row.assignment.reservation.guestName} na mesa ${table.tableNumber}`
            : `Ver detalhes da mesa ${table.tableNumber}`
        }
      >
        <Eye size={15} aria-hidden />
        <span className={labelClass}>Ver</span>
      </button>
      {canManage && (
        <>
          <button
            type="button"
            className={buttonClass}
            onClick={() => onEdit(table)}
            title="Editar mesa"
            aria-label={`Editar mesa ${table.tableNumber}`}
          >
            <Pencil size={15} aria-hidden />
            <span className={labelClass}>Editar</span>
          </button>
          <button
            type="button"
            className={`${buttonClass} ${
              table.active && !occupied ? 'text-rose-700' : ''
            }`}
            onClick={() => onToggleActive(table)}
            disabled={table.active && occupied}
            title={toggleTitle(table)}
            aria-label={
              table.active
                ? `Desativar mesa ${table.tableNumber}`
                : `Reativar mesa ${table.tableNumber}`
            }
          >
            <Power size={15} aria-hidden />
            <span className={labelClass}>
              {table.active ? 'Desativar' : 'Reativar'}
            </span>
          </button>
        </>
      )}
    </>
  );
}

function AvailabilityLabel({ available }: { available: number }) {
  return (
    <span className="inline-flex items-baseline gap-1 whitespace-nowrap font-semibold tabular-nums">
      {available}
      <span className="text-[10px] font-medium text-muted">disp.</span>
    </span>
  );
}

export function TableList({
  rows,
  selectedTableId,
  canManage,
  busyAssignmentIds,
  onView,
  onEdit,
  onToggleActive,
  onCheckIn,
  onCheckOut,
  onReopen,
}: {
  rows: TableListRow[];
  selectedTableId: string | null;
  canManage: boolean;
  busyAssignmentIds: ReadonlySet<string>;
  onView: (row: TableListRow) => void;
  onEdit: (table: TableMapTableDTO) => void;
  onToggleActive: (table: TableMapTableDTO) => void;
  onCheckIn: (assignment: TableAssignmentDTO) => Promise<void>;
  onCheckOut: (assignment: TableAssignmentDTO) => Promise<void>;
  onReopen: (assignment: TableAssignmentDTO) => void;
}) {
  return (
    <>
      {/* Telefones: cartões operacionais, sem rolagem horizontal. */}
      <ul className="space-y-2 p-3 md:hidden" aria-label="Lista de mesas">
        {rows.map((row) => {
          const table = row.table;
          const selected = selectedTableId === table.id;
          return (
            <li
              key={row.key}
              className={`rounded-xl border bg-surface ${
                selected ? 'border-gold ring-1 ring-gold' : 'border-line'
              }`}
            >
              <div className="p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-ink-soft">
                    Mesa {table.tableNumber}
                  </span>
                </div>
                <dl className="mt-2 space-y-2 text-xs">
                  <div>
                    <dt className="text-[10px] text-muted">Nome</dt>
                    <dd className="mt-0.5 text-sm font-semibold text-ink-soft break-words">
                      {row.guestName ?? (
                        <span className="font-medium italic text-muted">Sem reserva</span>
                      )}
                    </dd>
                    {row.bookingCode && (
                      <dd className="text-[10px] text-muted">{row.bookingCode}</dd>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <dt className="text-[10px] text-muted">Disponíveis</dt>
                      <dd className="mt-0.5 text-sm font-semibold text-ink-soft">
                        {table.occupancy.availableSeats}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] text-muted">Estado da mesa</dt>
                      <dd className="mt-0.5">
                        <TableStatusBadge
                          status={table.occupancy.status}
                          active={table.active}
                        />
                      </dd>
                    </div>
                  </div>
                  <div>
                    <dt className="text-[10px] text-muted">Estado de chegada</dt>
                    <dd className="mt-0.5">
                      {row.arrivalStatus ? (
                        <TableArrivalBadge status={row.arrivalStatus} />
                      ) : (
                        <span className="text-[11px] text-muted">Sem check-in</span>
                      )}
                    </dd>
                  </div>
                </dl>
              </div>
              <div className="border-t border-line p-2">
                {canManage && row.assignment && (
                  <div className="mb-2">
                    <PrimaryAction
                      row={row}
                      busy={busyAssignmentIds.has(row.assignment.id)}
                      fullWidth
                      onCheckIn={onCheckIn}
                      onCheckOut={onCheckOut}
                      onReopen={onReopen}
                    />
                  </div>
                )}
                <div className="ops-row-actions">
                  <SecondaryActions
                    row={row}
                    canManage={canManage}
                    labelsAlwaysVisible
                    onView={onView}
                    onEdit={onEdit}
                    onToggleActive={onToggleActive}
                  />
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      {/* Tablet/escritório: tabela compacta com exatamente 6 colunas. */}
      <div className="table-wrap hidden md:block">
        <table className="operational-table">
          <thead>
            <tr>
              <th>Mesa</th>
              <th>Nome</th>
              <th>Disponíveis</th>
              <th>Estado da mesa</th>
              <th>Estado de chegada</th>
              <th>Ações</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const table = row.table;
              const selected = selectedTableId === table.id;
              return (
                <tr
                  key={row.key}
                  className={selected ? 'bg-surface-soft' : 'hover:bg-surface-raised'}
                >
                  <td className="whitespace-nowrap">
                    <span className="font-semibold text-ink-soft">
                      Mesa {table.tableNumber}
                    </span>
                  </td>
                  <td className="min-w-0">
                    {row.guestName ? (
                      <>
                        <div className="font-semibold text-ink-soft break-words">
                          {row.guestName}
                        </div>
                        {row.bookingCode && (
                          <div className="text-[10px] text-muted">{row.bookingCode}</div>
                        )}
                      </>
                    ) : (
                      <span className="italic text-muted">Sem reserva</span>
                    )}
                  </td>
                  <td>
                    <AvailabilityLabel available={table.occupancy.availableSeats} />
                  </td>
                  <td>
                    <TableStatusBadge
                      status={table.occupancy.status}
                      active={table.active}
                    />
                  </td>
                  <td>
                    {row.arrivalStatus ? (
                      <TableArrivalBadge status={row.arrivalStatus} />
                    ) : (
                      <span className="text-[11px] text-muted">Sem check-in</span>
                    )}
                  </td>
                  <td>
                    <div className="ops-row-actions">
                      {canManage && row.assignment && (
                        <PrimaryAction
                          row={row}
                          busy={busyAssignmentIds.has(row.assignment.id)}
                          onCheckIn={onCheckIn}
                          onCheckOut={onCheckOut}
                          onReopen={onReopen}
                        />
                      )}
                      <SecondaryActions
                        row={row}
                        canManage={canManage}
                        onView={onView}
                        onEdit={onEdit}
                        onToggleActive={onToggleActive}
                      />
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
