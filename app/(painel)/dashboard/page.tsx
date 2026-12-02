'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowUpRight,
  CalendarDays,
  Plus,
  TrendingUp,
  Users,
  Wallet,
  Ticket,
} from 'lucide-react';
import { useApp } from '@/components/app-provider';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard } from '@/components/ui/stat-card';
import { ReservationTable } from '@/components/reservations/reservation-table';
import { ReservationModal } from '@/components/reservations/reservation-modal';
import { EmptyState } from '@/components/ui/empty-state';
import { formatMoney } from '@/lib/domain/pricing';
import type { ReservationView } from '@/lib/domain/types';

function reviewFlag(reservation: ReservationView): boolean {
  return reservation.dataQualityFlags.some((flag) =>
    ['pagamento_vazio', 'pagamento_texto', 'saldo_divergente', 'sem_convidados', 'total_vazio'].includes(
      flag,
    ),
  );
}

export default function DashboardPage() {
  const { data, loading } = useApp();
  const [eventId, setEventId] = useState('all');
  const [employeeId, setEmployeeId] = useState('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [includeWaitlist, setIncludeWaitlist] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const reservations = data?.reservations ?? [];
    return reservations.filter((reservation) => {
      if (reservation.canceledAt) return false;
      if (!includeWaitlist && reservation.waitlist) return false;
      if (eventId !== 'all' && reservation.eventId !== eventId) return false;
      if (employeeId !== 'all' && reservation.employeeId !== employeeId) return false;
      const day = reservation.createdAt.slice(0, 10);
      if (from && day < from) return false;
      if (to && day > to) return false;
      return true;
    });
  }, [data?.reservations, eventId, employeeId, from, to, includeWaitlist]);

  const totals = useMemo(() => {
    const people = filtered.reduce(
      (accumulator, reservation) => {
        accumulator.adults += reservation.adults;
        accumulator.children += reservation.children;
        accumulator.courtesy += reservation.courtesy;
        accumulator.people += reservation.guestsTotal;
        return accumulator;
      },
      { adults: 0, children: 0, courtesy: 0, people: 0 },
    );
    return {
      ...people,
      reservations: filtered.length,
      total: filtered.reduce((sum, reservation) => sum + reservation.totalCents, 0),
      paid: filtered.reduce((sum, reservation) => sum + reservation.paidCents, 0),
      balance: filtered.reduce((sum, reservation) => sum + reservation.balanceCents, 0),
      review: filtered.filter(reviewFlag).length,
    };
  }, [filtered]);

  const byEvent = useMemo(() => {
    return (data?.events ?? []).map((event) => {
      const rows = filtered.filter((reservation) => reservation.eventId === event.id);
      return {
        event,
        count: rows.length,
        people: rows.reduce((sum, reservation) => sum + reservation.guestsTotal, 0),
        total: rows.reduce((sum, reservation) => sum + reservation.totalCents, 0),
        paid: rows.reduce((sum, reservation) => sum + reservation.paidCents, 0),
      };
    });
  }, [data?.events, filtered]);

  const ranking = useMemo(() => {
    return (data?.employees ?? [])
      .filter((employee) => employee.active)
      .map((employee) => {
        const rows = filtered.filter((reservation) => reservation.employeeId === employee.id);
        return {
          employee,
          count: rows.length,
          revenue: rows.reduce((sum, reservation) => sum + reservation.totalCents, 0),
        };
      })
      .sort((a, b) => b.count - a.count || b.revenue - a.revenue);
  }, [data?.employees, filtered]);

  const editing = editingId
    ? (data?.reservations.find((reservation) => reservation.id === editingId) ?? null)
    : null;

  if (loading || !data) {
    return (
      <div className="panel p-10 text-center text-sm text-[#8b867a]">Carregando indicadores...</div>
    );
  }

  const maxRanking = Math.max(1, ranking[0]?.count ?? 0);
  const paymentRate = totals.total > 0 ? Math.round((totals.paid / totals.total) * 100) : 0;

  return (
    <>
      <PageHeader
        eyebrow="VISÃO GERAL · TEMPORADA 2026"
        title={
          <>
            Celebrações especiais<span className="text-[#a28b63]">.</span>
          </>
        }
        subtitle="Acompanhe reservas, pessoas, faturamento e desempenho da equipe. Canceladas não entram nos indicadores."
        actions={
          <button
            className="btn-primary flex items-center justify-center gap-2"
            onClick={() => {
              setEditingId(null);
              setModalOpen(true);
            }}
          >
            <Plus size={16} /> Nova reserva
          </button>
        }
      />

      <div className="panel p-4 mb-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
          <div>
            <label className="text-[10px] font-semibold text-[#8b867a] block mb-1.5">Evento</label>
            <select className="field" value={eventId} onChange={(event) => setEventId(event.target.value)}>
              <option value="all">Todos os eventos</option>
              {data.events.map((event) => (
                <option key={event.id} value={event.id}>
                  {event.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[10px] font-semibold text-[#8b867a] block mb-1.5">
              Funcionário
            </label>
            <select
              className="field"
              value={employeeId}
              onChange={(event) => setEmployeeId(event.target.value)}
            >
              <option value="all">Todos</option>
              {data.employees.map((employee) => (
                <option key={employee.id} value={employee.id}>
                  {employee.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[10px] font-semibold text-[#8b867a] block mb-1.5">
              Período — de
            </label>
            <input type="date" className="field" value={from} onChange={(event) => setFrom(event.target.value)} />
          </div>
          <div>
            <label className="text-[10px] font-semibold text-[#8b867a] block mb-1.5">até</label>
            <input type="date" className="field" value={to} onChange={(event) => setTo(event.target.value)} />
          </div>
          <label className="flex items-end gap-2 text-xs pb-2.5">
            <input
              type="checkbox"
              checked={includeWaitlist}
              onChange={(event) => setIncludeWaitlist(event.target.checked)}
            />
            Incluir lista de espera
          </label>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3 mb-4">
        <StatCard
          label="Reservas válidas"
          value={String(totals.reservations)}
          sub={`${byEvent.map((item) => `${item.count} ${item.event.name}`).join(' · ')}`}
          icon={Ticket}
        />
        <StatCard
          label="Pessoas confirmadas"
          value={String(totals.people)}
          sub={`${totals.adults} adultos · ${totals.children} crianças · ${totals.courtesy} cortesias`}
          icon={Users}
        />
        <StatCard
          label="Faturamento previsto"
          value={formatMoney(totals.total)}
          sub="Reservas válidas no filtro"
          icon={TrendingUp}
        />
        <StatCard
          label="Recebido"
          value={formatMoney(totals.paid)}
          sub={`${paymentRate}% do previsto`}
          icon={Wallet}
          tone="green"
        />
        <StatCard
          label="Saldo pendente"
          value={formatMoney(totals.balance)}
          sub={totals.review > 0 ? `${totals.review} registro(s) para revisar` : 'Nenhuma pendência de dados'}
          icon={CalendarDays}
          tone={totals.review > 0 ? 'amber' : 'gold'}
        />
      </div>

      {totals.review > 0 && (
        <Link
          href="/reservas?revisao=1"
          className="mb-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 hover:bg-amber-100/70"
        >
          <AlertTriangle size={15} className="mt-0.5 shrink-0" />
          <span>
            <b>{totals.review} reserva(s)</b> têm campos em branco ou texto de pagamento importado da
            planilha. Abra a lista de reservas para revisar. Campo vazio não foi tratado como
            pagamento zero silenciosamente.
          </span>
        </Link>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-[1.45fr_1fr] gap-4 mb-4">
        <div className="panel p-5 md:p-6">
          <div className="flex justify-between items-start mb-5">
            <div>
              <div className="eyebrow">RESULTADO POR EVENTO</div>
              <h2 className="font-semibold mt-1">Reservas e faturamento</h2>
            </div>
            <span className="text-[10px] text-[#aaa394]">Filtro atual</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {byEvent.map(({ event, count, people, total, paid }) => (
              <div
                key={event.id}
                className={`rounded-xl p-4 ${
                  event.name === 'Natal' ? 'bg-[#faf6f2]' : 'bg-[#f5f5ef]'
                }`}
              >
                <div className="flex items-center gap-2 text-xs text-[#8d6e5d]">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      event.name === 'Natal' ? 'bg-[#a75f50]' : 'bg-[#a4a88d]'
                    }`}
                  />
                  {event.name} {event.slug.endsWith('2027') ? '2027' : '2026'}
                </div>
                <div className="text-2xl font-semibold mt-3">{count}</div>
                <div className="text-[10px] text-[#999083]">reservas · {people} pessoas</div>
                <div className="font-semibold text-sm mt-4">{formatMoney(total)}</div>
                <div className="text-[10px] text-[#999083]">{formatMoney(paid)} recebidos</div>
              </div>
            ))}
          </div>
          <div className="mt-5 pt-4 border-t border-[#efede7]">
            <div className="flex justify-between text-xs mb-2">
              <span className="text-[#898477]">Recebimento geral</span>
              <b>{paymentRate}%</b>
            </div>
            <div className="h-2 rounded-full bg-[#efeee8] overflow-hidden">
              <div
                className="h-full bg-[#9b835b] rounded-full"
                style={{ width: `${Math.min(100, paymentRate)}%` }}
              />
            </div>
          </div>
        </div>

        <div className="panel p-5 md:p-6">
          <div className="eyebrow">DESEMPENHO DA EQUIPE</div>
          <h2 className="font-semibold mt-1 mb-1">Ranking de reservas</h2>
          <p className="text-[10px] text-[#999386] mb-5">
            Exclui canceladas e, por padrão, lista de espera.
          </p>
          <div className="space-y-4">
            {ranking.slice(0, 6).map(({ employee, count, revenue }, index) => (
              <div key={employee.id}>
                <div className="flex justify-between items-center mb-2 gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold ${
                        index === 0
                          ? 'bg-[#eee6d7] text-[#806a45]'
                          : 'bg-[#f3f2ed] text-[#8e897d]'
                      }`}
                    >
                      {index + 1}
                    </span>
                    <span className="text-xs font-semibold">{employee.name}</span>
                  </div>
                  <span className="text-xs text-[#8c867a] whitespace-nowrap">
                    {count} reservas · {formatMoney(revenue)}
                  </span>
                </div>
                <div className="h-1.5 bg-[#f1efe9] rounded-full overflow-hidden ml-8">
                  <div
                    className="h-full bg-[#a08a63] rounded-full"
                    style={{ width: `${Math.max(2, (count / maxRanking) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
          <Link
            href="/funcionarios"
            className="text-xs text-[#8b7652] mt-6 flex items-center gap-1 hover:underline"
          >
            Ver equipe completa <ArrowUpRight size={13} />
          </Link>
        </div>
      </div>

      <div className="panel overflow-hidden">
        <div className="p-5 flex flex-wrap justify-between items-center gap-2">
          <div>
            <div className="eyebrow">MOVIMENTAÇÕES</div>
            <h2 className="font-semibold mt-1">Reservas recentes</h2>
          </div>
          <Link href="/reservas" className="btn-quiet">
            Ver todas
          </Link>
        </div>
        {filtered.length === 0 ? (
          <EmptyState
            icon={Ticket}
            title="Nenhuma reserva no filtro"
            description="Ajuste os filtros ou cadastre uma nova reserva para começar."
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
            items={filtered.slice(0, 6)}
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
