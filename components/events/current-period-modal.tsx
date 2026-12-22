'use client';

import { useMemo, useState } from 'react';
import { CalendarDays, Check, Loader2, Lock } from 'lucide-react';
import { useApp } from '../app-provider';
import { Modal } from '../ui/modal';
import { ErrorBanner } from '../ui/feedback';
import {
  currentPeriodEvents,
  editionYear,
  eventIdsOf,
  eventLabel,
} from '@/lib/domain/event-period';
import type { EventRecord, EventStatus } from '@/lib/domain/types';
import { resolveEventIdentityForEdition } from '@/lib/ui/event-identity';

const STATUS_LABEL: Record<EventStatus, string> = {
  planning: 'Em planejamento',
  open: 'Em operação',
  closed: 'Encerrada',
  archived: 'Arquivada',
};

/** Encerrada ou arquivada não pode compor o período operacional atual. */
function selectable(event: EventRecord): boolean {
  const status = event.status ?? 'open';
  return status !== 'closed' && status !== 'archived';
}

function sameSelection(current: Set<string>, next: Set<string>): boolean {
  if (current.size !== next.size) return false;
  for (const id of next) if (!current.has(id)) return false;
  return true;
}

export function CurrentPeriodModal({ onClose }: { onClose: () => void }) {
  const { data, mutate, notify } = useApp();
  const events = useMemo(() => data?.events ?? [], [data?.events]);

  const initial = useMemo(() => eventIdsOf(currentPeriodEvents(events)), [events]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initial));
  const [step, setStep] = useState<'select' | 'confirm'>('select');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const reservationCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const reservation of data?.reservations ?? []) {
      map.set(reservation.eventId, (map.get(reservation.eventId) ?? 0) + 1);
    }
    return map;
  }, [data?.reservations]);

  const groups = useMemo(() => {
    const map = new Map<number, EventRecord[]>();
    for (const event of events) {
      const year = editionYear(event);
      map.set(year, [...(map.get(year) ?? []), event]);
    }
    return [...map.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([year, list]) => ({
        year,
        list: [...list].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
      }));
  }, [events]);

  const chosen = events.filter((event) => selected.has(event.id));
  const leaving = events.filter((event) => initial.has(event.id) && !selected.has(event.id));
  const unchanged = sameSelection(initial, selected);

  function toggle(eventId: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(eventId)) next.delete(eventId);
      else next.add(eventId);
      return next;
    });
  }

  async function confirm() {
    setBusy(true);
    setError('');
    try {
      await mutate('/api/events/period', 'PUT', { eventIds: [...selected] });
      notify('Período atual atualizado.');
      onClose();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível alterar o período atual.',
      );
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Período operacional atual"
      eyebrow={step === 'select' ? 'PASSO 1 DE 2' : 'PASSO 2 DE 2'}
      subtitle="Escolha as edições que estão em operação agora. As reservas não são alteradas."
      onClose={onClose}
      maxWidth="max-w-[620px]"
      footer={
        step === 'select' ? (
          <>
            <button type="button" className="btn-quiet" onClick={onClose}>
              Cancelar
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={() => {
                setError('');
                setStep('confirm');
              }}
              disabled={selected.size === 0 || unchanged}
            >
              Revisar e confirmar
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn-quiet"
              onClick={() => setStep('select')}
              disabled={busy}
            >
              Voltar
            </button>
            <button
              type="button"
              className="btn-primary flex items-center gap-2"
              onClick={() => void confirm()}
              disabled={busy}
              aria-busy={busy}
            >
              {busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
              {busy ? 'Salvando...' : 'Confirmar mudança'}
            </button>
          </>
        )
      }
    >
      {step === 'select' ? (
        <div className="space-y-4">
          <p className="text-xs text-muted leading-relaxed">
            Marque as edições do período atual. Pode haver mais de uma ao mesmo tempo, por exemplo
            Natal 2026 e Réveillon 2026. Edições futuras só entram se você marcar.
          </p>

          {groups.length === 0 && (
            <p className="text-xs text-faint">Nenhuma edição cadastrada.</p>
          )}

          {groups.map((group) => (
            <section key={group.year}>
              <div className="eyebrow mb-2">{group.year > 0 ? group.year : 'Sem ano'}</div>
              <div className="space-y-2">
                {group.list.map((event) => {
                  const disabled = !selectable(event);
                  const isCurrent = initial.has(event.id);
                  const isSelected = selected.has(event.id);
                  const count = reservationCount.get(event.id) ?? 0;
                  const identity = resolveEventIdentityForEdition(
                    event,
                    data?.eventTypes ?? [],
                  );
                  return (
                    <label
                      key={event.id}
                      className={`event-tone-${identity.key} flex items-center gap-3 rounded-xl border px-3 py-2.5 transition ${
                        isSelected
                          ? 'event-chip event-option-selected font-semibold'
                          : 'border-line bg-surface'
                      } ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={disabled}
                        onChange={() => toggle(event.id)}
                      />
                      <span className="event-dot h-2 w-2 shrink-0 rounded-full" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-semibold flex flex-wrap items-center gap-1.5">
                          {eventLabel(event)}
                          {isCurrent && (
                            <span className="event-chip pill rounded-full px-2 py-0.5 text-[10px]">
                              No período
                            </span>
                          )}
                        </span>
                        <span className="block text-[10px] text-faint mt-0.5">
                          {STATUS_LABEL[(event.status ?? 'open') as EventStatus]} · {count}{' '}
                          reserva{count === 1 ? '' : 's'}
                          {disabled
                            ? event.status === 'archived'
                              ? ' · arquivada não pode ser reaberta aqui'
                              : ' · encerrada não pode voltar ao período atual'
                            : ''}
                        </span>
                      </span>
                      {disabled && <Lock size={13} className="shrink-0 text-faint" />}
                    </label>
                  );
                })}
              </div>
            </section>
          ))}

          {unchanged && selected.size > 0 && (
            <p className="text-[11px] text-faint">
              A seleção é igual ao período atual. Marque ou desmarque uma edição para confirmar.
            </p>
          )}
          {selected.size === 0 && (
            <p className="text-[11px] text-amber-800">
              Selecione ao menos uma edição. O período atual não pode ficar vazio.
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl border border-line bg-surface-soft p-4">
            <div className="flex items-center gap-2 text-xs font-semibold">
              <CalendarDays size={15} className="text-gold" /> Período atual passará a ser
            </div>
            <ul className="mt-2 space-y-1 text-xs text-ink-soft">
              {chosen.map((event) => {
                const identity = resolveEventIdentityForEdition(
                  event,
                  data?.eventTypes ?? [],
                );
                return (
                  <li
                    key={event.id}
                    className={`event-tone-${identity.key} flex items-center gap-2`}
                  >
                    <span className="event-dot h-1.5 w-1.5 rounded-full" aria-hidden />
                    <Check size={12} className="event-accent" /> {eventLabel(event)}
                  </li>
                );
              })}
            </ul>
          </div>

          {leaving.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              <div className="font-semibold">Sairão do período atual</div>
              <p className="mt-1">
                {leaving.map((event) => eventLabel(event)).join(' · ')}. Essas edições continuam
                disponíveis no histórico e em Análise.
              </p>
            </div>
          )}

          <p className="text-[11px] text-faint leading-relaxed">
            A mudança altera o recorte do dashboard, da tela de reservas e das importações. Nenhuma
            reserva, pagamento ou valor financeiro é alterado. A ação fica registrada na auditoria.
          </p>
        </div>
      )}

      {error && (
        <ErrorBanner
          className="mt-4"
          title="Não foi possível alterar o período atual"
          message={error}
        />
      )}
    </Modal>
  );
}
