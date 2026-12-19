'use client';

import { useMemo, useState } from 'react';
import {
  Archive,
  CalendarClock,
  CalendarDays,
  Layers,
  Plus,
  RefreshCw,
  Tags,
} from 'lucide-react';
import { useApp } from '@/components/app-provider';
import { sessionHasPermission } from '@/lib/security/session-permissions';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard } from '@/components/ui/stat-card';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/feedback';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EventEditionsTable } from '@/components/events/event-editions-table';
import { EventTypesTable } from '@/components/events/event-types-table';
import { EventTypeFormDialog } from '@/components/events/event-type-form-dialog';
import { EventEditionFormDialog } from '@/components/events/event-edition-form-dialog';
import { EventEditionDetails } from '@/components/events/event-edition-details';
import { EventsTabs, type EventsTab } from '@/components/events/events-tabs';
import type { EventRecord, EventStatus, EventTypeRecord } from '@/lib/domain/types';
import {
  EVENT_STATUS_LABELS,
  EVENT_STATUSES,
  eventManagementMetrics,
  sortEditionsForManagement,
} from '@/lib/domain/event-management';
import { currentPeriodEvents, editionYear } from '@/lib/domain/event-period';
import { computeEditionMetrics } from '@/lib/domain/analytics';

export default function EventsPage() {
  const { data, loading, mutate, notify, session } = useApp();
  const canManage = sessionHasPermission(session, 'events.manage');
  const [tab, setTab] = useState<EventsTab>('editions');
  const [typeFilter, setTypeFilter] = useState('all');
  const [yearFilter, setYearFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  const [typeDialogOpen, setTypeDialogOpen] = useState(false);
  const [editingType, setEditingType] = useState<EventTypeRecord | null>(null);
  const [pendingToggle, setPendingToggle] = useState<EventTypeRecord | null>(null);
  const [toggleBusyId, setToggleBusyId] = useState<string | null>(null);

  const [editionDialogOpen, setEditionDialogOpen] = useState(false);
  const [editingEdition, setEditingEdition] = useState<EventRecord | null>(null);
  const [initialTypeId, setInitialTypeId] = useState<string | undefined>();
  const [detailsId, setDetailsId] = useState<string | null>(null);

  const events = useMemo(() => data?.events ?? [], [data?.events]);
  const eventTypes = useMemo(() => data?.eventTypes ?? [], [data?.eventTypes]);

  const sortedEditions = useMemo(() => sortEditionsForManagement(events), [events]);
  const years = useMemo(
    () =>
      [...new Set(events.map(editionYear).filter((year) => year > 0))].sort((a, b) => b - a),
    [events],
  );

  const filteredEditions = useMemo(() => {
    return sortedEditions.filter((event) => {
      if (typeFilter !== 'all' && event.eventTypeId !== typeFilter) return false;
      if (yearFilter !== 'all' && String(editionYear(event)) !== yearFilter) return false;
      if (statusFilter !== 'all' && (event.status ?? 'open') !== statusFilter) return false;
      return true;
    });
  }, [sortedEditions, typeFilter, yearFilter, statusFilter]);

  const reservationCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const reservation of data?.reservations ?? []) {
      counts[reservation.eventId] = (counts[reservation.eventId] ?? 0) + 1;
    }
    return counts;
  }, [data?.reservations]);

  const soldByEvent = useMemo(() => {
    const sold: Record<string, number> = {};
    for (const event of events) {
      sold[event.id] = computeEditionMetrics({
        event,
        reservations: data?.reservations ?? [],
        payments: data?.payments ?? [],
        legacyFinancials: data?.legacyFinancials ?? [],
        snapshots: data?.metricSnapshots ?? [],
      }).soldCents;
    }
    return sold;
  }, [events, data?.reservations, data?.payments, data?.legacyFinancials, data?.metricSnapshots]);

  const editionCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const event of events) {
      if (!event.eventTypeId) continue;
      counts[event.eventTypeId] = (counts[event.eventTypeId] ?? 0) + 1;
    }
    return counts;
  }, [events]);

  const metrics = useMemo(
    () => eventManagementMetrics(events, eventTypes),
    [events, eventTypes],
  );

  const details = detailsId
    ? (events.find((event) => event.id === detailsId) ?? null)
    : null;
  const currentCount = currentPeriodEvents(events).length;

  if (loading || !data) {
    return <LoadingState label="Carregando eventos e edições..." />;
  }

  function openNewEdition(typeId?: string) {
    setEditingEdition(null);
    setInitialTypeId(typeId);
    setEditionDialogOpen(true);
  }

  function openEditEdition(event: EventRecord) {
    setDetailsId(null);
    setEditingEdition(event);
    setInitialTypeId(undefined);
    setEditionDialogOpen(true);
  }

  function openNewType() {
    setEditingType(null);
    setTypeDialogOpen(true);
  }

  async function confirmToggleType() {
    if (!pendingToggle) return;
    const type = pendingToggle;
    setToggleBusyId(type.id);
    try {
      await mutate(`/api/events/types/${type.id}`, 'PATCH', { active: !type.active });
      notify(
        type.active
          ? 'Tipo desativado. Edições e reservas existentes permanecem disponíveis.'
          : 'Tipo reativado.',
      );
    } finally {
      setToggleBusyId(null);
      setPendingToggle(null);
    }
  }

  const editionsPanel = (
    <section className="panel overflow-hidden">
      <div className="p-4 border-b border-line">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="text-[10px] font-semibold text-muted block mb-1.5" htmlFor="filter-type">
              Tipo de evento
            </label>
            <select
              id="filter-type"
              className="field text-xs"
              value={typeFilter}
              onChange={(event) => setTypeFilter(event.target.value)}
            >
              <option value="all">Todos os tipos</option>
              {eventTypes.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[10px] font-semibold text-muted block mb-1.5" htmlFor="filter-year">
              Ano
            </label>
            <select
              id="filter-year"
              className="field text-xs"
              value={yearFilter}
              onChange={(event) => setYearFilter(event.target.value)}
            >
              <option value="all">Todos os anos</option>
              {years.map((year) => (
                <option key={year} value={year}>
                  {year}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              className="text-[10px] font-semibold text-muted block mb-1.5"
              htmlFor="filter-status"
            >
              Estado
            </label>
            <select
              id="filter-status"
              className="field text-xs"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
            >
              <option value="all">Todos os estados</option>
              {EVENT_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {EVENT_STATUS_LABELS[status]}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <button
              type="button"
              className="btn-quiet !py-2 text-xs flex items-center gap-1.5"
              onClick={() => {
                setTypeFilter('all');
                setYearFilter('all');
                setStatusFilter('all');
              }}
            >
              <RefreshCw size={12} /> Limpar filtros
            </button>
          </div>
        </div>
      </div>

      {filteredEditions.length === 0 ? (
        <EmptyState
          icon={CalendarDays}
          title={events.length === 0 ? 'Nenhuma edição cadastrada' : 'Nenhuma edição neste filtro'}
          description={
            events.length === 0
              ? 'Crie uma edição para começar a registrar reservas.'
              : 'Ajuste os filtros para encontrar as edições cadastradas.'
          }
          action={
            canManage ? (
              <button
                type="button"
                className="btn-primary flex items-center gap-2"
                onClick={() => (eventTypes.length === 0 ? openNewType() : openNewEdition())}
              >
                <Plus size={15} /> {eventTypes.length === 0 ? 'Novo tipo de evento' : 'Nova edição'}
              </button>
            ) : undefined
          }
        />
      ) : (
        <>
          <EventEditionsTable
            items={filteredEditions}
            eventTypes={eventTypes}
            reservationCounts={reservationCounts}
            soldByEvent={soldByEvent}
            canManage={canManage}
            onDetails={(event) => setDetailsId(event.id)}
            onEdit={openEditEdition}
          />
          <div className="p-3 border-t border-line text-[11px] text-muted">
            {filteredEditions.length} de {events.length} edição(ões) ·{' '}
            {EVENT_STATUS_LABELS.open.toLowerCase()} primeiro, depois planejamento e histórico.
          </div>
        </>
      )}
    </section>
  );

  const typesPanel = (
    <section className="panel overflow-hidden">
      <div className="p-4 border-b border-line flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="eyebrow">CATÁLOGO REUTILIZÁVEL</div>
          <p className="text-xs text-muted mt-1">
            Um tipo pode ter várias edições. Desativar não apaga edições nem reservas.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            className="btn-primary flex items-center gap-2"
            onClick={openNewType}
          >
            <Plus size={15} /> Novo tipo de evento
          </button>
        )}
      </div>

      {eventTypes.length === 0 ? (
        <EmptyState
          icon={Tags}
          title="Nenhum tipo de evento cadastrado"
          description="Comece criando um tipo de evento para organizar suas edições."
          action={
            canManage ? (
              <button
                type="button"
                className="btn-primary flex items-center gap-2"
                onClick={openNewType}
              >
                <Plus size={15} /> Criar primeiro evento
              </button>
            ) : undefined
          }
        />
      ) : (
        <EventTypesTable
          types={eventTypes}
          editionCounts={editionCounts}
          busyId={toggleBusyId}
          canManage={canManage}
          onEdit={(type) => {
            setEditingType(type);
            setTypeDialogOpen(true);
          }}
          onToggle={(type) => setPendingToggle(type)}
        />
      )}
    </section>
  );

  return (
    <>
      <PageHeader
        eyebrow="GESTÃO DE EVENTOS"
        title={
          <>
            Eventos<span className="text-gold">.</span>
          </>
        }
        subtitle="Gerencie os tipos de eventos e suas edições."
        actions={
          canManage ? (
            <>
              <button
                type="button"
                className="btn-quiet flex items-center gap-2"
                onClick={openNewType}
              >
                <Tags size={14} /> Novo tipo
              </button>
              <button
                type="button"
                className="btn-primary flex items-center gap-2"
                onClick={() => openNewEdition()}
              >
                <Plus size={15} /> Nova edição
              </button>
            </>
          ) : undefined
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 mb-4">
        <StatCard
          label="Tipos ativos"
          value={String(metrics.activeTypes)}
          sub={`${eventTypes.length} tipo(s) cadastrado(s)`}
          icon={Layers}
        />
        <StatCard
          label="Edições abertas"
          value={String(metrics.openEditions)}
          sub={`${currentCount} no período operacional atual`}
          icon={CalendarDays}
          tone="green"
        />
        <StatCard
          label="Em planejamento"
          value={String(metrics.planningEditions)}
          sub="Futuras, fora do histórico"
          icon={CalendarClock}
          tone="gold"
        />
        <StatCard
          label="Edições históricas"
          value={String(metrics.historicalEditions)}
          sub="Encerradas ou arquivadas"
          icon={Archive}
        />
      </div>

      <EventsTabs
        value={tab}
        onChange={setTab}
        editions={editionsPanel}
        types={typesPanel}
      />

      {typeDialogOpen && canManage && (
        <EventTypeFormDialog
          eventType={editingType}
          onClose={() => {
            setTypeDialogOpen(false);
            setEditingType(null);
          }}
          onRequestEdition={(type) => {
            openNewEdition(type.id);
          }}
        />
      )}

      {editionDialogOpen && canManage && (
        <EventEditionFormDialog
          edition={editingEdition}
          initialTypeId={initialTypeId}
          onClose={() => {
            setEditionDialogOpen(false);
            setEditingEdition(null);
            setInitialTypeId(undefined);
          }}
          onSaved={(event) => {
            setTab('editions');
            setDetailsId(event.id);
          }}
        />
      )}

      {details && (
        <EventEditionDetails
          edition={details}
          canManage={canManage}
          onClose={() => setDetailsId(null)}
          onEdit={openEditEdition}
        />
      )}

      <ConfirmDialog
        open={Boolean(pendingToggle)}
        title={pendingToggle?.active ? 'Desativar tipo de evento?' : 'Reativar tipo de evento?'}
        message={
          pendingToggle?.active
            ? 'O tipo deixa de aparecer para novas edições. As edições existentes e suas reservas permanecem disponíveis, inclusive no histórico.'
            : 'O tipo volta a estar disponível para criar novas edições. Nenhuma edição ou reserva é alterada.'
        }
        confirmLabel={pendingToggle?.active ? 'Desativar tipo' : 'Reativar tipo'}
        danger={false}
        onConfirm={confirmToggleType}
        onClose={() => setPendingToggle(null)}
      />
    </>
  );
}
