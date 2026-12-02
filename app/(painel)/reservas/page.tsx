'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { FileSpreadsheet, Filter, Plus, Search, Ticket } from 'lucide-react';
import { useApp } from '@/components/app-provider';
import { PageHeader } from '@/components/ui/page-header';
import { ReservationTable } from '@/components/reservations/reservation-table';
import { ReservationModal } from '@/components/reservations/reservation-modal';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/feedback';
// import type { ReservationView } from '@/lib/domain/types';
import { needsReview } from '@/lib/domain/flags';

const STATUSES = [
  'Aguardando pagamento',
  'Pagamento parcial',
  'Pago',
  'Cancelado',
  'Lista de espera',
] as const;

export default function ReservationsPage() {
  const { data } = useApp();
  const [query, setQuery] = useState('');
  const [eventId, setEventId] = useState('all');
  const [employeeId, setEmployeeId] = useState('all');
  const [status, setStatus] = useState('all');
  const [reviewOnly, setReviewOnly] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('revisao') === '1') setReviewOnly(true);
  }, []);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (data?.reservations ?? []).filter((reservation) => {
      if (
        term &&
        !`${reservation.guestName} ${reservation.phone} ${reservation.bookingCode} ${reservation.employeeName}`
          .toLowerCase()
          .includes(term)
      ) {
        return false;
      }
      if (eventId !== 'all' && reservation.eventId !== eventId) return false;
      if (employeeId !== 'all' && reservation.employeeId !== employeeId) return false;
      if (status !== 'all' && reservation.status !== status) return false;
      if (reviewOnly && !needsReview(reservation)) return false;
      const day = reservation.createdAt.slice(0, 10);
      if (from && day < from) return false;
      if (to && day > to) return false;
      return true;
    });
  }, [data?.reservations, query, eventId, employeeId, status, reviewOnly, from, to]);

  const editing = editingId
    ? (data?.reservations.find((reservation) => reservation.id === editingId) ?? null)
    : null;

  if (!data) {
    return <LoadingState label="Carregando reservas..." />;
  }

  return (
    <>
      <PageHeader
        eyebrow="GESTÃO DE RESERVAS"
        title="Reservas"
        subtitle="Consulte, filtre e gerencie as reservas dos eventos. Cada alteração financeira é registrada como lançamento e fica na auditoria."
        actions={
          <>
            <Link href="/importar" className="btn-quiet flex items-center gap-2">
              <FileSpreadsheet size={14} /> Importar planilha
            </Link>
            <button
              className="btn-primary flex items-center gap-2"
              onClick={() => {
                setEditingId(null);
                setModalOpen(true);
              }}
            >
              <Plus size={15} /> Nova reserva
            </button>
          </>
        }
      />

      <section className="panel p-4 mb-4">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          <div className="relative min-w-0">
            <Search
              size={16}
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#aaa394]"
            />
            <input
              className="field min-w-0 !pl-11 text-sm"
              placeholder="Buscar por hóspede, telefone, reserva ou funcionário..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Buscar reservas"
            />
          </div>
          <select
            className="field min-w-0 text-sm"
            value={eventId}
            onChange={(event) => setEventId(event.target.value)}
            aria-label="Filtrar por evento"
          >
            <option value="all">Todos os eventos</option>
            {data.events.map((event) => (
              <option key={event.id} value={event.id}>
                {event.name}
              </option>
            ))}
          </select>
          <select
            className="field min-w-0 text-sm"
            value={employeeId}
            onChange={(event) => setEmployeeId(event.target.value)}
            aria-label="Filtrar por funcionário"
          >
            <option value="all">Todos os funcionários</option>
            {data.employees.map((employee) => (
              <option key={employee.id} value={employee.id}>
                {employee.name}
              </option>
            ))}
          </select>
          <select
            className="field min-w-0 text-sm"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
            aria-label="Filtrar por status"
          >
            <option value="all">Todos os status</option>
            {STATUSES.map((statusValue) => (
              <option key={statusValue} value={statusValue}>
                {statusValue}
              </option>
            ))}
          </select>
          <div className="min-w-0">
            <label className="text-[10px] font-semibold text-[#8b867a] block mb-1.5">
              Período — de
            </label>
            <input
              type="date"
              className="field text-sm"
              value={from}
              onChange={(event) => setFrom(event.target.value)}
            />
          </div>
          <div className="min-w-0">
            <label className="text-[10px] font-semibold text-[#8b867a] block mb-1.5">até</label>
            <input
              type="date"
              className="field text-sm"
              value={to}
              onChange={(event) => setTo(event.target.value)}
            />
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={reviewOnly}
              onChange={(event) => setReviewOnly(event.target.checked)}
            />
            <span className="flex items-center gap-1.5">
              <Filter size={13} /> Somente pendências de revisão
            </span>
          </label>
        </div>
      </section>

      <div className="panel overflow-hidden">
        <div className="p-4 flex flex-wrap justify-between gap-2 border-b border-[#f1efe9]">
          <span className="text-xs text-[#898477]">
            {filtered.length} registro(s) encontrados · {data.reservations.length} no total
          </span>
          {reviewOnly && (
            <span className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-full px-2 py-1">
              Exibindo apenas registros sinalizados
            </span>
          )}
        </div>
        {filtered.length === 0 ? (
          <EmptyState
            icon={Ticket}
            title="Nenhuma reserva encontrada"
            description="Ajuste a busca e os filtros. Se ainda não houver reservas, cadastre a primeira."
            action={
              <button
                className="btn-primary flex items-center gap-2"
                onClick={() => {
                  setEditingId(null);
                  setModalOpen(true);
                }}
              >
                <Plus size={15} /> Nova reserva
              </button>
            }
          />
        ) : (
          <ReservationTable
            items={filtered}
            onEdit={(reservation) => {
              setEditingId(reservation.id);
              setModalOpen(true);
            }}
          />
        )}
      </div>

      {modalOpen && (
        <ReservationModal
          reservation={editing}
          initialEventId={eventId !== 'all' ? eventId : undefined}
          onClose={() => {
            setModalOpen(false);
            setEditingId(null);
          }}
        />
      )}
    </>
  );
}
