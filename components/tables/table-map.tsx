'use client';

import { useRef, useState } from 'react';
import { Loader2, Maximize2, Minus, Move, Plus } from 'lucide-react';
import type { TableMapTableDTO } from '@/lib/application/tables/dto';
import type { TableType } from '@/lib/domain/tables';
import {
  TABLE_STATUS_LABELS,
  TABLE_TYPE_LABELS,
  pointerToNormalizedPosition,
  type TableViewMode,
} from '@/lib/ui/table-view-model';
import type { TableLayoutPosition } from '@/lib/ui/table-layout-state';
import { TABLE_STATUS_STYLES, TableStatusBadge } from './table-status';

const ZOOM_MIN = 1;
const ZOOM_MAX = 1.75;
const ZOOM_STEP = 0.25;
const MOUSE_DRAG_THRESHOLD = 6;
const TOUCH_DRAG_THRESHOLD = 10;

function tableShapeClass(tableType: TableType): string {
  if (tableType === 'two') return 'h-14 w-14 rounded-full';
  if (tableType === 'four') return 'h-16 w-16 rounded-lg';
  return 'h-20 w-20 rounded-xl';
}

type DragState = {
  tableId: string;
  pointerId: number;
  startX: number;
  startY: number;
  threshold: number;
  moved: boolean;
  positionX: number;
  positionY: number;
};

