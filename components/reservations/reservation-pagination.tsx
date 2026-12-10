'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { PAGE_SIZE_OPTIONS } from '@/lib/domain/pagination';

export function ReservationPagination({
  total,
  firstItem,
  lastItem,
  currentPage,
  totalPages,
  pageSize,
  onPageChange,
  onPageSizeChange,
}: {
  total: number;
  firstItem: number;
  lastItem: number;
  currentPage: number;
  totalPages: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}) {
  if (total === 0) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs text-muted">
          Mostrando {firstItem}–{lastItem} de {total} reserva{total === 1 ? '' : 's'}
        </span>
        <label className="flex items-center gap-1.5 text-[10px] text-faint">
          <span className="sr-only">Registros por página</span>
          <select
            className="field !w-auto !py-1.5 !pl-2.5 !pr-8 text-xs"
            value={pageSize}
            onChange={(event) => onPageSizeChange(Number(event.target.value))}
            aria-label="Registros por página"
          >
            {PAGE_SIZE_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option} por página
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          className="btn-quiet flex items-center gap-1 !py-2 text-xs"
          onClick={() => onPageChange(currentPage - 1)}
          disabled={currentPage <= 1}
        >
          <ChevronLeft size={14} /> Anterior
        </button>
        <span className="text-xs text-muted whitespace-nowrap">
          Página {currentPage} de {totalPages}
        </span>
        <button
          type="button"
          className="btn-quiet flex items-center gap-1 !py-2 text-xs"
          onClick={() => onPageChange(currentPage + 1)}
          disabled={currentPage >= totalPages}
        >
          Próxima <ChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}
