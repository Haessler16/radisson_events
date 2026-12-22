'use client';

import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import Link from 'next/link';
import {
  AlertTriangle,
  CalendarDays,
  Info,
  Plus,
  Settings2,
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
import { CurrentPeriodModal } from '@/components/events/current-period-modal';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/feedback';
import { formatMoney } from '@/lib/domain/pricing';
import { needsReview } from '@/lib/domain/flags';
import { currentPeriodEvents, eventLabel } from '@/lib/domain/event-period';
import { resolveEventType } from '@/lib/domain/analytics';
import { resolveEventIdentityForEdition } from '@/lib/ui/event-identity';
import { useMotionPreset } from '@/lib/ui/motion';
import { sessionHasPermission } from '@/lib/security/session-permissions';

export default function DashboardPage() {
  const { data, loading, session } = useApp();
  const { staggerItem } = useMotionPreset();
  const canManageReservations = sessionHasPermission(session, 'reservations.manage');
  const canManageEvents = sessionHasPermission(session, 'events.manage');
  const canViewAnalytics = sessionHasPermission(session, 'analytics.view');
  const canViewReservations = sessionHasPermission(session, 'reservations.view');
  const [eventId, setEventId] = useState('all');
  const [includeWaitlist, setIncludeWaitlist] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [periodModalOpen, setPeriodModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Somente o período operacional atual. Resultados de anos anteriores ficam
  // em Análise de eventos, nunca misturados nos indicadores do dashboard.
  const currentEvents = useMemo(
    () => currentPeriodEvents(data?.events ?? []),
    [data?.events],
  );
  const currentEventIds = useMemo(
    () => new Set(currentEvents.map((event) => event.id)),
    [currentEvents],
  );

  const filtered = useMemo(() => {
    const reservations = data?.reservations ?? [];
    return reservations.filter((reservation) => {
      if (!currentEventIds.has(reservation.eventId)) return false;
      if (reservation.canceledAt) return false;
      if (!includeWaitlist && reservation.waitlist) return false;
      if (eventId !== 'all' && reservation.eventId !== eventId) return false;
      return true;
    });
  }, [data?.reservations, currentEventIds, eventId, includeWaitlist]);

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
      review: filtered.filter(needsReview).length,
    };
  }, [filtered]);

  const byEvent = useMemo(() => {
    const eventTypes = data?.eventTypes ?? [];
    return currentEvents.map((event) => {
      const rows = filtered.filter((reservation) => reservation.eventId === event.id);
      return {
        event,
        type: resolveEventType(event, eventTypes),
        identity: resolveEventIdentityForEdition(event, eventTypes),
        count: rows.length,
        people: rows.reduce((sum, reservation) => sum + reservation.guestsTotal, 0),
        total: rows.reduce((sum, reservation) => sum + reservation.totalCents, 0),
        paid: rows.reduce((sum, reservation) => sum + reservation.paidCents, 0),
      };
    });
  }, [currentEvents, filtered, data?.eventTypes]);

  const editing = editingId
    ? (data?.reservations.find((reservation) => reservation.id === editingId) ?? null)
    : null;

  if (loading || !data) {
    return (
      <LoadingState label="Carregando indicadores..." />
    );
  }

  const paymentRate = totals.total > 0 ? Math.round((totals.paid / totals.total) * 100) : 0;

  return (
    <>
      <PageHeader
        eyebrow="VISÃO GERAL · PERÍODO ATUAL"
        title={
          <>
            Celebrações especiais<span className="text-gold">.</span>
          </>
        }
        subtitle="Acompanhe reservas, pessoas, faturamento e pendências de dados do período operacional atual. Canceladas não entram nos indicadores."
        actions={
          <>
            {canViewAnalytics && (
              <Link href="/analise" className="btn-quiet flex items-center gap-2">
                <TrendingUp size={14} /> Comparar anos
              </Link>
            )}
            {canManageReservations && (
              <button
                className="btn-primary flex items-center justify-center gap-2"
                onClick={() => {
                  setEditingId(null);
                  setModalOpen(true);
                }}
              >
                <Plus size={16} /> Nova reserva
              </button>
            )}
          </>
        }
      />

      <div className="panel p-4 mb-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="min-w-0">
            <label className="text-[10px] font-semibold text-muted block mb-1.5">Evento</label>
            <select
              className="field min-w-0"
              value={eventId}
              onChange={(event) => setEventId(event.target.value)}
            >
              <option value="all">Todos os eventos</option>
              {currentEvents.map((event) => (
                <option key={event.id} value={event.id}>
                  {eventLabel(event)}
                </option>
              ))}
            </select>
          </div>
          <label className="group relative flex min-w-0 cursor-pointer items-center gap-2.5 self-end rounded-[10px] border border-line-strong bg-surface px-3 py-2.5 text-xs text-ink-soft sm:min-h-[42px]">
            <input
              type="checkbox"
              className="peer sr-only"
              checked={includeWaitlist}
              onChange={(event) => setIncludeWaitlist(event.target.checked)}
              aria-describedby="waitlist-help"
            />
            <span
              aria-hidden
              className="relative h-5 w-9 shrink-0 rounded-full bg-surface-muted transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-surface after:shadow-sm after:transition-transform peer-checked:bg-gold peer-checked:after:translate-x-4"
            />
            <span className="min-w-0">Incluir lista de espera</span>
            <Info size={14} aria-hidden className="ml-auto shrink-0 text-faint" />
            <span
              id="waitlist-help"
              role="tooltip"
              className="pointer-events-none absolute left-0 top-full z-30 mt-2 w-72 rounded-lg bg-[#2f2c25] px-3 py-2 text-[10px] leading-relaxed text-[#f7f6f2] opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 print:hidden"
            >
              As reservas em lista de espera ficam fora dos indicadores por padrão. Ative para
              incluí-las nos totais, no resumo por evento e na tabela.
            </span>
          </label>
        </div>
      </div>

      <div className="panel p-4 mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="eyebrow">PERÍODO OPERACIONAL</div>
          {currentEvents.length > 0 ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {byEvent.map(({ event, identity }) => (
                <span
                  key={event.id}
                  className={`event-chip event-tone-${identity.key} inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium`}
                >
                  <span className="event-dot h-1.5 w-1.5 rounded-full" aria-hidden />
                  {eventLabel(event)}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted mt-1">Nenhuma edição marcada no período atual.</p>
          )}
        </div>
        {canManageEvents && (
          <button
            className="btn-quiet flex items-center gap-2"
            onClick={() => setPeriodModalOpen(true)}
          >
            <Settings2 size={14} /> Alterar período atual
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 gap-3 mb-4">
        <StatCard
          label="Reservas válidas"
          value={String(totals.reservations)}
          sub={`${byEvent.map((item) => `${item.count} ${eventLabel(item.event)}`).join(' · ')}`}
          icon={Ticket}
        />
        <StatCard
          label="Pessoas confirmadas"
          value={String(totals.people)}
          sub={
            <>
              <span className="text-ink">{totals.adults} adultos · {totals.children} crianças</span>
              <span className="text-faint">{totals.courtesy > 0 ? ` · ${totals.courtesy} cortesias` : ''}</span>
            </>
          }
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
          sub="Total previsto menos recebido"
          icon={CalendarDays}
          tone="gold"
        />
        <StatCard
          label="Itens em revisão"
          value={String(totals.review)}
          sub={totals.review > 0 ? 'Pagamento ou saldo a conferir' : 'Nenhuma pendência de dados'}
          icon={AlertTriangle}
          tone={totals.review > 0 ? 'amber' : 'green'}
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

      <div className="mb-4">
        <div className="panel p-5 md:p-6">
          <div className="flex justify-between items-start mb-5">
            <div>
              <div className="eyebrow">RESULTADO POR EVENTO</div>
              <h2 className="font-semibold mt-1">Reservas e faturamento</h2>
            </div>
            <span className="text-[10px] text-faint">Filtro atual</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {byEvent.map(({ event, type, identity, count, people, total, paid }, index) => (
              <motion.div
                key={event.id}
                {...staggerItem(index)}
                className={`event-card event-tone-${identity.key} card-interactive rounded-xl p-4`}
              >
                <div className="flex items-center gap-2 text-xs text-ink-soft">
                  <span className="event-dot w-2 h-2 rounded-full" aria-hidden />
                  <span className="font-semibold">{eventLabel(event)}</span>
                  <span className={`event-chip rounded-full px-2 py-0.5 text-[10px]`}>
                    {type.name}
                  </span>
                </div>
                <div className="text-2xl font-semibold mt-3">{count}</div>
                <div className="text-[12px] text-muted">reservas · {people} pessoas</div>
                <div className="font-semibold text-lg mt-4">{formatMoney(total)}</div>
                <div className="text-[12px] text-muted">{formatMoney(paid)} recebidos</div>
              </motion.div>
            ))}
          </div>
          <div className="mt-5 pt-4 border-t border-line">
            <div className="flex justify-between text-xs mb-2">
              <span className="text-muted">Recebimento geral</span>
              <b>{paymentRate}%</b>
            </div>
            <div className="h-2 rounded-full bg-surface-muted overflow-hidden">
              <div
                className="h-full bg-gold rounded-full"
                style={{ width: `${Math.min(100, paymentRate)}%` }}
              />
            </div>
          </div>
        </div>

      </div>

      <div className="panel overflow-hidden">
        <div className="p-5 flex flex-wrap justify-between items-center gap-2">
          <div>
            <div className="eyebrow">MOVIMENTAÇÕES</div>
            <h2 className="font-semibold mt-1">Reservas recentes</h2>
          </div>
          {canViewReservations && (
            <Link href="/reservas" className="btn-quiet">
              Ver todas
            </Link>
          )}
        </div>
        {filtered.length === 0 ? (
          <EmptyState
            icon={Ticket}
            title="Nenhuma reserva no filtro"
            description="Ajuste os filtros ou cadastre uma nova reserva para começar."
            action={
              canManageReservations ? (
                <button
                  className="btn-primary flex items-center gap-2"
                  onClick={() => {
                    setEditingId(null);
                    setModalOpen(true);
                  }}
                >
                  <Plus size={15} /> Nova reserva
                </button>
              ) : undefined
            }
          />
        ) : (
          <ReservationTable
            items={filtered.slice(0, 6)}
            onEdit={
              canManageReservations
                ? (reservation) => {
                    setEditingId(reservation.id);
                    setModalOpen(true);
                  }
                : undefined
            }
          />
        )}
      </div>

      {modalOpen && canManageReservations && (
        <ReservationModal
          reservation={editing}
          initialEventId={eventId !== 'all' ? eventId : undefined}
          onClose={() => {
            setModalOpen(false);
            setEditingId(null);
          }}
        />
      )}

      {periodModalOpen && canManageEvents && (
        <CurrentPeriodModal onClose={() => setPeriodModalOpen(false)} />
      )}
    </>
  );
}
