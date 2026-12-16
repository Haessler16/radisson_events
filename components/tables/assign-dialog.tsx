'use client';

import { useMemo, useState } from 'react';
import { Loader2, Search, Users } from 'lucide-react';
import type { TableMapTableDTO } from '@/lib/application/tables/dto';
import {
  TABLE_STATUS_LABELS,
  TABLE_TYPE_LABELS,
  previewOccupancy,
  tableFitsPeople,
  type AssignableReservationOption,
} from '@/lib/ui/table-view-model';
import { Modal } from '../ui/modal';
import { ErrorBanner } from '../ui/feedback';
import { EmptyState } from '../ui/empty-state';

function ReservationSummary({ reservation }: { reservation: AssignableReservationOption }) {
  return (
    <div className="rounded-xl border border-line bg-surface-soft p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-ink-soft break-words">
            {reservation.guestName}
          </div>
          <div className="mt-0.5 text-[10px] text-faint">
            {reservation.bookingCode || 'Sem código de reserva'}
          </div>
        </div>
        <span className="pill border border-line bg-surface text-ink-soft">
          {reservation.totalGuests} pessoa(s)
        </span>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
        <span>{reservation.adults} adulto(s)</span>
        <span>{reservation.children} criança(s)</span>
        <span>{reservation.courtesy} cortesia(s)</span>
      </div>
    </div>
  );
}

