'use client';

import { useEffect, useRef } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CalendarClock,
  CheckCircle2,
  Loader2,
  LogIn,
  LogOut,
  Pencil,
  Plus,
  Power,
  RotateCcw,
  RotateCw,
  Unlink,
  Users,
} from 'lucide-react';
import type {
  TableAssignmentDTO,
  TableMapTableDTO,
} from '@/lib/application/tables/dto';
import {
  TABLE_TYPE_LABELS,
  clampDragPosition,
  previewOccupancy,
} from '@/lib/ui/table-view-model';
import { TABLE_STATUS_LABELS } from '@/lib/ui/table-view-model';
import type { TableLayoutPosition } from '@/lib/ui/table-layout-state';
import { Drawer } from '../ui/drawer';
import { TableArrivalBadge, TableStatusBadge } from './table-status';

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function ReservationCard({
  assignment,
  canManage,
  busy,
  highlighted,
  onMove,
  onUnassign,
  onCheckIn,
  onCheckOut,
  onReopen,
}: {
  assignment: TableAssignmentDTO;
  canManage: boolean;
  busy: boolean;
  highlighted: boolean;
  onMove: (assignment: TableAssignmentDTO) => void;
  onUnassign: (assignment: TableAssignmentDTO) => void;
  onCheckIn: (assignment: TableAssignmentDTO) => Promise<void>;
  onCheckOut: (assignment: TableAssignmentDTO) => Promise<void>;
  onReopen: (assignment: TableAssignmentDTO) => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const reservation = assignment.reservation;
  const special = reservation.canceledAt
    ? 'Cancelada'
    : reservation.waitlist
      ? 'Lista de espera'
      : null;
  const arrivalStatus = assignment.arrivalStatus;

  useEffect(() => {
    if (highlighted) {
      cardRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [highlighted]);

  return (
    <div
      ref={cardRef}
      data-highlighted={highlighted ? 'true' : undefined}
      className={`rounded-xl border p-3 ${
        highlighted ? 'border-gold bg-surface-soft ring-2 ring-gold' : 'border-line'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-ink-soft break-words">
            {reservation.guestName}
          </div>
          <div className="mt-0.5 text-[10px] text-faint">
            {reservation.bookingCode || 'Sem código de reserva'}
            {special ? ` · ${special}` : ''}
          </div>
        </div>
        <TableArrivalBadge status={arrivalStatus} />
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
        <span>{reservation.adults} adulto(s)</span>
        <span>{reservation.children} criança(s)</span>
        <span>{reservation.courtesy} cortesia(s)</span>
        <span className="font-semibold text-ink-soft">
          {reservation.totalGuests} pessoa(s)
        </span>
      </div>

      {assignment.checkedInAt && (
        <p className="mt-2 text-[10px] text-emerald-700">
          Check-in em {formatDateTime(assignment.checkedInAt)}
        </p>
      )}
      {assignment.checkedOutAt && (
        <p className="mt-1 text-[10px] font-semibold text-ink-soft">
          Checkout em {formatDateTime(assignment.checkedOutAt)}
        </p>
      )}
      {special && (
        <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[10px] text-amber-900">
          Esta reserva não ocupa lugares no momento ({special.toLowerCase()}).
        </p>
      )}

      {canManage && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {arrivalStatus === 'checked_out' ? (
            <button
              type="button"
              className="btn-quiet flex min-h-11 items-center gap-1.5 text-xs"
              onClick={() => onReopen(assignment)}
              disabled={busy}
              title="Corrigir o estado com motivo auditável"
            >
              <RotateCcw size={13} aria-hidden /> Reabrir checkout
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary ops-primary-btn flex min-h-11 items-center gap-1.5 px-4 text-xs"
              onClick={() =>
                arrivalStatus === 'in_room'
                  ? void onCheckOut(assignment)
                  : void onCheckIn(assignment)
              }
              disabled={busy || !reservation.assignable}
              title={
                reservation.assignable
                  ? arrivalStatus === 'in_room'
                    ? 'Registrar a saída desta reserva'
                    : 'Registrar a chegada desta reserva'
                  : 'Reservas canceladas ou em lista de espera não movimentam chegada.'
              }
            >
              {busy ? (
                <Loader2 size={14} className="animate-spin" aria-hidden />
              ) : arrivalStatus === 'in_room' ? (
                <LogOut size={14} aria-hidden />
              ) : (
                <LogIn size={14} aria-hidden />
              )}
              {arrivalStatus === 'in_room' ? 'Registrar checkout' : 'Registrar check-in'}
            </button>
          )}
          <button
            type="button"
            className="btn-quiet flex min-h-11 items-center gap-1.5 text-xs"
            onClick={() => onMove(assignment)}
            disabled={!reservation.assignable || busy}
            title={
              reservation.assignable
                ? 'Mover esta reserva para outra mesa'
                : 'Reservas canceladas ou em lista de espera não podem ser movidas.'
            }
          >
            Trocar mesa
          </button>
          <button
            type="button"
            className="btn-quiet flex min-h-11 items-center gap-1.5 text-xs text-rose-700"
            onClick={() => onUnassign(assignment)}
            disabled={busy}
          >
            <Unlink size={12} /> Desasignar
          </button>
        </div>
      )}
    </div>
  );
}

export function TableDrawer({
  table,
  eventLabel,
  canManage,
  savingLayout,
  highlightReservationId,
  busyAssignmentIds,
  onClose,
  onMoveTable,
  onAssign,
  onChangeTable,
  onUnassign,
  onCheckIn,
  onCheckOut,
  onReopen,
  onEdit,
  onToggleActive,
}: {
  table: TableMapTableDTO;
  eventLabel?: string;
  canManage: boolean;
  savingLayout?: boolean;
  highlightReservationId?: string | null;
  busyAssignmentIds: ReadonlySet<string>;
  onClose: () => void;
  onMoveTable: (item: TableLayoutPosition) => void | Promise<void>;
  onAssign: (table: TableMapTableDTO) => void;
  onChangeTable: (assignment: TableAssignmentDTO) => void;
  onUnassign: (assignment: TableAssignmentDTO) => void;
  onCheckIn: (assignment: TableAssignmentDTO) => Promise<void>;
  onCheckOut: (assignment: TableAssignmentDTO) => Promise<void>;
  onReopen: (assignment: TableAssignmentDTO) => void;
  onEdit: (table: TableMapTableDTO) => void;
  onToggleActive: (table: TableMapTableDTO) => void;
}) {
  const hasAssignments = table.assignments.length > 0;
  const occupied = hasAssignments || table.occupancy.assignedPeople > 0;
  const preview = previewOccupancy(table, 0);

  function move(dx: number, dy: number) {
    const next = clampDragPosition(table.positionX + dx, table.positionY + dy);
    void onMoveTable({
      tableId: table.id,
      positionX: next.positionX,
      positionY: next.positionY,
      rotation: table.rotation,
    });
  }

  function rotate(delta: number) {
    const rotation = (table.rotation + delta + 360) % 360;
    void onMoveTable({
      tableId: table.id,
      positionX: table.positionX,
      positionY: table.positionY,
      rotation,
    });
  }

  return (
    <Drawer
      nonModal
      mobileSheet
      title={`Mesa ${table.tableNumber}`}
      eyebrow="DETALHES DA MESA"
      subtitle={eventLabel ? `${TABLE_TYPE_LABELS[table.tableType]} · ${eventLabel}` : TABLE_TYPE_LABELS[table.tableType]}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-quiet min-h-11" onClick={onClose}>
            Fechar
          </button>
          {canManage && (
            <button
              type="button"
              className="btn-primary flex min-h-11 items-center gap-2"
              onClick={() => onAssign(table)}
              disabled={!table.active || table.occupancy.availableSeats <= 0}
              title={
                !table.active
                  ? 'Mesa inativa não aceita novas atribuições.'
                  : table.occupancy.availableSeats <= 0
                    ? 'Mesa sem lugares disponíveis.'
                    : 'Adicionar uma reserva a esta mesa'
              }
            >
              <Plus size={14} /> Adicionar reserva
            </button>
          )}
        </>
      }
    >
      <div className="space-y-5">
        <section className="rounded-xl border border-line bg-surface-soft p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <TableStatusBadge status={table.occupancy.status} active={table.active} />
              {!table.active && (
                <span className="pill border border-line bg-surface text-ink-soft">Inativa</span>
              )}
            </div>
            <span className="text-[11px] text-muted">{TABLE_TYPE_LABELS[table.tableType]}</span>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
            <div>
              <div className="text-[10px] text-muted">Capacidade</div>
              <div className="mt-0.5 text-base font-semibold">{table.capacity}</div>
            </div>
            <div>
              <div className="text-[10px] text-muted">Ocupação atual</div>
              <div className="mt-0.5 text-base font-semibold">
                {preview.assignedPeople}/{table.capacity}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-muted">Lugares disponíveis</div>
              <div className="mt-0.5 text-base font-semibold">{preview.availableSeats}</div>
            </div>
          </div>
          {table.active && table.occupancy.availableSeats <= 0 && (
            <p className="mt-3 text-[10px] text-rose-700">
              Mesa completa: não há lugares disponíveis para novas reservas.
            </p>
          )}
        </section>

        {canManage && (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="eyebrow">CONFIGURAÇÃO E POSIÇÃO</div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className="btn-quiet flex min-h-11 items-center gap-1.5 text-xs"
                  onClick={() => onEdit(table)}
                >
                  <Pencil size={13} /> Editar mesa
                </button>
                <button
                  type="button"
                  className={`btn-quiet flex min-h-11 items-center gap-1.5 text-xs ${
                    table.active && !occupied ? 'text-rose-700' : ''
                  }`}
                  onClick={() => onToggleActive(table)}
                  disabled={table.active && occupied}
                  title={
                    table.active && occupied
                      ? 'Bloqueado: a mesa possui reservas atribuídas.'
                      : table.active
                        ? 'Desativar mesa'
                        : 'Reativar mesa'
                  }
                >
                  <Power size={13} /> {table.active ? 'Desativar' : 'Reativar'}
                </button>
              </div>
            </div>
            {table.active && occupied && (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[10px] text-amber-900">
                Não é possível desativar: existem reservas atribuídas a esta mesa. Desasigne as
                reservas antes de desativar.
              </p>
            )}

            <div className="rounded-xl border border-line p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold">Posição no mapa</div>
                  <div className="mt-0.5 text-[10px] text-faint">
                    X {Math.round(table.positionX * 100)}% · Y {Math.round(table.positionY * 100)}% ·
                    Rotação {table.rotation}°
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    className="btn-quiet flex h-11 w-11 items-center justify-center !p-0"
                    onClick={() => move(-0.03, 0)}
                    disabled={savingLayout}
                    aria-label="Mover mesa para a esquerda"
                    title="Mover para a esquerda"
                  >
                    <ArrowLeft size={15} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="btn-quiet flex h-11 w-11 items-center justify-center !p-0"
                    onClick={() => move(0, -0.03)}
                    disabled={savingLayout}
                    aria-label="Mover mesa para cima"
                    title="Mover para cima"
                  >
                    <ArrowUp size={15} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="btn-quiet flex h-11 w-11 items-center justify-center !p-0"
                    onClick={() => move(0, 0.03)}
                    disabled={savingLayout}
                    aria-label="Mover mesa para baixo"
                    title="Mover para baixo"
                  >
                    <ArrowDown size={15} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="btn-quiet flex h-11 w-11 items-center justify-center !p-0"
                    onClick={() => move(0.03, 0)}
                    disabled={savingLayout}
                    aria-label="Mover mesa para a direita"
                    title="Mover para a direita"
                  >
                    <ArrowRight size={15} aria-hidden />
                  </button>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                <span className="text-[11px] text-muted">Rotação</span>
                <button
                  type="button"
                  className="btn-quiet flex h-11 w-11 items-center justify-center !p-0"
                  onClick={() => rotate(-15)}
                  disabled={savingLayout}
                  aria-label="Girar mesa 15 graus à esquerda"
                  title="Girar 15° à esquerda"
                >
                  <RotateCcw size={15} aria-hidden />
                </button>
                <span className="min-w-[42px] text-center text-xs font-semibold">
                  {table.rotation}°
                </span>
                <button
                  type="button"
                  className="btn-quiet flex h-11 w-11 items-center justify-center !p-0"
                  onClick={() => rotate(15)}
                  disabled={savingLayout}
                  aria-label="Girar mesa 15 graus à direita"
                  title="Girar 15° à direita"
                >
                  <RotateCw size={15} aria-hidden />
                </button>
                {savingLayout && (
                  <span className="flex items-center gap-1 text-[10px] text-muted" role="status">
                    <Loader2 size={12} className="animate-spin" /> Salvando...
                  </span>
                )}
              </div>
            </div>
          </section>
        )}

        <section>
          <div className="flex items-center justify-between gap-2">
            <div className="eyebrow">RESERVAS ATRIBUÍDAS</div>
            <span className="text-[10px] text-muted">{table.assignments.length} reserva(s)</span>
          </div>
          <div className="mt-2 space-y-2">
            {table.assignments.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line-strong bg-surface-soft px-4 py-6 text-center">
                <Users size={18} className="mx-auto text-faint" aria-hidden />
                <p className="mt-2 text-xs text-muted">
                  Nenhuma reserva atribuída a esta mesa.
                </p>
              </div>
            ) : (
              table.assignments.map((assignment) => (
                <ReservationCard
                  key={assignment.id}
                  assignment={assignment}
                  canManage={canManage}
                  busy={busyAssignmentIds.has(assignment.id)}
                  highlighted={highlightReservationId === assignment.reservationId}
                  onMove={onChangeTable}
                  onUnassign={onUnassign}
                  onCheckIn={onCheckIn}
                  onCheckOut={onCheckOut}
                  onReopen={onReopen}
                />
              ))
            )}
          </div>
        </section>
      </div>
    </Drawer>
  );
}

export { TABLE_STATUS_LABELS };
