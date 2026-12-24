'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { TableMapTableDTO } from '@/lib/application/tables/dto';
import {
  isValidCapacityForType,
  TABLE_CAPACITIES_BY_TYPE,
  type TableType,
} from '@/lib/domain/tables';
import { TABLE_TYPE_LABELS } from '@/lib/ui/table-view-model';
import { Modal } from '../ui/modal';
import { ErrorBanner } from '../ui/feedback';

export function TableFormDialog({
  mode,
  table,
  nextNumber,
  existingNumbers,
  onClose,
  onSubmit,
}: {
  mode: 'create' | 'edit';
  table?: TableMapTableDTO | null;
  nextNumber: number;
  existingNumbers: number[];
  onClose: () => void;
  onSubmit: (input: {
    tableNumber: number;
    tableType: TableType;
    capacity: number;
    rotation: number;
  }) => Promise<void>;
}) {
  const editing = mode === 'edit' && Boolean(table);
  const [numberInput, setNumberInput] = useState(
    String(table?.tableNumber ?? Math.min(9999, Math.max(1, nextNumber))),
  );
  const [tableType, setTableType] = useState<TableType>(table?.tableType ?? 'four');
  const [capacity, setCapacity] = useState<number>(table?.capacity ?? 4);
  const [rotationInput, setRotationInput] = useState(String(table?.rotation ?? 0));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function changeType(nextType: TableType) {
    setTableType(nextType);
    const capacities = TABLE_CAPACITIES_BY_TYPE[nextType];
    setCapacity((current) => (capacities.includes(current) ? current : capacities[0]));
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    const tableNumber = Number(numberInput);
    if (!Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > 9999) {
      setError('Informe um número de mesa inteiro entre 1 e 9999.');
      return;
    }
    if (existingNumbers.includes(tableNumber)) {
      setError(`Já existe uma mesa com o número ${tableNumber} nesta edição.`);
      return;
    }
    if (!isValidCapacityForType(tableType, capacity)) {
      setError('A capacidade selecionada é incompatível com o tipo de mesa.');
      return;
    }
    const rotation = Number(rotationInput);
    if (!Number.isInteger(rotation) || rotation < 0 || rotation > 359) {
      setError('A rotação deve ser um número inteiro entre 0 e 359 graus.');
      return;
    }
    if (editing && table && capacity < table.occupancy.assignedPeople) {
      setError(
        `A capacidade não pode ser menor que a ocupação atual da mesa (${table.occupancy.assignedPeople} pessoa(s)).`,
      );
      return;
    }
    setBusy(true);
    try {
      await onSubmit({ tableNumber, tableType, capacity, rotation });
      onClose();
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : 'Não foi possível salvar a mesa.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={editing ? `Editar mesa ${table?.tableNumber}` : 'Adicionar mesa'}
      eyebrow={editing ? 'CONFIGURAÇÃO DE MESA' : 'NOVA MESA'}
      subtitle={
        editing
          ? 'Ajuste número, tipo, capacidade e rotação. Reservas atribuídas não são alteradas.'
          : 'A mesa é criada ativa nesta edição. A capacidade é validada pelo servidor.'
      }
      onClose={onClose}
      maxWidth="max-w-[560px]"
      footer={
        <>
          {error && <ErrorBanner className="w-full" message={error} />}
          <button type="button" className="btn-quiet" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button
            type="submit"
            form="table-form"
            className="btn-primary flex items-center justify-center gap-2"
            disabled={busy}
            aria-busy={busy}
          >
            {busy && <Loader2 size={16} className="animate-spin" />}
            {busy ? 'Salvando...' : editing ? 'Salvar alterações' : 'Adicionar mesa'}
          </button>
        </>
      }
    >
      <form id="table-form" onSubmit={submit} noValidate className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-2 block text-xs font-semibold" htmlFor="table-number">
              Número <span className="text-rose-600">*</span>
            </label>
            <input
              id="table-number"
              className="field"
              type="number"
              min={1}
              max={9999}
              inputMode="numeric"
              value={numberInput}
              onChange={(event) => setNumberInput(event.target.value)}
              disabled={busy}
              required
            />
            <p className="mt-1 text-[10px] text-faint">
              O número é único nesta edição. Se já estiver em uso, o servidor recusa a alteração.
            </p>
          </div>
          <div>
            <label className="mb-2 block text-xs font-semibold" htmlFor="table-type">
              Tipo <span className="text-rose-600">*</span>
            </label>
            <select
              id="table-type"
              className="field"
              value={tableType}
              onChange={(event) => changeType(event.target.value as TableType)}
              disabled={busy}
            >
              {(Object.keys(TABLE_TYPE_LABELS) as TableType[]).map((type) => (
                <option key={type} value={type}>
                  {type === 'large' ? 'Grande (6, 8 ou 10 lugares)' : TABLE_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-2 block text-xs font-semibold" htmlFor="table-capacity">
              Capacidade <span className="text-rose-600">*</span>
            </label>
            {tableType === 'large' ? (
              <select
                id="table-capacity"
                className="field"
                value={capacity}
                onChange={(event) => setCapacity(Number(event.target.value))}
                disabled={busy}
              >
                <option value={6}>6 lugares</option>
                <option value={8}>8 lugares</option>
                <option value={10}>10 lugares</option>
              </select>
            ) : (
              <input
                id="table-capacity"
                className="field"
                value={`${capacity} lugares (fixo para este tipo)`}
                readOnly
                disabled
              />
            )}
            {editing && table && (
              <p className="mt-1 text-[10px] text-faint">
                Ocupação atual: {table.occupancy.assignedPeople}/{table.capacity}. A capacidade não
                pode ficar abaixo da ocupação.
              </p>
            )}
          </div>
          <div>
            <label className="mb-2 block text-xs font-semibold" htmlFor="table-rotation">
              Rotação (graus)
            </label>
            <input
              id="table-rotation"
              className="field"
              type="number"
              min={0}
              max={359}
              step={1}
              inputMode="numeric"
              value={rotationInput}
              onChange={(event) => setRotationInput(event.target.value)}
              disabled={busy}
            />
            <p className="mt-1 text-[10px] text-faint">
              Persistida pelo serviço de layout. Use 0 a 359 graus.
            </p>
          </div>
        </div>
      </form>
    </Modal>
  );
}
