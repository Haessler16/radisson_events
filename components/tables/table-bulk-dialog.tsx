'use client';

import { useMemo, useState } from 'react';
import { Loader2, Minus, Plus, Users } from 'lucide-react';
import type { TableMapTableDTO } from '@/lib/application/tables/dto';
import { MAX_TABLE_NUMBER, type TableType } from '@/lib/domain/tables';
import {
  BULK_TABLE_ROWS,
  MAX_BULK_CREATE_TABLES,
  formatTableNumberRanges,
  planBulkTableCreation,
  type BulkTableRowKey,
} from '@/lib/ui/table-view-model';
import { Modal } from '../ui/modal';
import { ErrorBanner } from '../ui/feedback';

export type BulkTableCreateInput = {
  tableNumber: number;
  tableType: TableType;
  capacity: number;
  positionX: number;
  positionY: number;
  rotation: number;
};

type CountInputs = Record<BulkTableRowKey, string>;

function parseCount(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.min(MAX_BULK_CREATE_TABLES, Math.trunc(parsed)));
}

export function TableBulkDialog({
  nextNumber,
  existingNumbers,
  activeTables,
  onClose,
  onSubmit,
  onSwitchToSingle,
}: {
  nextNumber: number;
  existingNumbers: number[];
  activeTables: TableMapTableDTO[];
  onClose: () => void;
  onSubmit: (tables: BulkTableCreateInput[]) => Promise<void>;
  onSwitchToSingle: () => void;
}) {
  const [counts, setCounts] = useState<CountInputs>({
    two: '0',
    four: '0',
    large6: '0',
    large8: '0',
    large10: '0',
  });
  const [startInput, setStartInput] = useState(
    String(Math.min(MAX_TABLE_NUMBER, Math.max(1, nextNumber))),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const totalCount = BULK_TABLE_ROWS.reduce(
    (total, row) => total + parseCount(counts[row.key]),
    0,
  );

  const plan = useMemo(
    () =>
      planBulkTableCreation({
        counts: {
          two: parseCount(counts.two),
          four: parseCount(counts.four),
          large6: parseCount(counts.large6),
          large8: parseCount(counts.large8),
          large10: parseCount(counts.large10),
        },
        startNumber: Number(startInput),
        existingNumbers,
        activeTables,
      }),
    [activeTables, counts, existingNumbers, startInput],
  );

  function updateCount(key: BulkTableRowKey, delta: number) {
    setError('');
    setCounts((current) => ({
      ...current,
      [key]: String(
        Math.max(0, Math.min(MAX_BULK_CREATE_TABLES, parseCount(current[key]) + delta)),
      ),
    }));
  }

  function changeCount(key: BulkTableRowKey, value: string) {
    setError('');
    setCounts((current) => ({
      ...current,
      [key]: value.replace(/[^\d]/g, ''),
    }));
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    if (totalCount === 0) {
      setError('Informe a quantidade de pelo menos um tipo de mesa.');
      return;
    }
    if (plan.error) {
      setError(plan.error);
      return;
    }
    if (plan.tables.length === 0) {
      setError('Não foi possível montar as mesas para criação.');
      return;
    }
    setBusy(true);
    try {
      await onSubmit(plan.tables);
      onClose();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível criar as mesas.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Adicionar mesas"
      eyebrow="CRIAÇÃO EM LOTE"
      subtitle="Defina quantas mesas de cada tipo serão criadas nesta edição. Os números são sequenciais e ignoram números já usados."
      onClose={() => {
        if (!busy) onClose();
      }}
      maxWidth="max-w-[640px]"
      footer={
        <>
          {error && <ErrorBanner className="w-full" message={error} />}
          <button
            type="button"
            className="btn-quiet mr-auto min-h-11"
            onClick={onSwitchToSingle}
            disabled={busy}
          >
            Adicionar uma mesa
          </button>
          <button
            type="button"
            className="btn-quiet min-h-11"
            onClick={onClose}
            disabled={busy}
          >
            Cancelar
          </button>
          <button
            type="submit"
            form="table-bulk-form"
            className="btn-primary flex min-h-11 items-center justify-center gap-2"
            disabled={busy || totalCount === 0 || Boolean(plan.error)}
            aria-busy={busy}
          >
            {busy && <Loader2 size={16} className="animate-spin" />}
            {busy
              ? 'Criando...'
              : totalCount > 0
                ? `Criar ${totalCount} mesa(s)`
                : 'Criar mesas'}
          </button>
        </>
      }
    >
      <form id="table-bulk-form" onSubmit={submit} noValidate className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {BULK_TABLE_ROWS.map((row) => {
            const count = parseCount(counts[row.key]);
            return (
              <div key={row.key} className="rounded-xl border border-line p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold">{row.label}</div>
                    <div className="mt-0.5 text-[11px] text-muted">{row.hint}</div>
                  </div>
                  <Users size={15} className="shrink-0 text-faint" aria-hidden />
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    className="btn-quiet flex h-11 w-11 shrink-0 items-center justify-center !p-0"
                    onClick={() => updateCount(row.key, -1)}
                    disabled={busy || count <= 0}
                    aria-label={`Diminuir mesas de ${row.label}`}
                  >
                    <Minus size={15} />
                  </button>
                  <input
                    className="field min-h-11 !w-20 text-center"
                    type="number"
                    min={0}
                    max={MAX_BULK_CREATE_TABLES}
                    inputMode="numeric"
                    value={counts[row.key]}
                    onChange={(event) => changeCount(row.key, event.target.value)}
                    disabled={busy}
                    aria-label={`Quantidade de mesas de ${row.label}`}
                  />
                  <button
                    type="button"
                    className="btn-quiet flex h-11 w-11 shrink-0 items-center justify-center !p-0"
                    onClick={() => updateCount(row.key, 1)}
                    disabled={busy || count >= MAX_BULK_CREATE_TABLES}
                    aria-label={`Aumentar mesas de ${row.label}`}
                  >
                    <Plus size={15} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div>
          <label className="mb-2 block text-xs font-semibold" htmlFor="table-bulk-start">
            Número inicial
          </label>
          <input
            id="table-bulk-start"
            className="field min-h-11 !w-40"
            type="number"
            min={1}
            max={MAX_TABLE_NUMBER}
            inputMode="numeric"
            value={startInput}
            onChange={(event) => {
              setError('');
              setStartInput(event.target.value);
            }}
            disabled={busy}
          />
          <p className="mt-1 text-[11px] text-muted">
            A partir daqui as mesas recebem números consecutivos. Números já cadastrados são
            pulados automaticamente.
          </p>
        </div>

        {totalCount > 0 && !plan.error && (
          <div className="rounded-xl border border-line bg-surface-soft p-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              <span className="font-semibold">{totalCount} mesa(s)</span>
              <span className="text-muted">{plan.totalSeats} lugar(es) no total</span>
            </div>
            <ul className="mt-2 space-y-1 text-[11px] text-muted">
              {plan.groups.map((group) => (
                <li key={group.key}>
                  <span className="font-semibold text-ink-soft">{group.label}:</span>{' '}
                  {group.count === 1
                    ? `mesa ${group.numbers[0]}`
                    : `mesas ${formatTableNumberRanges(group.numbers)}`}{' '}
                  ({group.count})
                </li>
              ))}
            </ul>
          </div>
        )}
      </form>
    </Modal>
  );
}