export function AssignDialog({
  mode,
  tables,
  reservations,
  reservation: fixedReservation = null,
  initialTableId = null,
  currentTableId = null,
  onClose,
  onConfirm,
  onRefresh,
}: {
  mode: 'add' | 'move';
  tables: TableMapTableDTO[];
  reservations: AssignableReservationOption[];
  reservation?: AssignableReservationOption | null;
  initialTableId?: string | null;
  currentTableId?: string | null;
  onClose: () => void;
  onConfirm: (input: { reservationId: string; tableId: string }) => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const [search, setSearch] = useState('');
  const [selectedReservationId, setSelectedReservationId] = useState<string | null>(null);
  const [selectedTableId, setSelectedTableId] = useState<string | null>(initialTableId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const filteredReservations = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return reservations;
    return reservations.filter(
      (reservation) =>
        reservation.guestName.toLowerCase().includes(term) ||
        reservation.bookingCode.toLowerCase().includes(term),
    );
  }, [reservations, search]);

  const selectedReservation =
    mode === 'move'
      ? fixedReservation
      : (reservations.find((reservation) => reservation.id === selectedReservationId) ?? null);

  const sortedTables = useMemo(
    () =>
      [...tables].sort(
        (a, b) => a.tableNumber - b.tableNumber || a.id.localeCompare(b.id),
      ),
    [tables],
  );

  const people = selectedReservation?.totalGuests ?? 0;
  const selectedTable = selectedTableId
    ? (sortedTables.find((table) => table.id === selectedTableId) ?? null)
    : null;
  const selectedIsCurrent = Boolean(selectedTable && selectedTable.id === currentTableId);
  const selectedFits =
    Boolean(selectedReservation && selectedTable) &&
    !selectedIsCurrent &&
    tableFitsPeople(selectedTable!, people);
  const resulting = selectedTable && selectedReservation
    ? previewOccupancy(selectedTable, people)
    : null;
  const activeFitExists = sortedTables.some(
    (table) => table.id !== currentTableId && tableFitsPeople(table, people),
  );

  async function confirm(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedReservation || !selectedTable || !selectedFits || busy) return;
    setBusy(true);
    setError('');
    try {
      await onConfirm({
        reservationId: selectedReservation.id,
        tableId: selectedTable.id,
      });
      onClose();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível concluir a atribuição.',
      );
      try {
        await onRefresh();
      } catch {
        // O erro original continua visível; a próxima tentativa reconsulta o servidor.
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={mode === 'move' ? 'Trocar reserva de mesa' : 'Adicionar reserva à mesa'}
      eyebrow="ATRIBUIÇÃO DE RESERVA"
      subtitle="A capacidade é validada novamente pelo servidor no momento da confirmação."
      onClose={onClose}
      maxWidth="max-w-[720px]"
      footer={
        <>
          {error && <ErrorBanner className="w-full" message={error} />}
          <button type="button" className="btn-quiet" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button
            type="submit"
            form="assign-form"
            className="btn-primary flex items-center justify-center gap-2"
            disabled={!selectedReservation || !selectedTable || !selectedFits || busy}
            aria-busy={busy}
          >
            {busy && <Loader2 size={16} className="animate-spin" />}
            {busy
              ? 'Confirmando...'
              : mode === 'move'
                ? 'Confirmar troca de mesa'
                : 'Confirmar atribuição'}
          </button>
        </>
      }
    >
      <form id="assign-form" onSubmit={confirm} noValidate className="space-y-5">
        <section>
          <div className="eyebrow mb-2">1. RESERVA</div>
          {mode === 'move' ? (
            selectedReservation ? (
              <ReservationSummary reservation={selectedReservation} />
            ) : (
              <p className="text-xs text-rose-700">Reserva não informada.</p>
            )
          ) : (
            <>
              <div className="relative">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint"
                  aria-hidden
                />
                <input
                  className="field !pl-9 text-sm"
                  placeholder="Buscar por nome do hóspede ou código da reserva..."
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  aria-label="Buscar reservas atribuíveis"
                  disabled={busy}
                />
              </div>
              {reservations.length === 0 ? (
                <div className="mt-3 rounded-xl border border-dashed border-line-strong bg-surface-soft">
                  <EmptyState
                    icon={Users}
                    title="Nenhuma reserva atribuível"
                    description="Não há reservas sem mesa nesta edição. Reservas canceladas, em lista de espera ou de outras edições não aparecem aqui."
                  />
                </div>
              ) : filteredReservations.length === 0 ? (
                <p className="mt-3 rounded-xl border border-line bg-surface-soft px-3 py-3 text-xs text-muted">
                  Nenhuma reserva encontrada para “{search.trim()}”.
                </p>
              ) : (
                <div
                  className="mt-3 max-h-56 space-y-1.5 overflow-y-auto pr-1"
                  role="listbox"
                  aria-label="Reservas atribuíveis"
                >
                  {filteredReservations.map((reservation) => {
                    const selected = selectedReservationId === reservation.id;
                    return (
                      <button
                        key={reservation.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => setSelectedReservationId(reservation.id)}
                        disabled={busy}
                        className={`w-full rounded-xl border p-3 text-left transition ${
                          selected
                            ? 'border-gold bg-surface-soft ring-1 ring-gold'
                            : 'border-line hover:border-gold'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-ink-soft break-words">
                              {reservation.guestName}
                            </div>
                            <div className="mt-0.5 text-[10px] text-faint">
                              {reservation.bookingCode || 'Sem código de reserva'}
                            </div>
                          </div>
                          <span className="pill border border-line bg-surface text-ink-soft">
                            {reservation.totalGuests} pessoa(s)
                          </span>
                        </div>
                        <div className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-1 text-[10px] text-muted">
                          <span>{reservation.adults} ad.</span>
                          <span>{reservation.children} cr.</span>
                          <span>{reservation.courtesy} cort.</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </section>

        <section>
          <div className="eyebrow mb-2">2. MESA</div>
          {!selectedReservation ? (
            <p className="rounded-xl border border-line bg-surface-soft px-3 py-3 text-xs text-muted">
              Selecione uma reserva para ver as mesas compatíveis com a quantidade de pessoas.
            </p>
          ) : sortedTables.length === 0 ? (
            <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-3 text-xs text-amber-900">
              Nenhuma mesa cadastrada nesta edição. Adicione uma mesa antes de atribuir reservas.
            </p>
          ) : (
            <>
              {!activeFitExists && (
                <p className="mb-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900">
                  Nenhuma mesa ativa tem capacidade para {people} pessoa(s). Libere lugares em uma
                  mesa ou crie uma mesa com capacidade maior.
                </p>
              )}
              <div className="grid max-h-64 grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                {sortedTables.map((table) => {
                  const isCurrent = table.id === currentTableId;
                  const fits = tableFitsPeople(table, people);
                  const disabled = busy || isCurrent || !fits;
                  const selected = selectedTableId === table.id;
                  const reason = isCurrent
                    ? 'Mesa atual do hóspede'
                    : !table.active
                      ? 'Mesa inativa'
                      : !fits
                        ? `Faltam ${people - table.occupancy.availableSeats} lugar(es)`
                        : null;
                  return (
                    <button
                      key={table.id}
                      type="button"
                      onClick={() => setSelectedTableId(table.id)}
                      disabled={disabled}
                      aria-pressed={selected}
                      className={`rounded-xl border p-3 text-left transition ${
                        selected
                          ? 'border-gold bg-surface-soft ring-1 ring-gold'
                          : 'border-line hover:border-gold'
                      } ${disabled ? 'cursor-not-allowed opacity-70' : ''}`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-semibold">Mesa {table.tableNumber}</span>
                        <span className="text-[10px] text-muted">
                          {TABLE_TYPE_LABELS[table.tableType]}
                        </span>
                      </div>
                      <div className="mt-1 text-[11px] text-muted">
                        Capacidade {table.capacity} · Ocupação{' '}
                        {table.occupancy.assignedPeople}/{table.capacity} ·{' '}
                        {table.occupancy.availableSeats} lugar(es) livre(s)
                      </div>
                      <div className="mt-1 text-[10px] font-semibold text-ink-soft">
                        {TABLE_STATUS_LABELS[table.occupancy.status]}
                        {reason ? ` · ${reason}` : ''}
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </section>

        {selectedReservation && selectedTable && resulting && (
          <section className="rounded-xl border border-line bg-surface-soft p-4">
            <div className="eyebrow mb-2">3. CONFIRMAÇÃO</div>
            <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <div>
                <div className="text-[10px] text-muted">Reserva</div>
                <div className="mt-0.5 font-semibold text-ink-soft break-words">
                  {selectedReservation.guestName}
                </div>
                <div className="text-[10px] text-faint">
                  {selectedReservation.bookingCode || 'Sem código de reserva'}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-muted">Mesa escolhida</div>
                <div className="mt-0.5 font-semibold text-ink-soft">
                  Mesa {selectedTable.tableNumber} · {TABLE_TYPE_LABELS[selectedTable.tableType]}
                </div>
                <div className="text-[10px] text-faint">Capacidade {selectedTable.capacity}</div>
              </div>
              <div>
                <div className="text-[10px] text-muted">Pessoas que ocuparão</div>
                <div className="mt-0.5 font-semibold text-ink-soft">
                  {selectedReservation.adults} adulto(s) · {selectedReservation.children} criança(s)
                  {' · '}
                  {selectedReservation.courtesy} cortesia(s) = {selectedReservation.totalGuests}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-muted">Ocupação resultante</div>
                <div className="mt-0.5 font-semibold text-ink-soft">
                  {resulting.assignedPeople}/{resulting.capacity} ·{' '}
                  {TABLE_STATUS_LABELS[resulting.status]} · {resulting.availableSeats} livre(s)
                </div>
              </div>
            </div>
            {!selectedFits && (
              <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800">
                {selectedIsCurrent
                  ? 'Selecione uma mesa diferente da mesa atual.'
                  : 'A mesa escolhida não tem lugares suficientes para esta reserva. Escolha outra mesa.'}
              </p>
            )}
            <p className="mt-3 text-[10px] text-faint">
              A ocupação acima é uma pré-visualização. O servidor valida a capacidade e a
              concorrência ao confirmar. Se outra pessoa ocupou as vagas, o mapa será atualizado
              para você escolher outra mesa.
            </p>
          </section>
        )}
      </form>
    </Modal>
  );
}