export function TableMap({
  tables,
  selectedTableId,
  onSelect,
  onMoveTable,
  canManage,
  saving,
  layoutError,
}: {
  tables: TableMapTableDTO[];
  selectedTableId: string | null;
  onSelect: (tableId: string) => void;
  onMoveTable?: (item: TableLayoutPosition) => void | Promise<void>;
  canManage: boolean;
  saving?: boolean;
  layoutError?: string | null;
}) {
  const plotRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const justDraggedRef = useRef(false);
  const [preview, setPreview] = useState<{
    tableId: string;
    positionX: number;
    positionY: number;
  } | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);

  function handlePointerDown(
    event: React.PointerEvent<HTMLButtonElement>,
    table: TableMapTableDTO,
  ) {
    if (!canManage || !onMoveTable) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    justDraggedRef.current = false;
    dragRef.current = {
      tableId: table.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      threshold: event.pointerType === 'mouse' ? MOUSE_DRAG_THRESHOLD : TOUCH_DRAG_THRESHOLD,
      moved: false,
      positionX: table.positionX,
      positionY: table.positionY,
    };
    // Pointer capture é adiado até o limiar de arraste: um toque normal
    // continua gerando click/seleção sem capturar o ponteiro.
  }

  function handlePointerMove(event: React.PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < drag.threshold) return;
      drag.moved = true;
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // Alguns navegadores podem recusar a captura; o arraste segue pelos
        // eventos enquanto o ponteiro permanecer sobre o botão.
      }
    }
    if (!plotRef.current) return;
    const rect = plotRef.current.getBoundingClientRect();
    const next = pointerToNormalizedPosition(event.clientX, event.clientY, rect);
    drag.positionX = next.positionX;
    drag.positionY = next.positionY;
    setDraggingId(drag.tableId);
    setPreview({ tableId: drag.tableId, positionX: next.positionX, positionY: next.positionY });
    event.preventDefault();
  }

  function handlePointerUp(
    event: React.PointerEvent<HTMLButtonElement>,
    table: TableMapTableDTO,
  ) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setPreview(null);
    setDraggingId(null);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Captura já liberada pelo navegador.
      }
    }
    if (drag.moved && onMoveTable) {
      justDraggedRef.current = true;
      // Persiste somente a posição final do arraste, nunca os intermediários.
      void onMoveTable({
        tableId: table.id,
        positionX: drag.positionX,
        positionY: drag.positionY,
        rotation: table.rotation,
      });
    }
  }

  function handlePointerCancel() {
    dragRef.current = null;
    setPreview(null);
    setDraggingId(null);
  }

  function handleClick(tableId: string) {
    if (justDraggedRef.current) {
      justDraggedRef.current = false;
      return;
    }
    onSelect(tableId);
  }

  return (
    <div className="relative">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-h-11 min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {saving ? (
            <span
              className="flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1.5 text-[11px] font-semibold text-muted shadow-sm"
              role="status"
              aria-live="polite"
            >
              <Loader2 size={12} className="animate-spin" /> Salvando layout...
            </span>
          ) : layoutError ? (
            <span
              className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 shadow-sm"
              role="alert"
            >
              Falha ao salvar o layout
            </span>
          ) : (
            <span className="flex items-center gap-1.5 text-[11px] text-muted">
              <Move size={13} aria-hidden />
              {canManage
                ? 'Arraste as mesas para mover · toque para abrir os detalhes'
                : 'Toque em uma mesa para ver os detalhes'}
            </span>
          )}
        </div>

        <div
          className="flex items-center gap-1 rounded-xl border border-line bg-surface p-1 shadow-sm"
          role="group"
          aria-label="Zoom do mapa"
        >
          <button
            type="button"
            className="btn-quiet flex h-11 w-11 items-center justify-center !p-0"
            onClick={() =>
              setZoom((value) =>
                Math.max(ZOOM_MIN, Number((value - ZOOM_STEP).toFixed(2))),
              )
            }
            aria-label="Diminuir zoom do mapa"
            title="Diminuir zoom"
            disabled={zoom <= ZOOM_MIN}
          >
            <Minus size={15} aria-hidden />
          </button>
          <span
            className="min-w-11 text-center text-[11px] font-semibold text-muted"
            aria-live="polite"
          >
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="btn-quiet flex h-11 w-11 items-center justify-center !p-0"
            onClick={() =>
              setZoom((value) =>
                Math.min(ZOOM_MAX, Number((value + ZOOM_STEP).toFixed(2))),
              )
            }
            aria-label="Aumentar zoom do mapa"
            title="Aumentar zoom"
            disabled={zoom >= ZOOM_MAX}
          >
            <Plus size={15} aria-hidden />
          </button>
          <button
            type="button"
            className="btn-quiet flex h-11 w-11 items-center justify-center !p-0"
            onClick={() => setZoom(1)}
            aria-label="Restaurar zoom do mapa"
            title="Restaurar zoom"
            disabled={zoom === ZOOM_MIN}
          >
            <Maximize2 size={14} aria-hidden />
          </button>
        </div>
      </div>

      <div className="relative h-[clamp(280px,50vh,500px)] overflow-auto rounded-2xl border border-line bg-canvas/60">
        <div
          className="relative"
          style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}
        >
          <div
            ref={plotRef}
            className="absolute inset-4 rounded-2xl border border-dashed border-line-strong bg-surface-soft sm:inset-7"
            aria-label="Mapa do salão"
          >
            {tables.map((table) => {
              const pending = preview?.tableId === table.id ? preview : null;
              const x = pending?.positionX ?? table.positionX;
              const y = pending?.positionY ?? table.positionY;
              const style = TABLE_STATUS_STYLES[table.occupancy.status];
              const Icon = style.icon;
              const selected = selectedTableId === table.id;
              const dragging = draggingId === table.id;
              return (
                <div
                  key={table.id}
                  className="absolute"
                  style={{
                    left: `${x * 100}%`,
                    top: `${y * 100}%`,
                    transform: 'translate(-50%, -50%)',
                    zIndex: dragging ? 40 : selected ? 30 : 10,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => handleClick(table.id)}
                    onPointerDown={(event) => handlePointerDown(event, table)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={(event) => handlePointerUp(event, table)}
                    onPointerCancel={handlePointerCancel}
                    onLostPointerCapture={handlePointerCancel}
                    aria-pressed={selected}
                    aria-label={`Mesa ${table.tableNumber}, ${table.occupancy.assignedPeople} de ${table.capacity} lugares ocupados, ${TABLE_STATUS_LABELS[table.occupancy.status]}.${
                      canManage
                        ? ' Pressione Enter para abrir os detalhes e usar os controles de movimento.'
                        : ''
                    }`}
                    title={`Mesa ${table.tableNumber} · ${TABLE_TYPE_LABELS[table.tableType]} · ${table.occupancy.assignedPeople}/${table.capacity} · ${TABLE_STATUS_LABELS[table.occupancy.status]}${
                      canManage ? ' · Arraste para mover' : ''
                    }`}
                    className={`relative flex flex-col items-center justify-center gap-0.5 border-2 bg-surface shadow-sm transition-[box-shadow,border-color] duration-150 ease-out motion-reduce:transition-none hover:shadow-md focus-visible:ring-2 focus-visible:ring-gold focus-visible:ring-offset-2 ${
                      tableShapeClass(table.tableType)
                    } ${style.border} ${
                      selected
                        ? 'ring-2 ring-gold ring-offset-2 ring-offset-surface'
                        : ''
                    } ${
                      canManage
                        ? 'touch-none select-none cursor-grab active:cursor-grabbing'
                        : ''
                    }`}
                    style={{
                      transform: table.rotation ? `rotate(${table.rotation}deg)` : undefined,
                      opacity: dragging ? 0.85 : 1,
                    }}
                  >
                    <span className="text-sm font-bold leading-none text-ink">
                      {table.tableNumber}
                    </span>
                    <span className="text-[10px] font-semibold leading-none text-ink-soft">
                      {table.occupancy.assignedPeople}/{table.capacity}
                    </span>
                    <Icon size={12} className={`mt-0.5 ${style.text}`} aria-hidden />
                  </button>
                  <span
                    className={`pointer-events-none absolute left-1/2 top-full mt-0.5 -translate-x-1/2 whitespace-nowrap rounded-full bg-surface px-1.5 py-0.5 text-[10px] font-semibold ${style.text} shadow-sm`}
                    aria-hidden
                  >
                    {TABLE_STATUS_LABELS[table.occupancy.status]}
                  </span>
                </div>
              );
            })}
            {tables.length === 0 && (
              <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-faint">
                Nenhuma mesa ativa para exibir no mapa.
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted">
        <span>Legenda:</span>
        {(['available', 'partial', 'full'] as const).map((status) => (
          <TableStatusBadge key={status} status={status} />
        ))}
        <span className="text-faint">
          Arraste para mover · use o painel para rotação e ajustes.
        </span>
      </div>
    </div>
  );
}

export type { TableViewMode };
