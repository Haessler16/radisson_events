'use client';

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  CalendarDays,
  CheckCircle2,
  CircleDot,
  LayoutGrid,
  List,
  Loader2,
  Map as MapIcon,
  MapPin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useApp } from '@/components/app-provider';
import { PageHeader } from '@/components/ui/page-header';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorBanner, Skeleton } from '@/components/ui/feedback';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Modal } from '@/components/ui/modal';
import { TableMap } from '@/components/tables/table-map';
import { TableList } from '@/components/tables/table-list';
import { TableDrawer } from '@/components/tables/table-drawer';
import { TableFormDialog } from '@/components/tables/table-form-dialog';
import {
  TableBulkDialog,
  type BulkTableCreateInput,
} from '@/components/tables/table-bulk-dialog';
import { TableDeleteDialog } from '@/components/tables/table-delete-dialog';
import { AssignDialog } from '@/components/tables/assign-dialog';
import { ApiError, apiFetch } from '@/lib/client-api';
import { sessionHasPermission } from '@/lib/security/session-permissions';
import { AccessDenied } from '@/components/ui/access-denied';
import type {
  AssignReservationResultDTO,
  ReopenCheckoutResultDTO,
  TableAssignmentDTO,
  TableDTO,
  TableMapDTO,
  TableMapTableDTO,
} from '@/lib/application/tables/dto';
import type { TableType } from '@/lib/domain/tables';
import {
  applyLayoutPreview,
  initialLayoutDraftState,
  layoutDraftReducer,
  type TableLayoutPosition,
} from '@/lib/ui/table-layout-state';
import {
  BULK_DELETE_CONFLICT_MESSAGE,
  TABLE_ARRIVAL_FILTER_OPTIONS,
  TABLE_STATUS_FILTER_OPTIONS,
  TABLE_TYPE_FILTER_OPTIONS,
  buildTableListRows,
  countTableListRowsByArrival,
  countTableStatuses,
  filterTableListRows,
  filterTables,
  listAssignableReservations,
  operationalTableEvents,
  planAutoLayout,
  tableEventLabel,
  type AssignableReservationOption,
  type AutoLayoutItem,
  type TableArrivalFilter,
  type TableListRow,
  type TableStatusFilter,
  type TableTypeFilter,
  type TableViewMode,
} from '@/lib/ui/table-view-model';

type FormState =
  | { mode: 'create' }
  | { mode: 'edit'; table: TableMapTableDTO }
  | null;

type AssignDialogState =
  | { mode: 'add'; initialTableId: string }
  | {
      mode: 'move';
      reservation: AssignableReservationOption;
      currentTableId: string;
    }
  | null;

function MesasSkeleton() {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="space-y-4">
      <span className="sr-only">Carregando mesas...</span>
      <Skeleton className="h-16 rounded-2xl" />
      <Skeleton className="h-20 rounded-2xl" />
      <Skeleton className="h-14 rounded-2xl" />
      <Skeleton className="h-[420px] rounded-2xl" />
    </div>
  );
}

function shapeClass(tableType: TableType, size: 'mini' | 'full' = 'mini'): string {
  if (size === 'mini') {
    return tableType === 'two'
      ? 'h-9 w-9 rounded-full'
      : tableType === 'four'
        ? 'h-10 w-10 rounded-lg'
        : 'h-12 w-12 rounded-xl';
  }
  return tableType === 'two'
    ? 'h-14 w-14 rounded-full'
    : tableType === 'four'
      ? 'h-16 w-16 rounded-lg'
      : 'h-20 w-20 rounded-xl';
}

function AutoLayoutPreview({
  items,
  tables,
}: {
  items: AutoLayoutItem[];
  tables: TableMapTableDTO[];
}) {
  const byId = useMemo(() => new Map(tables.map((table) => [table.id, table])), [tables]);
  return (
    <div className="relative h-56 w-full overflow-hidden rounded-2xl border border-line bg-surface-soft sm:h-64">
      <div className="absolute inset-4 sm:inset-6">
        {items.map((item) => {
          const table = byId.get(item.tableId);
          if (!table) return null;
          return (
            <div
              key={item.tableId}
              className="absolute"
              style={{
                left: `${item.positionX * 100}%`,
                top: `${item.positionY * 100}%`,
                transform: 'translate(-50%, -50%)',
              }}
            >
              <div
                className={`flex items-center justify-center border-2 border-gold bg-surface text-xs font-bold text-ink shadow-sm ${shapeClass(
                  table.tableType,
                )}`}
              >
                {item.tableNumber}
              </div>
            </div>
          );
        })}
        {items.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-faint">
            Nenhuma mesa ativa para distribuir.
          </div>
        )}
      </div>
    </div>
  );
}

