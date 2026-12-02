'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Modal } from './modal';

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  requireReason = false,
  reasonLabel = 'Motivo (obrigatório, mínimo 5 caracteres)',
  danger = true,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  requireReason?: boolean;
  reasonLabel?: string;
  danger?: boolean;
  onConfirm: (reason: string) => Promise<void>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setReason('');
      setError('');
    }
  }, [open]);

  if (!open) return null;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (requireReason && reason.trim().length < 5) {
      setError('Informe um motivo com pelo menos 5 caracteres.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onConfirm(reason.trim());
      setBusy(false);
      onClose();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Não foi possível concluir.');
      setBusy(false);
    }
  }

  return (
    <Modal
      title={title}
      eyebrow="CONFIRMAÇÃO"
      subtitle={message}
      onClose={onClose}
      maxWidth="max-w-[480px]"
      footer={
        <>
          <button type="button" className="btn-quiet" onClick={onClose} disabled={busy}>
            Voltar
          </button>
          <button
            type="submit"
            form="confirm-dialog-form"
            className={danger ? 'btn-danger' : 'btn-primary'}
            disabled={busy}
          >
            {busy ? <Loader2 size={14} className="animate-spin inline" /> : confirmLabel}
          </button>
        </>
      }
    >
      <form id="confirm-dialog-form" onSubmit={submit} className="space-y-3">
        {requireReason && (
          <div>
            <label className="text-xs font-semibold block mb-2" htmlFor="confirm-reason">
              {reasonLabel}
            </label>
            <textarea
              id="confirm-reason"
              className="field min-h-[84px]"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Descreva o motivo para o histórico de auditoria..."
            />
          </div>
        )}
        {error && (
          <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
