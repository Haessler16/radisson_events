'use client';

import { useMemo, useState } from 'react';
import { CalendarPlus, CheckCircle2, Loader2, Sparkles } from 'lucide-react';
import type { EventTypeRecord } from '@/lib/domain/types';
import { slugifyEventName } from '@/lib/domain/event-management';
import { useApp } from '../app-provider';
import { Modal } from '../ui/modal';
import { ErrorBanner } from '../ui/feedback';

type Response = { eventType: EventTypeRecord };

export function EventTypeFormDialog({
  eventType,
  onClose,
  onRequestEdition,
}: {
  eventType?: EventTypeRecord | null;
  onClose: () => void;
  onRequestEdition?: (type: EventTypeRecord) => void;
}) {
  const { mutate, notify } = useApp();
  const editing = Boolean(eventType);
  const [name, setName] = useState(eventType?.name ?? '');
  const [description, setDescription] = useState(eventType?.description ?? '');
  const [step, setStep] = useState<'form' | 'created'>('form');
  const [created, setCreated] = useState<EventTypeRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const slugPreview = useMemo(() => slugifyEventName(name || 'tipo-de-evento'), [name]);

  async function submit() {
    setError('');
    if (name.trim().length < 2) {
      setError('Informe o nome do tipo de evento.');
      return;
    }
    setBusy(true);
    try {
      if (editing && eventType) {
        await mutate<Response>(`/api/events/types/${eventType.id}`, 'PATCH', {
          name: name.trim(),
          description: description.trim() || null,
        });
        notify('Tipo de evento atualizado.');
        onClose();
      } else {
        const response = await mutate<Response>('/api/events/types', 'POST', {
          name: name.trim(),
          description: description.trim() || null,
        });
        setCreated(response.eventType);
        setStep('created');
        notify('Tipo de evento criado.');
      }
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível salvar o tipo de evento.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={editing ? 'Editar tipo de evento' : 'Novo tipo de evento'}
      eyebrow="TIPOS DE EVENTOS"
      subtitle={
        editing
          ? 'A alteração não afeta edições, reservas ou históricos existentes.'
          : 'Crie uma categoria reutilizável, como Páscoa ou Dia das Mães.'
      }
      onClose={onClose}
      maxWidth="max-w-[560px]"
      footer={
        step === 'form' ? (
          <>
            <button type="button" className="btn-quiet" onClick={onClose} disabled={busy}>
              Cancelar
            </button>
            <button
              type="submit"
              form="event-type-form"
              className="btn-primary flex items-center gap-2"
              disabled={busy}
              aria-busy={busy}
            >
              {busy && <Loader2 size={14} className="animate-spin" />}
              {busy ? 'Salvando...' : editing ? 'Salvar tipo' : 'Criar tipo'}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn-quiet" onClick={onClose}>
              Fechar
            </button>
            {created && onRequestEdition && (
              <button
                type="button"
                className="btn-primary flex items-center gap-2"
                onClick={() => {
                  onRequestEdition(created);
                  onClose();
                }}
              >
                <CalendarPlus size={15} /> Criar primeira edição
              </button>
            )}
          </>
        )
      }
    >
      {step === 'created' && created ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          <div className="flex items-center gap-2 font-semibold">
            <CheckCircle2 size={17} /> {created.name} criado
          </div>
          <p className="mt-1 text-xs leading-relaxed">
            Você pode criar a primeira edição agora ou fazer isso depois em “Nova edição”.
          </p>
        </div>
      ) : (
        <form
          id="event-type-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          className="space-y-4"
          noValidate
        >
          <div>
            <label className="text-xs font-semibold block mb-2" htmlFor="event-type-name">
              Nome do evento <span className="text-rose-600">*</span>
            </label>
            <input
              id="event-type-name"
              className="field"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Ex.: Dia das Mães"
              maxLength={120}
              required
            />
          </div>
          <div>
            <label className="text-xs font-semibold block mb-2" htmlFor="event-type-description">
              Descrição <span className="text-faint font-normal">(opcional)</span>
            </label>
            <textarea
              id="event-type-description"
              className="field min-h-[84px]"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Contexto interno do tipo de evento."
              maxLength={2000}
            />
          </div>
          <div className="rounded-xl border border-line bg-surface-soft px-3 py-2.5 text-[11px] text-muted">
            <span className="inline-flex items-center gap-1.5">
              <Sparkles size={12} className="text-gold" /> Identificador gerado automaticamente
            </span>
            <div className="mt-1 font-mono text-[11px] text-ink-soft">{slugPreview}</div>
          </div>
          {error && <ErrorBanner title="Não foi possível salvar" message={error} />}
        </form>
      )}
    </Modal>
  );
}