export default function MesasClient() {
  const { data, session, loading, notify, actor } = useApp();
  const router = useRouter();
  const searchParams = useSearchParams();
  const canView = sessionHasPermission(session, 'tables.view');
  const canManage = sessionHasPermission(session, 'tables.manage');

  const events = useMemo(
    () => operationalTableEvents(data?.events ?? []),
    [data?.events],
  );
  const initialEventParam = searchParams.get('eventoId');
  const initialTableParam = searchParams.get('mesa');

  const [eventId, setEventId] = useState('');
  const [view, setView] = useState<TableViewMode>('map');
  const [statusFilter, setStatusFilter] = useState<TableStatusFilter>('all');
  const [typeFilter, setTypeFilter] = useState<TableTypeFilter>('all');
  const [arrivalFilter, setArrivalFilter] = useState<TableArrivalFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [map, setMap] = useState<TableMapDTO | null>(null);
  const [mapLoading, setMapLoading] = useState(true);
  const [mapError, setMapError] = useState('');
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [highlightReservationId, setHighlightReservationId] = useState<string | null>(null);
  const [layoutState, dispatchLayout] = useReducer(
    layoutDraftReducer,
    initialLayoutDraftState,
  );

  const [formState, setFormState] = useState<FormState>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [pendingToggleTable, setPendingToggleTable] = useState<TableMapTableDTO | null>(null);
  const [pendingUnassign, setPendingUnassign] = useState<TableAssignmentDTO | null>(null);
  const [assignDialog, setAssignDialog] = useState<AssignDialogState>(null);
  const [busyAssignmentIds, setBusyAssignmentIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [reopenTarget, setReopenTarget] = useState<TableAssignmentDTO | null>(null);
  const [reopenReason, setReopenReason] = useState('');
  const [reopenError, setReopenError] = useState('');
  const [reopenBusy, setReopenBusy] = useState(false);

  const [autoLayoutOpen, setAutoLayoutOpen] = useState(false);
  const [autoLayoutItems, setAutoLayoutItems] = useState<AutoLayoutItem[]>([]);
  const [autoLayoutBusy, setAutoLayoutBusy] = useState(false);
  const [autoLayoutError, setAutoLayoutError] = useState('');

  const loadSeq = useRef(0);
  const openedInitialTableRef = useRef<string | null>(null);
  const arrivalLocksRef = useRef<Set<string>>(new Set());

  // Em telas pequenas a lista é a alternativa prática; o mapa continua disponível.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.matchMedia('(max-width: 767px)').matches) setView('list');
  }, []);

  // Debounce da busca: nenhuma consulta por tecla e filtro local sobre o mapa.
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(searchInput), 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!events.length) {
      setEventId('');
      return;
    }
    const fromUrl = initialEventParam
      ? events.find((event) => event.id === initialEventParam)
      : undefined;
    if (fromUrl) {
      setEventId((current) => (current === fromUrl.id ? current : fromUrl.id));
      return;
    }
    setEventId((current) =>
      current && events.some((event) => event.id === current) ? current : events[0].id,
    );
  }, [events, initialEventParam]);

  const loadMap = useCallback(
    async (id: string, silent = false): Promise<void> => {
      if (!id) return;
      const seq = ++loadSeq.current;
      if (!silent) {
        setMapLoading(true);
        setMapError('');
      }
      try {
        const result = await apiFetch<TableMapDTO>(
          `/api/tables/map?eventId=${encodeURIComponent(id)}`,
        );
        if (seq !== loadSeq.current) return;
        setMap(result);
        setMapError('');
      } catch (requestError) {
        if (seq !== loadSeq.current) return;
        const message =
          requestError instanceof Error
            ? requestError.message
            : 'Não foi possível carregar as mesas.';
        setMapError(message);
        if (!silent) notify(message, 'error');
      } finally {
        if (seq === loadSeq.current) setMapLoading(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    if (!eventId) return;
    setMap(null);
    setSelectedTableId(null);
    setHighlightReservationId(null);
    setFormState(null);
    setBulkOpen(false);
    setDeleteOpen(false);
    setPendingToggleTable(null);
    setPendingUnassign(null);
    setAssignDialog(null);
    setAutoLayoutOpen(false);
    setReopenTarget(null);
    setReopenReason('');
    setReopenError('');
    setReopenBusy(false);
    setArrivalFilter('all');
    arrivalLocksRef.current.clear();
    setBusyAssignmentIds(new Set());
    dispatchLayout({ type: 'saved' });
    void loadMap(eventId, false);
  }, [eventId, loadMap]);

  useEffect(() => {
    if (!map || !initialTableParam) return;
    const key = `${eventId}:${initialTableParam}`;
    if (openedInitialTableRef.current === key) return;
    if (map.tables.some((table) => table.id === initialTableParam)) {
      setSelectedTableId(initialTableParam);
      openedInitialTableRef.current = key;
    } else if (!mapLoading) {
      openedInitialTableRef.current = key;
    }
  }, [map, mapLoading, initialTableParam, eventId]);

  const tableRequest = useCallback(
    async <T,>(path: string, method: string, body?: unknown): Promise<T> =>
      apiFetch<T>(
        path,
        {
          method,
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        { employeeId: actor.employeeId, label: actor.label },
      ),
    [actor.employeeId, actor.label],
  );

  const effectiveTables = useMemo(
    () => applyLayoutPreview(map?.tables ?? [], layoutState.preview),
    [map, layoutState.preview],
  );
  const activeTables = useMemo(
    () => effectiveTables.filter((table) => table.active),
    [effectiveTables],
  );
  const selectedTable = useMemo(
    () => effectiveTables.find((table) => table.id === selectedTableId) ?? null,
    [effectiveTables, selectedTableId],
  );
  const filteredTables = useMemo(
    () =>
      filterTables(effectiveTables, {
        status: statusFilter,
        type: typeFilter,
        search: debouncedSearch,
      }),
    [effectiveTables, statusFilter, typeFilter, debouncedSearch],
  );
  const mapTables = useMemo(
    () => filteredTables.filter((table) => table.active),
    [filteredTables],
  );
  const listRows = useMemo(() => buildTableListRows(effectiveTables), [effectiveTables]);
  const searchedListRows = useMemo(
    () => filterTableListRows(listRows, { arrival: 'all', search: debouncedSearch }),
    [listRows, debouncedSearch],
  );
  const arrivalCounts = useMemo(
    () => countTableListRowsByArrival(searchedListRows),
    [searchedListRows],
  );
  const visibleListRows = useMemo(
    () =>
      filterTableListRows(searchedListRows, { arrival: arrivalFilter, search: '' }),
    [searchedListRows, arrivalFilter],
  );
  const counts = useMemo(() => countTableStatuses(effectiveTables), [effectiveTables]);
  const assignedReservationIds = useMemo(
    () =>
      new Set(
        (map?.tables ?? []).flatMap((table) =>
          table.assignments.map((assignment) => assignment.reservationId),
        ),
      ),
    [map],
  );
  const assignableReservations = useMemo(
    () =>
      eventId
        ? listAssignableReservations(data?.reservations ?? [], {
            eventId,
            assignedReservationIds,
          })
        : [],
    [data?.reservations, eventId, assignedReservationIds],
  );
  const currentEvent = events.find((event) => event.id === eventId) ?? null;
  const currentEventLabel = currentEvent ? tableEventLabel(currentEvent) : undefined;
  const hasActiveFilters =
    searchInput.trim().length > 0 ||
    (view === 'list'
      ? arrivalFilter !== 'all'
      : statusFilter !== 'all' || typeFilter !== 'all');
  const visibleCount = view === 'list' ? visibleListRows.length : filteredTables.length;
  const totalCount = view === 'list' ? listRows.length : effectiveTables.length;
  const noResults = view === 'list' ? visibleListRows.length === 0 : filteredTables.length === 0;

  function clearSearch() {
    setSearchInput('');
    setDebouncedSearch('');
  }

  function clearFilters() {
    setStatusFilter('all');
    setTypeFilter('all');
    setArrivalFilter('all');
    setSearchInput('');
    setDebouncedSearch('');
  }

  function handleViewRow(row: TableListRow) {
    setHighlightReservationId(row.assignment?.reservationId ?? null);
    setSelectedTableId(row.table.id);
  }

  function closeDrawer() {
    setSelectedTableId(null);
    setHighlightReservationId(null);
  }

  function changeEvent(nextId: string) {
    if (nextId === eventId) return;
    setEventId(nextId);
    setSelectedTableId(null);
    openedInitialTableRef.current = null;
    const params = new URLSearchParams(searchParams.toString());
    params.set('eventoId', nextId);
    params.delete('mesa');
    router.replace(`/mesas?${params.toString()}`, { scroll: false });
  }

  async function handleMoveTable(item: TableLayoutPosition) {
    if (!canManage || !eventId) return;
    dispatchLayout({ type: 'saving', items: [item] });
    try {
      await tableRequest('/api/tables/layout', 'PATCH', {
        eventId,
        items: [item],
      });
      await loadMap(eventId, true);
      dispatchLayout({ type: 'saved' });
      notify('Posição da mesa salva.');
    } catch (requestError) {
      const message =
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível salvar o layout.';
      dispatchLayout({ type: 'failed', message });
      notify(message, 'error');
    }
  }

  async function handleCreateTable(input: {
    tableNumber: number;
    tableType: TableType;
    capacity: number;
    rotation: number;
  }) {
    if (!eventId) return;
    const pseudo = [
      ...effectiveTables
        .filter((table) => table.active)
        .map((table) => ({
          id: table.id,
          tableNumber: table.tableNumber,
          active: table.active,
          rotation: table.rotation,
        })),
      {
        id: '__new__',
        tableNumber: input.tableNumber,
        active: true,
        rotation: input.rotation,
      },
    ];
    const planned = planAutoLayout(pseudo).find((item) => item.tableId === '__new__');
    const positionX = planned?.positionX ?? 0.5;
    const positionY = planned?.positionY ?? 0.5;
    const result = await tableRequest<{ table: TableDTO }>('/api/tables', 'POST', {
      eventId,
      tableNumber: input.tableNumber,
      tableType: input.tableType,
      capacity: input.capacity,
      positionX,
      positionY,
      rotation: input.rotation,
    });
    await loadMap(eventId, true);
    setSelectedTableId(result.table.id);
    notify('Mesa adicionada.');
  }

  async function handleBulkCreate(tables: BulkTableCreateInput[]) {
    if (!eventId) return;
    const result = await tableRequest<{
      eventId: string;
      tables: TableDTO[];
      createdCount: number;
    }>('/api/tables/bulk', 'POST', {
      eventId,
      tables,
    });
    await loadMap(eventId, true);
    notify(`${result.createdCount} mesa(s) adicionada(s).`);
  }

  async function handleBulkDelete(tableIds: string[]) {
    if (!eventId) return;
    let result: { eventId: string; deletedCount: number };
    try {
      result = await tableRequest<{ eventId: string; deletedCount: number }>(
        '/api/tables/delete',
        'POST',
        {
          eventId,
          tableIds,
        },
      );
    } catch (requestError) {
      // Conflito concorrente: o servidor não excluiu nenhuma mesa. Atualiza o
      // mapa para refletir as reservas atribuídas nesse intervalo e deixa o
      // diálogo remover da seleção as mesas que deixaram de ser elegíveis.
      if (requestError instanceof ApiError && requestError.code === 'TABLE_HAS_ASSIGNMENTS') {
        await loadMap(eventId, true);
        throw new Error(BULK_DELETE_CONFLICT_MESSAGE);
      }
      throw requestError;
    }
    if (selectedTableId && tableIds.includes(selectedTableId)) {
      setSelectedTableId(null);
    }
    await loadMap(eventId, true);
    notify(`${result.deletedCount} mesa(s) excluída(s).`);
  }

  async function handleEditTable(
    table: TableMapTableDTO,
    input: {
      tableNumber: number;
      tableType: TableType;
      capacity: number;
      rotation: number;
    },
  ) {
    if (!eventId) return;
    try {
      await tableRequest(`/api/tables/${table.id}`, 'PATCH', {
        eventId,
        tableNumber: input.tableNumber,
        tableType: input.tableType,
        capacity: input.capacity,
        active: table.active,
      });
      if (input.rotation !== table.rotation) {
        await tableRequest('/api/tables/layout', 'PATCH', {
          eventId,
          items: [
            {
              tableId: table.id,
              positionX: table.positionX,
              positionY: table.positionY,
              rotation: input.rotation,
            },
          ],
        });
      }
      await loadMap(eventId, true);
      notify('Mesa atualizada.');
    } catch (requestError) {
      await loadMap(eventId, true).catch(() => undefined);
      throw requestError;
    }
  }

  async function handleFormSubmit(input: {
    tableNumber: number;
    tableType: TableType;
    capacity: number;
    rotation: number;
  }) {
    if (!formState) return;
    if (formState.mode === 'create') {
      await handleCreateTable(input);
    } else {
      await handleEditTable(formState.table, input);
    }
  }

  function handleToggleActive(table: TableMapTableDTO) {
    if (!canManage) return;
    if (table.active && (table.assignments.length > 0 || table.occupancy.assignedPeople > 0)) {
      notify('A mesa possui reservas atribuídas e não pode ser desativada ou excluída.', 'error');
      return;
    }
    setPendingToggleTable(table);
  }

  async function confirmToggleActive() {
    if (!pendingToggleTable) return;
    const table = pendingToggleTable;
    const nextActive = !table.active;
    await tableRequest(`/api/tables/${table.id}`, 'PATCH', {
      eventId: table.eventId,
      active: nextActive,
    });
    await loadMap(eventId, true);
    notify(nextActive ? 'Mesa reativada.' : 'Mesa desativada.');
  }

  async function confirmUnassign() {
    if (!pendingUnassign) return;
    const assignment = pendingUnassign;
    await tableRequest('/api/tables/unassign', 'POST', {
      reservationId: assignment.reservationId,
      eventId: assignment.eventId,
    });
    await loadMap(eventId, true);
    notify('Reserva desasignada da mesa.');
  }

  async function handleArrivalAction(
    assignment: TableAssignmentDTO,
    path: string,
    body: Record<string, unknown>,
    successMessage: string,
    duplicateMessage: string,
    duplicateFlag: 'alreadyCheckedIn' | 'alreadyCheckedOut',
  ) {
    if (!canManage) return;
    const lockKey = assignment.id;
    if (arrivalLocksRef.current.has(lockKey)) return;
    arrivalLocksRef.current.add(lockKey);
    setBusyAssignmentIds((current) => new Set(current).add(lockKey));
    try {
      const result = await tableRequest<Record<string, unknown>>(path, 'POST', {
        reservationId: assignment.reservationId,
        eventId: assignment.eventId,
        ...body,
      });
      // A UI só reflete o novo estado depois da confirmação do servidor.
      await loadMap(assignment.eventId, true);
      const duplicate = result[duplicateFlag] === true;
      notify(duplicate ? duplicateMessage : successMessage, duplicate ? 'info' : 'success');
    } catch (requestError) {
      await loadMap(assignment.eventId, true).catch(() => undefined);
      notify(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível registrar a movimentação de chegada.',
        'error',
      );
    } finally {
      arrivalLocksRef.current.delete(lockKey);
      setBusyAssignmentIds((current) => {
        const next = new Set(current);
        next.delete(lockKey);
        return next;
      });
    }
  }

  async function handleCheckIn(assignment: TableAssignmentDTO) {
    await handleArrivalAction(
      assignment,
      '/api/tables/check-in',
      {},
      'Check-in registrado com sucesso.',
      'Check-in já estava registrado para esta reserva.',
      'alreadyCheckedIn',
    );
  }

  async function handleCheckOut(assignment: TableAssignmentDTO) {
    await handleArrivalAction(
      assignment,
      '/api/tables/check-out',
      {},
      'Checkout registrado com sucesso.',
      'Checkout já estava registrado para esta reserva.',
      'alreadyCheckedOut',
    );
  }

  function openReopenDialog(assignment: TableAssignmentDTO) {
    if (!canManage) return;
    setReopenTarget(assignment);
    setReopenReason('');
    setReopenError('');
  }

  function closeReopenDialog() {
    if (reopenBusy) return;
    setReopenTarget(null);
    setReopenReason('');
    setReopenError('');
  }

  async function confirmReopenCheckout() {
    if (!reopenTarget || !canManage || reopenBusy) return;
    const reason = reopenReason.trim();
    if (reason.length < 5) {
      setReopenError('Informe um motivo com pelo menos 5 caracteres para reabrir o checkout.');
      return;
    }
    if (reason.length > 500) {
      setReopenError('O motivo deve ter no máximo 500 caracteres.');
      return;
    }
    const lockKey = reopenTarget.id;
    if (arrivalLocksRef.current.has(lockKey)) return;
    arrivalLocksRef.current.add(lockKey);
    setReopenBusy(true);
    setBusyAssignmentIds((current) => new Set(current).add(lockKey));
    setReopenError('');
    try {
      await tableRequest<ReopenCheckoutResultDTO>('/api/tables/reopen', 'POST', {
        reservationId: reopenTarget.reservationId,
        eventId: reopenTarget.eventId,
        reason,
      });
      await loadMap(reopenTarget.eventId, true);
      setReopenTarget(null);
      setReopenReason('');
      notify('Checkout reaberto com auditoria.');
    } catch (requestError) {
      setReopenError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível reabrir o checkout.',
      );
    } finally {
      arrivalLocksRef.current.delete(lockKey);
      setBusyAssignmentIds((current) => {
        const next = new Set(current);
        next.delete(lockKey);
        return next;
      });
      setReopenBusy(false);
    }
  }

  function openAssignFromTable(table: TableMapTableDTO) {
    if (!canManage) return;
    setAssignDialog({ mode: 'add', initialTableId: table.id });
  }

  function openChangeTable(assignment: TableAssignmentDTO) {
    if (!canManage) return;
    const reservation = assignment.reservation;
    setAssignDialog({
      mode: 'move',
      currentTableId: assignment.tableId,
      reservation: {
        id: reservation.id,
        eventId: reservation.eventId,
        guestName: reservation.guestName,
        bookingCode: reservation.bookingCode,
        adults: reservation.adults,
        children: reservation.children,
        courtesy: reservation.courtesy,
        totalGuests: reservation.totalGuests,
      },
    });
  }

  async function handleAssignConfirm(input: { reservationId: string; tableId: string }) {
    const mode = assignDialog?.mode ?? 'add';
    const result = await tableRequest<AssignReservationResultDTO>(
      '/api/tables/assign',
      'POST',
      input,
    );
    await loadMap(eventId, true);
    notify(
      mode === 'move' || result.previousTableId
        ? 'Reserva movida para a nova mesa.'
        : 'Reserva atribuída à mesa.',
    );
  }

  function openAutoLayout() {
    const items = planAutoLayout(effectiveTables);
    if (items.length === 0) {
      notify('Nenhuma mesa ativa para distribuir.', 'info');
      return;
    }
    setAutoLayoutItems(items);
    setAutoLayoutError('');
    setAutoLayoutOpen(true);
  }

  async function confirmAutoLayout() {
    if (!eventId || autoLayoutItems.length === 0) return;
    setAutoLayoutBusy(true);
    setAutoLayoutError('');
    try {
      await tableRequest('/api/tables/layout', 'PATCH', {
        eventId,
        items: autoLayoutItems.map((item) => ({
          tableId: item.tableId,
          positionX: item.positionX,
          positionY: item.positionY,
          rotation: item.rotation,
        })),
      });
      await loadMap(eventId, true);
      notify(`${autoLayoutItems.length} mesa(s) distribuída(s) no layout.`);
      setAutoLayoutOpen(false);
    } catch (requestError) {
      setAutoLayoutError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível salvar a distribuição automática.',
      );
    } finally {
      setAutoLayoutBusy(false);
    }
  }

  if (!canView) {
    return (
      <AccessDenied
        title="Mesas restrito"
        description="Seu perfil não tem permissão para acessar a gestão de mesas."
      />
    );
  }

  if (loading || !data) {
    return <MesasSkeleton />;
  }

  const nextNumberRaw = effectiveTables.reduce(
    (highest, table) => Math.max(highest, table.tableNumber),
    0,
  );
  const nextNumber = nextNumberRaw >= 9999 ? 1 : nextNumberRaw + 1;
  const existingNumbers = effectiveTables
    .filter(
      (table) => !(formState?.mode === 'edit' && table.id === formState.table.id),
    )
    .map((table) => table.tableNumber);
  const pendingUnassignTableNumber = pendingUnassign
    ? (effectiveTables.find((table) => table.id === pendingUnassign.tableId)?.tableNumber ??
      null)
    : null;

  const header = (
    <PageHeader
      eyebrow="OPERAÇÃO DE MESAS"
      title="Mesas"
      subtitle="Organize a distribuição dos hóspedes e acompanhe a ocupação do evento."
      actions={
        events.length > 0 ? (
          <label className="flex items-center gap-2 text-[10px] font-semibold text-muted">
            <CalendarDays size={14} aria-hidden />
            <span className="sr-only">Selecionar edição</span>
            <select
              className="field min-h-11 !w-auto !py-2 text-xs"
              value={eventId}
              onChange={(event) => changeEvent(event.target.value)}
              aria-label="Selecionar edição"
            >
              {events.map((event) => (
                <option key={event.id} value={event.id}>
                  {tableEventLabel(event)}
                </option>
              ))}
            </select>
          </label>
        ) : undefined
      }
    />
  );

  if (events.length === 0) {
    return (
      <>
        {header}
        <section className="panel">
          <EmptyState
            icon={CalendarDays}
            title="Nenhuma edição operacional disponível"
            description="As mesas pertencem a uma edição do período operacional atual. Ative uma edição em Eventos para começar."
            action={
              sessionHasPermission(session, 'events.manage') ? (
                <Link href="/eventos" className="btn-primary">
                  Ir para Eventos
                </Link>
              ) : undefined
            }
          />
        </section>
      </>
    );
  }

  const summaryItems = [
    {
      label: 'Mesas ativas',
      value: String(counts.active),
      icon: LayoutGrid,
    },
    {
      label: 'Disponíveis',
      value: String(counts.available),
      icon: CheckCircle2,
    },
    {
      label: 'Parciais',
      value: String(counts.partial),
      icon: CircleDot,
    },
    {
      label: 'Completas',
      value: String(counts.full),
      icon: Users,
    },
    {
      label: 'Pessoas alocadas',
      value: String(map?.summary.assignedPeople ?? 0),
      icon: Users,
    },
    {
      label: 'Lugares disponíveis',
      value: String(map?.summary.availableSeats ?? 0),
      icon: MapPin,
    },
  ];

  return (
    <>
      {header}

      {mapLoading && !map ? (
        <MesasSkeleton />
      ) : mapError && !map ? (
        <section className="panel p-6">
          <ErrorBanner
            title="Não foi possível carregar as mesas"
            message={mapError}
          />
          <button
            type="button"
            className="btn-primary mt-4 flex min-h-11 items-center gap-2"
            onClick={() => void loadMap(eventId, false)}
          >
            <RefreshCw size={14} /> Tentar novamente
          </button>
        </section>
      ) : (
        <>
          <section className="panel mb-4 p-4" aria-label="Resumo das mesas">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
              {summaryItems.map((item) => {
                const Icon = item.icon;
                return (
                  <div key={item.label} className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[10px] text-muted">
                      <Icon size={12} aria-hidden /> {item.label}
                    </div>
                    <div className="mt-1 text-xl font-semibold tracking-tight">
                      {item.value}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="panel mb-4 p-4">
            <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
              <div className="relative min-w-0 flex-1">
                <Search
                  size={18}
                  className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted"
                  aria-hidden
                />
                <input
                  className="field table-search-input w-full text-sm"
                  placeholder="Buscar pelo nome do cliente ou mesa..."
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  aria-label="Buscar por nome do cliente, número da mesa ou código da reserva"
                />
                {searchInput && (
                  <button
                    type="button"
                    className="btn-quiet absolute right-2 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center border-0 !bg-transparent !p-0 !shadow-none"
                    onClick={clearSearch}
                    aria-label="Limpar busca"
                    title="Limpar busca"
                  >
                    <X size={16} aria-hidden />
                  </button>
                )}
              </div>
              <span
                role="status"
                aria-live="polite"
                className="table-search-count inline-flex min-h-11 shrink-0 items-center self-start rounded-xl border border-line bg-surface-soft px-3 text-xs font-semibold text-ink-soft lg:self-auto"
              >
                {visibleCount} de {totalCount} {view === 'list' ? 'linha(s)' : 'mesa(s)'}
              </span>
            </div>

            {view === 'list' && (
              <div
                className="mt-3 flex flex-wrap gap-2"
                role="group"
                aria-label="Filtrar por estado de chegada"
              >
                {TABLE_ARRIVAL_FILTER_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={arrivalFilter === option.value}
                    className="arrival-chip"
                    onClick={() => setArrivalFilter(option.value)}
                  >
                    {option.label}
                    <span className="arrival-chip-count">
                      {arrivalCounts[option.value]}
                    </span>
                  </button>
                ))}
              </div>
            )}

            <div className="mt-3 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="Modo de visualização"
                  className="inline-flex rounded-[12px] border border-line-strong bg-surface p-1"
                >
                  <button
                    type="button"
                    aria-pressed={view === 'map'}
                    className={`flex min-h-11 items-center gap-1.5 rounded-[9px] px-3 py-2 text-xs transition ${
                      view === 'map'
                        ? 'bg-gold font-semibold text-on-accent'
                        : 'text-ink-soft hover:bg-surface-soft'
                    }`}
                    onClick={() => setView('map')}
                  >
                    <MapIcon size={14} aria-hidden /> Mapa
                  </button>
                  <button
                    type="button"
                    aria-pressed={view === 'list'}
                    className={`flex min-h-11 items-center gap-1.5 rounded-[9px] px-3 py-2 text-xs transition ${
                      view === 'list'
                        ? 'bg-gold font-semibold text-on-accent'
                        : 'text-ink-soft hover:bg-surface-soft'
                    }`}
                    onClick={() => setView('list')}
                  >
                    <List size={14} aria-hidden /> Lista
                  </button>
                </div>

                {view === 'map' && (
                  <>
                    <select
                      className="field min-h-11 !w-auto min-w-[132px] !py-2 text-xs"
                      value={statusFilter}
                      onChange={(event) =>
                        setStatusFilter(event.target.value as TableStatusFilter)
                      }
                      aria-label="Filtrar por ocupação no mapa"
                    >
                      {TABLE_STATUS_FILTER_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>

                    <select
                      className="field min-h-11 !w-auto min-w-[142px] !py-2 text-xs"
                      value={typeFilter}
                      onChange={(event) =>
                        setTypeFilter(event.target.value as TableTypeFilter)
                      }
                      aria-label="Filtrar por tipo de mesa no mapa"
                    >
                      {TABLE_TYPE_FILTER_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 xl:shrink-0 xl:flex-nowrap">
                {canManage && (
                  <>
                    <button
                      type="button"
                      className="btn-primary flex min-h-11 items-center gap-2"
                      onClick={() => setBulkOpen(true)}
                    >
                      <Plus size={14} /> Adicionar mesas
                    </button>
                    <button
                      type="button"
                      className="btn-quiet flex min-h-11 items-center gap-2"
                      onClick={openAutoLayout}
                    >
                      <Sparkles size={14} /> Distribuição automática
                    </button>
                    <button
                      type="button"
                      className="btn-quiet flex min-h-11 items-center gap-2 text-rose-700"
                      onClick={() => setDeleteOpen(true)}
                      disabled={effectiveTables.length === 0}
                      title="Selecionar e excluir várias mesas desocupadas"
                    >
                      <Trash2 size={14} /> Excluir mesas
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="btn-quiet flex h-11 w-11 items-center justify-center !p-0"
                  onClick={() => void loadMap(eventId, true)}
                  title="Atualizar mesas"
                  aria-label="Atualizar mesas"
                >
                  <RefreshCw size={15} />
                </button>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
              <span>
                {visibleCount} de {totalCount} {view === 'list' ? 'linha(s)' : 'mesa(s)'}
                {currentEventLabel ? ` · ${currentEventLabel}` : ''}
              </span>
              {hasActiveFilters && (
                <button
                  type="button"
                  className="inline-flex min-h-11 items-center text-[11px] font-semibold text-gold hover:underline"
                  onClick={clearFilters}
                >
                  Limpar filtros
                </button>
              )}
            </div>
          </section>

          {mapError && map && (
            <div className="mb-4">
              <ErrorBanner
                title="Falha ao atualizar as mesas"
                message={mapError}
              />
            </div>
          )}

          {layoutState.status === 'error' && layoutState.error && (
            <div className="mb-4 flex flex-wrap items-start gap-2">
              <ErrorBanner
                className="min-w-0 flex-1"
                title="Layout não salvo"
                message={`${layoutState.error} As posições persistidas foram restauradas.`}
              />
              <button
                type="button"
                className="btn-quiet min-h-11 text-xs"
                onClick={() => dispatchLayout({ type: 'clear-error' })}
              >
                Fechar
              </button>
            </div>
          )}

          {effectiveTables.length === 0 ? (
            <section className="panel">
              <EmptyState
                icon={LayoutGrid}
                title="Nenhuma mesa cadastrada nesta edição"
                description="Adicione a primeira mesa para começar a distribuir os hóspedes e acompanhar a ocupação."
                action={
                  canManage ? (
                    <button
                      type="button"
                      className="btn-primary flex min-h-11 items-center gap-2"
                      onClick={() => setBulkOpen(true)}
                    >
                      <Plus size={15} /> Adicionar mesas
                    </button>
                  ) : undefined
                }
              />
            </section>
          ) : noResults ? (
            <section className="panel">
              <EmptyState
                icon={Search}
                title={view === 'list' ? 'Nenhuma linha encontrada' : 'Nenhuma mesa encontrada'}
                description={
                  view === 'list'
                    ? 'Ajuste a busca ou os filtros de chegada para encontrar as reservas desta edição.'
                    : 'Ajuste os filtros ou a busca para encontrar as mesas desta edição.'
                }
                action={
                  <button type="button" className="btn-quiet min-h-11" onClick={clearFilters}>
                    Limpar filtros
                  </button>
                }
              />
            </section>
          ) : view === 'map' ? (
            mapTables.length === 0 ? (
              <section className="panel">
                <EmptyState
                  icon={LayoutGrid}
                  title="Nenhuma mesa ativa neste filtro"
                  description="As mesas encontradas estão inativas. Use a vista de lista para reativá-las."
                  action={
                    <button
                      type="button"
                      className="btn-quiet min-h-11"
                      onClick={() => setView('list')}
                    >
                      Ver lista
                    </button>
                  }
                />
              </section>
            ) : (
              <section className="panel p-3 sm:p-4">
                <TableMap
                  tables={mapTables}
                  selectedTableId={selectedTableId}
                  onSelect={(tableId) => {
                    setHighlightReservationId(null);
                    setSelectedTableId(tableId);
                  }}
                  onMoveTable={handleMoveTable}
                  canManage={canManage}
                  saving={layoutState.status === 'saving'}
                  layoutError={layoutState.status === 'error' ? layoutState.error : null}
                />
              </section>
            )
          ) : (
            <section className="panel overflow-hidden">
              <TableList
                rows={visibleListRows}
                selectedTableId={selectedTableId}
                canManage={canManage}
                busyAssignmentIds={busyAssignmentIds}
                onView={handleViewRow}
                onEdit={(table) => setFormState({ mode: 'edit', table })}
                onToggleActive={handleToggleActive}
                onCheckIn={handleCheckIn}
                onCheckOut={handleCheckOut}
                onReopen={openReopenDialog}
              />
            </section>
          )}

          {selectedTable && (
            <TableDrawer
              table={selectedTable}
              eventLabel={currentEventLabel}
              canManage={canManage}
              savingLayout={layoutState.status === 'saving'}
              highlightReservationId={highlightReservationId}
              busyAssignmentIds={busyAssignmentIds}
              onClose={closeDrawer}
              onMoveTable={handleMoveTable}
              onAssign={openAssignFromTable}
              onChangeTable={openChangeTable}
              onUnassign={(assignment) => setPendingUnassign(assignment)}
              onCheckIn={handleCheckIn}
              onCheckOut={handleCheckOut}
              onReopen={openReopenDialog}
              onEdit={(table) => setFormState({ mode: 'edit', table })}
              onToggleActive={handleToggleActive}
            />
          )}

          {bulkOpen && (
            <TableBulkDialog
              nextNumber={nextNumber}
              existingNumbers={effectiveTables.map((table) => table.tableNumber)}
              activeTables={activeTables}
              onClose={() => setBulkOpen(false)}
              onSubmit={handleBulkCreate}
              onSwitchToSingle={() => {
                setBulkOpen(false);
                setFormState({ mode: 'create' });
              }}
            />
          )}

          {deleteOpen && (
            <TableDeleteDialog
              tables={effectiveTables}
              onClose={() => setDeleteOpen(false)}
              onConfirm={handleBulkDelete}
            />
          )}

          {formState && (
            <TableFormDialog
              mode={formState.mode}
              table={formState.mode === 'edit' ? formState.table : null}
              nextNumber={nextNumber}
              existingNumbers={existingNumbers}
              onClose={() => setFormState(null)}
              onSubmit={handleFormSubmit}
            />
          )}

          {assignDialog && (
            <AssignDialog
              mode={assignDialog.mode}
              tables={effectiveTables}
              reservations={assignableReservations}
              reservation={assignDialog.mode === 'move' ? assignDialog.reservation : null}
              initialTableId={
                assignDialog.mode === 'add' ? assignDialog.initialTableId : null
              }
              currentTableId={
                assignDialog.mode === 'move' ? assignDialog.currentTableId : null
              }
              onClose={() => setAssignDialog(null)}
              onConfirm={handleAssignConfirm}
              onRefresh={() => loadMap(eventId, true)}
            />
          )}

          <ConfirmDialog
            open={Boolean(pendingToggleTable)}
            title={pendingToggleTable?.active ? 'Desativar mesa?' : 'Reativar mesa?'}
            message={
              pendingToggleTable?.active
                ? `A mesa ${pendingToggleTable.tableNumber} ficará inativa e não aceitará novas atribuições. Não há reservas atribuídas a ela.`
                : `A mesa ${pendingToggleTable?.tableNumber ?? ''} voltará a ficar disponível para novas atribuições.`
            }
            confirmLabel={pendingToggleTable?.active ? 'Desativar mesa' : 'Reativar mesa'}
            danger={Boolean(pendingToggleTable?.active)}
            onConfirm={confirmToggleActive}
            onClose={() => setPendingToggleTable(null)}
          />

          <ConfirmDialog
            open={Boolean(pendingUnassign)}
            title="Desasignar reserva?"
            message={
              pendingUnassign
                ? `A reserva de ${pendingUnassign.reservation.guestName} será removida da mesa${
                    pendingUnassignTableNumber ? ` ${pendingUnassignTableNumber}` : ''
                  }. A ocupação e os lugares disponíveis serão recalculados.`
                : ''
            }
            confirmLabel="Desasignar reserva"
            danger
            onConfirm={confirmUnassign}
            onClose={() => setPendingUnassign(null)}
          />

          {reopenTarget && (
            <Modal
              title="Reabrir checkout?"
              eyebrow="CORREÇÃO AUDITÁVEL"
              subtitle={`O checkout de ${reopenTarget.reservation.guestName} será desfeito e a reserva voltará ao estado "No salão". O check-in original é preservado.`}
              onClose={closeReopenDialog}
              maxWidth="max-w-[520px]"
              footer={
                <>
                  {reopenError && (
                    <ErrorBanner className="w-full" message={reopenError} />
                  )}
                  <button
                    type="button"
                    className="btn-quiet min-h-11"
                    onClick={closeReopenDialog}
                    disabled={reopenBusy}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="btn-primary flex min-h-11 items-center gap-2"
                    onClick={() => void confirmReopenCheckout()}
                    disabled={reopenBusy || reopenReason.trim().length < 5}
                    aria-busy={reopenBusy}
                  >
                    {reopenBusy ? (
                      <Loader2 size={15} className="animate-spin" />
                    ) : (
                      <RotateCcw size={15} />
                    )}
                    {reopenBusy ? 'Reabrindo...' : 'Reabrir checkout'}
                  </button>
                </>
              }
            >
              <div>
                <label
                  className="mb-2 block text-xs font-semibold"
                  htmlFor="reopen-reason"
                >
                  Motivo da reabertura <span className="text-rose-600">*</span>
                </label>
                <textarea
                  id="reopen-reason"
                  className="field min-h-[96px] text-sm"
                  value={reopenReason}
                  onChange={(event) => {
                    setReopenError('');
                    setReopenReason(event.target.value);
                  }}
                  placeholder="Descreva o motivo (mínimo 5 caracteres) para registro na auditoria..."
                  maxLength={500}
                  disabled={reopenBusy}
                />
                <p className="mt-1 text-[10px] text-faint">
                  {reopenReason.trim().length}/500 caracteres · obrigatório para auditoria
                </p>
              </div>
            </Modal>
          )}

          {autoLayoutOpen && (
            <Modal
              title="Distribuição automática"
              eyebrow="PRÉ-VISUALIZAÇÃO DO LAYOUT"
              subtitle="As posições das mesas ativas serão organizadas em grade, com separação visual. Números, capacidades, tipos e atribuições não mudam."
              onClose={() => {
                if (!autoLayoutBusy) setAutoLayoutOpen(false);
              }}
              maxWidth="max-w-[760px]"
              footer={
                <>
                  {autoLayoutError && (
                    <ErrorBanner className="w-full" message={autoLayoutError} />
                  )}
                  <button
                    type="button"
                    className="btn-quiet min-h-11"
                    onClick={() => setAutoLayoutOpen(false)}
                    disabled={autoLayoutBusy}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="btn-primary flex min-h-11 items-center gap-2"
                    onClick={() => void confirmAutoLayout()}
                    disabled={autoLayoutBusy || autoLayoutItems.length === 0}
                  >
                    {autoLayoutBusy && <Loader2 size={15} className="animate-spin" />}
                    {autoLayoutBusy ? 'Salvando layout...' : 'Confirmar distribuição'}
                  </button>
                </>
              }
            >
              <div className="space-y-3">
                <AutoLayoutPreview items={autoLayoutItems} tables={effectiveTables} />
                <p className="text-[11px] text-muted">
                  {autoLayoutItems.length} mesa(s) ativa(s) serão reposicionadas em uma única
                  operação de lote. Esta ação não altera reservas nem ocupação.
                </p>
              </div>
            </Modal>
          )}
        </>
      )}
    </>
  );
}
