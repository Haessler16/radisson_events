'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  CalendarDays,
  FileSpreadsheet,
  Filter,
  History,
  Lock,
  Plus,
  Search,
  Ticket,
} from 'lucide-react';
import { useApp } from '@/components/app-provider';
import { PageHeader } from '@/components/ui/page-header';
import { ReservationTable } from '@/components/reservations/reservation-table';
import { ReservationPagination } from '@/components/reservations/reservation-pagination';
import { ReservationModal } from '@/components/reservations/reservation-modal';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/feedback';
import { needsReview } from '@/lib/domain/flags';
import {
  currentPeriodEvents,
  eventLabel,
  eventsForYear,
  historicalYears,
  type ReservationPeriod,
} from '@/lib/domain/event-period';
import { DEFAULT_PAGE_SIZE, paginate } from '@/lib/domain/pagination';
import { apiFetch } from '@/lib/client-api';
import { sessionHasPermission } from '@/lib/security/session-permissions';
import { buildReservationTableLookup } from '@/lib/ui/table-view-model';
import { resolveEventIdentityForEdition } from '@/lib/ui/event-identity';
import { useMotionPreset } from '@/lib/ui/motion';
import type { TableMapDTO } from '@/lib/application/tables/dto';

const STATUSES = [
  'Aguardando pagamento',
  'Pagamento parcial',
  'Pago',
  'Cancelado',
  'Lista de espera',
] as const;

