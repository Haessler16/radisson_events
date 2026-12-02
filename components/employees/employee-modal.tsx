'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { EmployeeRecord } from '@/lib/domain/types';
import { useApp } from '../app-provider';
import { Modal } from '../ui/modal';
import { ErrorBanner } from '../ui/feedback';

export function EmployeeModal({
  employee,
  onClose,
}: {
  employee: EmployeeRecord | null;
  onClose: () => void;
}) {
  const { mutate, notify } = useApp();
  const [name, setName] = useState(employee?.name ?? '');
  const [active, setActive] = useState(employee?.active ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (name.trim().length < 2) {
      setError('Informe o nome do funcionário.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (employee) {
        await mutate(`/api/employees/${employee.id}`, 'PATCH', { name, active });
        notify('Funcionário atualizado.');
      } else {
        await mutate('/api/employees', 'POST', { name });
        notify('Funcionário adicionado.');
      }
      onClose();
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : 'Não foi possível salvar o funcionário.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={employee ? 'Editar funcionário' : 'Novo funcionário'}
      eyebrow="EQUIPE"
      subtitle="O responsável associado à reserva alimenta o ranking. Acesso compartilhado: não há login individual."
      onClose={onClose}
      maxWidth="max-w-[460px]"
      footer={
        <>
          {error && (
            <ErrorBanner
              className="w-full"
              title="Não foi possível salvar o funcionário"
              message={error}
            />
          )}
          <button className="btn-quiet" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button
            type="submit"
            form="employee-form"
            className="btn-primary flex items-center justify-center gap-2"
            disabled={busy}
            aria-busy={busy}
          >
            {busy && <Loader2 size={18} className="animate-spin" />}
            {busy ? 'Salvando...' : 'Salvar'}
          </button>
        </>
      }
    >
      <form id="employee-form" onSubmit={save} className="space-y-4">
        <div>
          <label className="text-xs font-semibold block mb-2">
            Nome <span className="text-rose-600">*</span>
          </label>
          <input
            className="field"
            value={name}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            placeholder="Nome do funcionário"
            autoFocus
          />
        </div>
        {employee && (
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={active}
              onChange={(event) => setActive(event.target.checked)}
            />
            Funcionário ativo (aparece nas opções de cadastro)
          </label>
        )}
      </form>
    </Modal>
  );
}
