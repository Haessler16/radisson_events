'use client';

import { useEffect, useMemo, useState } from 'react';
import { Loader2, Trash2, Users } from 'lucide-react';
import type { TableMapTableDTO } from '@/lib/application/tables/dto';
import {
  TABLE_TYPE_LABELS,
  isTableDeletable,
  pruneTableSelection,
} from '@/lib/ui/table-view-model';
import { Modal } from '../ui/modal';
import { ErrorBanner } from '../ui/feedback';
import { TableStatusBadge } from './table-status';

export function TableDeleteDialog({
  tables,
  onClose,
  onConfirm,
}: {
  tables: TableMapTableDTO[];
  onClose: () => void;
  onConfirm: (tableIds: string[]) => Promise<void>;
}) {
  const ordered = useMemo(
    () => [...tables].sort((a, b) => a.tableNumber - b.tableNumber || a.id.localeCompare(b.id)),
    [tables],
  );
  const deletableIds = useMemo(
    () => ordered.filter((table) => isTableDeletable(table)).map((table) => table.id),
    [ordered],
  );
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [step, setStep] = useState<'select' | 'confirm'>('select');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Se o mapa for atualizado enquanto o diálogo está aberto (ex.: uma reserva
  // foi atribuída em outra sessão), remove da seleção mesas que deixaram de
  // ser elegíveis, preservando as demais escolhas.
  useEffect(() => {
    setSelectedIds((current) => {
      const next = pruneTableSelection(current, ordered);
      return next.size === current.size ? current : next;
    });
  }, [ordered]);

  const selectedTables = useMemo(
    () => ordered.filter((table) => selectedIds.has(table.id)),
    [ordered, selectedIds],
  );
  const allDeletableSelected =
    deletableIds.length > 0 && selectedTables.length === deletableIds.length;
  const occupiedCount = ordered.length - deletableIds.length;

  function toggle(tableId: string) {
    setError('');
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(tableId)) next.delete(tableId);
      else next.add(tableId);
      return next;
    });
  }

  function selectAllDeletable() {
    setError('');
    setSelectedIds(new Set(deletableIds));
  }

  function clearSelection() {
    setError('');
    setSelectedIds(new Set());
  }

  async function confirmDelete() {
    if (selectedTables.length === 0) return;
    setBusy(true);
    setError('');
    try {
      await onConfirm(selectedTables.map((table) => table.id));
      onClose();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível excluir as mesas selecionadas.',
      );
      setStep('select');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={step === 'confirm' ? 'Confirmar exclusão' : 'Excluir mesas'}
      eyebrow="EXCLUSÃO EM LOTE"
      subtitle={
        step === 'confirm'
          ? 'As mesas selecionadas serão removidas permanentemente desta edição.'
          : 'Selecione as mesas que deseja remover. Mesas com reservas atribuídas não podem ser excluídas.'
      }
      onClose={() => {
        if (!busy) onClose();
      }}
      maxWidth="max-w-[620px]"
      footer={
        <>
          {error && <ErrorBanner className="w-full" message={error} />}
          {step === 'confirm' ? (
            <>
              <button
                type="button"
                className="btn-quiet min-h-11"
                onClick={() => {
                  setError('');
                  setStep('select');
                }}
                disabled={busy}
              >
                Voltar
              </button>
              <button
                type="button"
                className="btn-danger flex min-h-11 items-center justify-center gap-2"
                onClick={() => void confirmDelete()}
                disabled={busy || selectedTables.length === 0}
                aria-busy={busy}
              >
                {busy ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <Trash2 size={14} />
                )}
                {busy
                  ? 'Excluindo...'
                  : `Excluir ${selectedTables.length} mesa(s)`}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn-quiet min-h-11"
                onClick={onClose}
                disabled={busy}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="btn-danger flex min-h-11 items-center justify-center gap-2"
                onClick={() => {
                  setError('');
                  setStep('confirm');
                }}
                disabled={selectedTables.length === 0}
              >
                <Trash2 size={14} />
                {selectedTables.length > 0
                  ? `Excluir ${selectedTables.length} mesa(s)`
                  : 'Excluir mesas'}
              </button>
            </>
          )}
        </>
      }
    >
      {step === 'confirm' ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900">
            <div className="font-semibold">
              {selectedTables.length} mesa(s) serão excluídas definitivamente.
            </div>
            <p className="mt-1 text-[11px]">
              Reservas não são alteradas porque mesas ocupadas não entram nesta seleção. Os
              números das mesas excluídas ficam disponíveis para uso futuro.
            </p>
          </div>
          <div className="rounded-xl border border-line p-3">
            <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-muted">
              Mesas selecionadas
            </div>
            <div className="flex flex-wrap gap-1.5">
              {selectedTables.map((table) => (
                <span
                  key={table.id}
                  className="rounded-full border border-line bg-surface-soft px-2.5 py-1 text-[11px] font-semibold text-ink-soft"
                >
                  Mesa {table.tableNumber}
                </span>
              ))}
            </div>
          </div>
        </div>
      ) : ordered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line-strong bg-surface-soft px-4 py-8 text-center text-xs text-muted">
          Nenhuma mesa cadastrada nesta edição.
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] text-muted">
              {ordered.length} mesa(s) · {deletableIds.length} desocupada(s)
              {occupiedCount > 0 ? ` · ${occupiedCount} com reservas` : ''}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                className="btn-quiet min-h-11 text-xs"
                onClick={allDeletableSelected ? clearSelection : selectAllDeletable}
                disabled={deletableIds.length === 0 || busy}
              >
                {allDeletableSelected
                  ? 'Limpar seleção'
                  : `Selecionar desocupadas (${deletableIds.length})`}
              </button>
            </div>
          </div>

          <div className="max-h-[340px] overflow-y-auto rounded-xl border border-line divide-y divide-line">
            {ordered.map((table) => {
              const occupied = !isTableDeletable(table);
              const checked = selectedIds.has(table.id);
              return (
                <label
                  key={table.id}
                  className={`flex min-h-11 items-center gap-3 px-3 py-3 text-xs ${
                    occupied
                      ? 'cursor-not-allowed bg-surface-soft/60 text-muted'
                      : 'cursor-pointer hover:bg-surface-soft'
                  }`}
                  title={
                    occupied
                      ? 'Mesa com reservas atribuídas: desasigne as reservas antes de excluir.'
                      : undefined
                  }
                >
                  <input
                    type="checkbox"
                    className="h-5 w-5 shrink-0 accent-[var(--gold)]"
                    checked={checked}
                    disabled={occupied || busy}
                    onChange={() => toggle(table.id)}
                    aria-label={`Selecionar mesa ${table.tableNumber} para exclusão`}
                  />
                  <span className="min-w-[64px] font-semibold text-ink-soft">
                    Mesa {table.tableNumber}
                  </span>
                  <span className="min-w-[70px] text-muted">
                    {TABLE_TYPE_LABELS[table.tableType]}
                  </span>
                  <span className="hidden min-w-[58px] text-muted sm:inline">
                    {table.capacity} lugares
                  </span>
                  <span className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
                    {occupied && (
                      <span className="pill gap-1 border border-amber-200 bg-amber-50 text-amber-800">
                        <Users size={11} aria-hidden /> Com reservas
                      </span>
                    )}
                    <TableStatusBadge status={table.occupancy.status} active={table.active} />
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      )}
    </Modal>
  );
}