function ReservationsContent() {
  const { data, session } = useApp();
  const { layout } = useMotionPreset();
  const canViewTables = sessionHasPermission(session, 'tables.view');
  const canManageReservations = sessionHasPermission(session, 'reservations.manage');
  const canImport = sessionHasPermission(session, 'import.use');
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const [query, setQuery] = useState('');
  const [employeeId, setEmployeeId] = useState('all');
  const [status, setStatus] = useState('all');
  const [reviewOnly, setReviewOnly] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [tableFilter, setTableFilter] = useState<'all' | 'assigned' | 'unassigned'>('all');
  const [tableMaps, setTableMaps] = useState<TableMapDTO[]>([]);
  const [tableDataReady, setTableDataReady] = useState(false);
  const [tableLoadFailed, setTableLoadFailed] = useState(false);

  const period: ReservationPeriod =
    searchParams.get('periodo') === 'historico' ? 'historical' : 'current';
  const eventParam = searchParams.get('eventoId') ?? 'all';
  const yearParamRaw = searchParams.get('ano');
  // Um `ano` presente mas inválido (ex.: "abc") não pode cair no primeiro ano.
  const hasYearParam = yearParamRaw !== null && yearParamRaw !== '';
  const requestedYear =
    hasYearParam && yearParamRaw !== null && /^\d{4}$/.test(yearParamRaw)
      ? Number(yearParamRaw)
      : null;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('revisao') === '1') setReviewOnly(true);
  }, []);

  const events = useMemo(() => data?.events ?? [], [data?.events]);
  const currentEvents = useMemo(() => currentPeriodEvents(events), [events]);
  const years = useMemo(() => historicalYears(events), [events]);

  const yearIsValid = requestedYear !== null && years.includes(requestedYear);
  const selectedYear = yearIsValid
    ? requestedYear
    : hasYearParam
      ? null
      : (years[0] ?? null);
  const activeYear = period === 'historical' ? selectedYear : null;

  const periodEvents = useMemo(() => {
    if (period === 'current') return currentEvents;
    return eventsForYear(events, activeYear);
  }, [period, currentEvents, events, activeYear]);

  const periodEventIds = useMemo(
    () => new Set(periodEvents.map((event) => event.id)),
    [periodEvents],
  );

  const periodReservations = useMemo(
    () => (data?.reservations ?? []).filter((reservation) => periodEventIds.has(reservation.eventId)),
    [data?.reservations, periodEventIds],
  );

  const periodEventIdsKey = useMemo(
    () => periodEvents.map((event) => event.id).sort().join(','),
    [periodEvents],
  );

  useEffect(() => {
    if (!canViewTables) {
      setTableMaps([]);
      setTableDataReady(false);
      setTableLoadFailed(false);
      return;
    }
    const eventIds = periodEventIdsKey ? periodEventIdsKey.split(',') : [];
    if (eventIds.length === 0) {
      setTableMaps([]);
      setTableDataReady(true);
      setTableLoadFailed(false);
      return;
    }
    let cancelled = false;
    setTableDataReady(false);
    setTableLoadFailed(false);
    void Promise.all(
      eventIds.map(async (id) => {
        try {
          return await apiFetch<TableMapDTO>(
            `/api/tables/map?eventId=${encodeURIComponent(id)}`,
          );
        } catch {
          return null;
        }
      }),
    ).then((results) => {
      if (cancelled) return;
      const maps = results.filter((item): item is TableMapDTO => Boolean(item));
      setTableMaps(maps);
      setTableLoadFailed(maps.length !== eventIds.length);
      setTableDataReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [canViewTables, periodEventIdsKey]);

  const tableLookup = useMemo(() => buildReservationTableLookup(tableMaps), [tableMaps]);
  const eventsWithTables = useMemo(
    () => new Set(tableMaps.filter((map) => map.tables.length > 0).map((map) => map.eventId)),
    [tableMaps],
  );

  const eventIsValid = eventParam === 'all' || periodEvents.some((event) => event.id === eventParam);
  // `ano` só faz parte do contexto histórico; no período atual ele é ignorado.
  const yearSelectionInvalid = period === 'historical' && hasYearParam && !yearIsValid;
  const selectionInvalid = !eventIsValid || yearSelectionInvalid;

  const filtered = useMemo(() => {
    if (selectionInvalid) return [];
    const term = query.trim().toLowerCase();
    return periodReservations.filter((reservation) => {
      if (eventParam !== 'all' && reservation.eventId !== eventParam) return false;
      if (
        term &&
        !`${reservation.guestName} ${reservation.phone} ${reservation.bookingCode} ${reservation.employeeName}`
          .toLowerCase()
          .includes(term)
      ) {
        return false;
      }
      if (employeeId !== 'all' && reservation.employeeId !== employeeId) return false;
      if (status !== 'all' && reservation.status !== status) return false;
      if (canViewTables && tableFilter !== 'all') {
        const assigned = Boolean(tableLookup[reservation.id]);
        if (tableFilter === 'assigned' && !assigned) return false;
        if (tableFilter === 'unassigned' && assigned) return false;
      }
      if (reviewOnly && !needsReview(reservation)) return false;
      const day = reservation.createdAt.slice(0, 10);
      if (from && day < from) return false;
      if (to && day > to) return false;
      return true;
    });
  }, [
    periodReservations,
    selectionInvalid,
    eventParam,
    query,
    employeeId,
    status,
    tableFilter,
    canViewTables,
    tableLookup,
    reviewOnly,
    from,
    to,
  ]);

  const pagination = paginate(filtered, { page, pageSize });

  function updateUrl(next: { period: ReservationPeriod; year?: number | null; eventId?: string }) {
    const search = new URLSearchParams();
    if (next.period === 'historical') {
      search.set('periodo', 'historico');
      if (next.year) search.set('ano', String(next.year));
    }
    if (next.eventId && next.eventId !== 'all') search.set('eventoId', next.eventId);
    const queryString = search.toString();
    router.replace(queryString ? `${pathname}?${queryString}` : pathname, { scroll: false });
  }

  function changePeriod(nextPeriod: ReservationPeriod) {
    setPage(1);
    updateUrl({
      period: nextPeriod,
      year: nextPeriod === 'historical' ? selectedYear : null,
      eventId: 'all',
    });
  }

  function changeYear(nextYear: number) {
    setPage(1);
    updateUrl({ period: 'historical', year: nextYear, eventId: 'all' });
  }

  function changeEvent(nextEventId: string) {
    setPage(1);
    updateUrl({ period, year: activeYear, eventId: nextEventId });
  }

  const editing =
    editingId && period === 'current'
      ? (data?.reservations.find((reservation) => reservation.id === editingId) ?? null)
      : null;

  if (!data) {
    return <LoadingState label="Carregando reservas..." />;
  }

  const isHistorical = period === 'historical';
  const noHistoricalData = isHistorical && !selectionInvalid && periodReservations.length === 0;
  const selectedEventMissingTables =
    canViewTables &&
    tableDataReady &&
    !isHistorical &&
    !selectionInvalid &&
    (eventParam === 'all' ? eventsWithTables.size === 0 : !eventsWithTables.has(eventParam));
  const mesasLink =
    eventParam !== 'all' ? `/mesas?eventoId=${encodeURIComponent(eventParam)}` : '/mesas';

  return (
    <>
      <PageHeader
        eyebrow="GESTÃO DE RESERVAS"
        title="Reservas"
        subtitle={
          isHistorical
            ? 'Consulte as reservas de edições anteriores. Os registros históricos são somente leitura nesta tela.'
            : 'Gerencie as reservas dos eventos do período operacional atual.'
        }
        actions={
          <>
            {canImport && (
              <Link href="/importar" className="btn-quiet flex items-center gap-2">
                <FileSpreadsheet size={14} /> Importar planilha
              </Link>
            )}
            {!isHistorical && canManageReservations && (
              <button
                className="btn-primary flex items-center gap-2"
                onClick={() => {
                  setEditingId(null);
                  setModalOpen(true);
                }}
              >
                <Plus size={15} /> Nova reserva
              </button>
            )}
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div
          role="tablist"
          aria-label="Período das reservas"
          className="relative inline-flex rounded-[12px] border border-line-strong bg-surface p-1"
        >
          <button
            role="tab"
            aria-selected={!isHistorical}
            className={`relative flex items-center rounded-[9px] px-3 py-2 text-xs transition-colors ${
              !isHistorical
                ? 'text-on-accent font-semibold'
                : 'text-ink-soft hover:bg-surface-soft'
            }`}
            onClick={() => changePeriod('current')}
          >
            {!isHistorical && (
              <motion.span
                layoutId="reservations-period-indicator"
                className="absolute inset-0 rounded-[9px] bg-gold"
                transition={layout}
                aria-hidden
              />
            )}
            <span className="relative z-10 flex items-center gap-1.5">
              <CalendarDays size={14} /> Período atual
            </span>
          </button>
          <button
            role="tab"
            aria-selected={isHistorical}
            className={`relative flex items-center rounded-[9px] px-3 py-2 text-xs transition-colors ${
              isHistorical
                ? 'text-on-accent font-semibold'
                : 'text-ink-soft hover:bg-surface-soft'
            }`}
            onClick={() => changePeriod('historical')}
          >
            {isHistorical && (
              <motion.span
                layoutId="reservations-period-indicator"
                className="absolute inset-0 rounded-[9px] bg-gold"
                transition={layout}
                aria-hidden
              />
            )}
            <span className="relative z-10 flex items-center gap-1.5">
              <History size={14} /> Histórico
            </span>
          </button>
        </div>

        {isHistorical && (
          <label className="flex items-center gap-2 text-[10px] font-semibold text-muted">
            <span>Ano</span>
            <select
              className="field !w-auto !py-2 text-xs"
              value={selectedYear ?? ''}
              onChange={(event) => changeYear(Number(event.target.value))}
              disabled={years.length === 0}
              aria-label="Selecionar ano histórico"
            >
              {years.length === 0 && <option value="">Sem anos disponíveis</option>}
              {selectedYear === null && hasYearParam && <option value="">Ano inválido</option>}
              {years.map((year) => (
                <option key={year} value={year}>
                  {year}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <section className="panel p-4 mb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="eyebrow">
              {isHistorical ? `HISTÓRICO · ${activeYear ?? '—'}` : 'PERÍODO OPERACIONAL ATUAL'}
            </div>
            <p className="text-xs text-muted mt-1">
              {periodEvents.length} edição(ões) · {periodReservations.length} reserva(s)
              {isHistorical && (
                <span className="inline-flex items-center gap-1 ml-2 text-[10px] text-faint">
                  <Lock size={11} /> consulta
                </span>
              )}
            </p>
          </div>
          {isHistorical && (
            <Link href="/analise" className="btn-quiet flex items-center gap-2 !py-2 text-xs">
              <History size={13} /> Comparar anos em Análise
            </Link>
          )}
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5">
          <button
            aria-pressed={eventParam === 'all'}
            className={`event-tone-neutral inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] transition ${
              eventParam === 'all'
                ? 'event-chip event-option-selected font-semibold'
                : 'border-line-strong bg-surface text-ink-soft hover:bg-surface-soft'
            }`}
            onClick={() => changeEvent('all')}
          >
            Todos os eventos
          </button>
          {periodEvents.map((event) => {
            const identity = resolveEventIdentityForEdition(event, data.eventTypes);
            const selected = eventParam === event.id;
            return (
              <button
                key={event.id}
                aria-pressed={selected}
                className={`event-tone-${identity.key} inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] transition ${
                  selected
                    ? 'event-chip event-option-selected font-semibold'
                    : 'border-line-strong bg-surface text-ink-soft hover:bg-surface-soft'
                }`}
                onClick={() => changeEvent(event.id)}
              >
                <span className="event-dot h-1.5 w-1.5 rounded-full" aria-hidden />
                {eventLabel(event)}
              </button>
            );
          })}
          {periodEvents.length === 0 && (
            <span className="text-[11px] text-faint">
              {isHistorical
                ? 'Nenhuma edição cadastrada para este ano.'
                : 'Nenhuma edição marcada no período atual.'}
            </span>
          )}
        </div>
      </section>

      {selectedEventMissingTables && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface-soft px-4 py-3 text-xs text-muted">
          <span>
            Nenhuma mesa configurada para{' '}
            {eventParam === 'all' ? 'os eventos do período atual' : 'esta edição'}. As reservas
            continuam disponíveis normalmente.
            {tableLoadFailed && ' Não foi possível verificar todas as edições.'}
          </span>
          <Link href={mesasLink} className="btn-quiet !py-2 text-xs">
            Configurar mesas
          </Link>
        </div>
      )}

      {selectionInvalid && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <span>
            O ano ou a edição informados na URL não são válidos neste período. Nada foi exibido
            para evitar misturar reservas de outros períodos.
          </span>
          <button
            className="btn-quiet !py-2 text-xs"
            onClick={() =>
              updateUrl({
                period: 'current',
                eventId: 'all',
              })
            }
          >
            Ir para o período atual
          </button>
        </div>
      )}

      <section className="panel p-4 mb-4">
        <div
          className={`grid grid-cols-1 md:grid-cols-2 ${
            canViewTables ? 'xl:grid-cols-5' : 'xl:grid-cols-4'
          } gap-3`}
        >
          <div className="relative min-w-0">
            <Search
              size={16}
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint"
            />
            <input
              className="field min-w-0 !pl-11 text-sm"
              placeholder="Buscar por hóspede, telefone, reserva ou funcionário..."
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(1);
              }}
              aria-label="Buscar reservas"
            />
          </div>
          <select
            className="field min-w-0 text-sm"
            value={employeeId}
            onChange={(event) => {
              setEmployeeId(event.target.value);
              setPage(1);
            }}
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
            onChange={(event) => {
              setStatus(event.target.value);
              setPage(1);
            }}
            aria-label="Filtrar por status"
          >
            <option value="all">Todos os status</option>
            {STATUSES.map((statusValue) => (
              <option key={statusValue} value={statusValue}>
                {statusValue}
              </option>
            ))}
          </select>
          {canViewTables && (
            <select
              className="field min-w-0 text-sm"
              value={tableFilter}
              onChange={(event) => {
                setTableFilter(event.target.value as 'all' | 'assigned' | 'unassigned');
                setPage(1);
              }}
              aria-label="Filtrar reservas por mesa"
            >
              <option value="all">Mesa: todas</option>
              <option value="assigned">Com mesa</option>
              <option value="unassigned">Sem mesa</option>
            </select>
          )}
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={reviewOnly}
              onChange={(event) => {
                setReviewOnly(event.target.checked);
                setPage(1);
              }}
            />
            <span className="flex items-center gap-1.5">
              <Filter size={13} /> Somente pendências de revisão
            </span>
          </label>
          <div className="min-w-0">
            <label className="text-[10px] font-semibold text-muted block mb-1.5">Período — de</label>
            <input
              type="date"
              className="field text-sm"
              value={from}
              onChange={(event) => {
                setFrom(event.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="min-w-0">
            <label className="text-[10px] font-semibold text-muted block mb-1.5">até</label>
            <input
              type="date"
              className="field text-sm"
              value={to}
              onChange={(event) => {
                setTo(event.target.value);
                setPage(1);
              }}
            />
          </div>
        </div>
      </section>

      <div className="panel overflow-hidden">
        <div className="p-4 flex flex-wrap justify-between gap-2 border-b border-line">
          <span className="text-xs text-muted">
            {filtered.length} registro(s) encontrados · {periodReservations.length} no período
          </span>
          {reviewOnly && (
            <span className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-full px-2 py-1">
              Exibindo apenas registros sinalizados
            </span>
          )}
        </div>

        {filtered.length === 0 ? (
          noHistoricalData ? (
            <EmptyState
              icon={History}
              title="Não há reservas históricas para este período"
              description="Selecione outro ano para consultar seus registros."
              action={
                years.length > 1 ? (
                  <select
                    className="field !w-auto text-xs"
                    value={selectedYear ?? ''}
                    onChange={(event) => changeYear(Number(event.target.value))}
                    aria-label="Selecionar outro ano"
                  >
                    {years.map((year) => (
                      <option key={year} value={year}>
                        {year}
                      </option>
                    ))}
                  </select>
                ) : undefined
              }
            />
          ) : (
            <EmptyState
              icon={Ticket}
              title="Nenhuma reserva encontrada"
              description={
                isHistorical
                  ? 'Ajuste a busca, o evento ou os filtros aplicados ao histórico.'
                  : 'Ajuste a busca e os filtros. Se ainda não houver reservas no período atual, cadastre a primeira.'
              }
              action={
                !isHistorical && canManageReservations ? (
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
          )
        ) : (
          <>
            <ReservationTable
              items={pagination.data}
              showTableColumn={canViewTables}
              tableByReservation={tableLookup}
              onEdit={
                isHistorical || !canManageReservations
                  ? undefined
                  : (reservation) => {
                      setEditingId(reservation.id);
                      setModalOpen(true);
                    }
              }
            />
            <ReservationPagination
              total={pagination.total}
              firstItem={pagination.firstItem}
              lastItem={pagination.lastItem}
              currentPage={pagination.currentPage}
              totalPages={pagination.totalPages}
              pageSize={pageSize}
              onPageChange={(nextPage) => setPage(nextPage)}
              onPageSizeChange={(nextPageSize) => {
                setPageSize(nextPageSize);
                setPage(1);
              }}
            />
          </>
        )}
      </div>

      {modalOpen && !isHistorical && canManageReservations && (
        <ReservationModal
          reservation={editing}
          initialEventId={eventParam !== 'all' ? eventParam : undefined}
          onClose={() => {
            setModalOpen(false);
            setEditingId(null);
          }}
        />
      )}
    </>
  );
}

export default function ReservationsPage() {
  return (
    <Suspense fallback={<LoadingState label="Carregando reservas..." />}>
      <ReservationsContent />
    </Suspense>
  );
}
