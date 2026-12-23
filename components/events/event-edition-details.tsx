'use client';

import { useEffect, useState } from 'react';
import { CalendarDays, Loader2, Lock, Pencil, Users, Wallet } from 'lucide-react';
import type { EventRecord, EventStatus } from '@/lib/domain/types';
import {
  EVENT_STATUS_LABELS,
  EVENT_STATUSES,
} from '@/lib/domain/event-management';
import { computeEditionMetrics, resolveEventType } from '@/lib/domain/analytics';
import { resolveEventIdentityForEdition } from '@/lib/ui/event-identity';
import { currentPeriodEvents } from '@/lib/domain/event-period';
import { formatMoney } from '@/lib/domain/pricing';
import { LAST_CURRENT_EDITION_MESSAGE } from '@/lib/domain/event-status';
import { useApp } from '../app-provider';
import { Modal } from '../ui/modal';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { ErrorBanner } from '../ui/feedback';
import { EventStatusBadge } from './event-status-badge';

function displayDate(value: string): string {
  if (!value) return 'Data a definir';
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('pt-BR');
}

export function EventEditionDetails({
  edition,
  canManage,
  onClose,
  onEdit,
}: {
  edition: EventRecord;
  canManage: boolean;
  onClose: () => void;
  onEdit: (edition: EventRecord) => void;
}) {
  const { data, mutate, notify } = useApp();
  const [status, setStatus] = useState<EventStatus>(edition.status ?? 'open');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmArchive, setConfirmArchive] = useState(false);

  useEffect(() => {
    setStatus(edition.status ?? 'open');
  }, [edition.id, edition.status]);

  if (!data) return null;

  const metrics = computeEditionMetrics({
    event: edition,
    reservations: data.reservations,
    payments: data.payments,
    legacyFinancials: data.legacyFinancials,
    snapshots: data.metricSnapshots,
  });
  const type = resolveEventType(edition, data.eventTypes);
  const identity = resolveEventIdentityForEdition(edition, data.eventTypes);
  const currentIds = currentPeriodEvents(data.events).map((event) => event.id);
  const isCurrent = currentIds.includes(edition.id);
  const rawReservations = data.reservations.filter(
    (reservation) => reservation.eventId === edition.id,
  ).length;
  const isArchived = status === 'archived';

  async function changeStatus(nextStatus: EventStatus) {
    setBusy(true);
    setError('');
    try {
      await mutate(`/api/events/editions/${edition.id}`, 'PATCH', { status: nextStatus });
      notify(`Estado alterado para ${EVENT_STATUS_LABELS[nextStatus].toLowerCase()}.`);
      setConfirmArchive(false);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível alterar o estado da edição.',
      );
    } finally {
      setBusy(false);
    }
  }

  function saveStatus() {
    if (status === edition.status) return;
    if (status === 'archived') {
      setConfirmArchive(true);
      return;
    }
    void changeStatus(status);
  }

  async function toggleCurrentPeriod() {
    setError('');
    if (!isCurrent) {
      if (isArchived || status === 'closed') {
        setError('Edições encerradas ou arquivadas não podem entrar no período atual.');
        return;
      }
      setBusy(true);
      try {
        await mutate('/api/events/period', 'PUT', {
          eventIds: [...new Set([...currentIds, edition.id])],
        });
        notify('Edição incluída no período operacional atual.');
      } catch (requestError) {
        setError(
          requestError instanceof Error
            ? requestError.message
            : 'Não foi possível alterar o período atual.',
        );
      } finally {
        setBusy(false);
      }
      return;
    }

    const nextIds = currentIds.filter((id) => id !== edition.id);
    if (nextIds.length === 0) {
      setError(LAST_CURRENT_EDITION_MESSAGE);
      return;
    }
    setBusy(true);
    try {
      await mutate('/api/events/period', 'PUT', { eventIds: nextIds });
      notify('Edição retirada do período operacional atual.');
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível alterar o período atual.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Modal
        title={`${edition.name} ${edition.editionYear ?? ''}`.trim()}
        eyebrow="DETALHES DA EDIÇÃO"
        subtitle="Consulte e ajuste a edição. Reservas e valores registrados não são recalculados automaticamente."
        onClose={onClose}
        maxWidth="max-w-[820px]"
        footer={
          <>
            <button type="button" className="btn-quiet" onClick={onClose} disabled={busy}>
              Fechar
            </button>
            {canManage && (
              <button
                type="button"
                className="btn-primary flex items-center gap-2"
                onClick={() => onEdit(edition)}
                disabled={busy}
              >
                <Pencil size={14} /> Editar edição
              </button>
            )}
          </>
        }
      >
        <div className="space-y-5">
          <section
            className={`event-tone-${identity.key} event-card rounded-xl p-4`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="eyebrow">IDENTIFICAÇÃO</div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-sm font-semibold">
                  <span className="event-chip inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold">
                    <span className="event-dot h-1.5 w-1.5 rounded-full" aria-hidden />
                    {type.name}
                  </span>
                  <EventStatusBadge status={status} />
                  {isCurrent && (
                    <span className="pill bg-surface text-gold border border-gold">Período atual</span>
                  )}
                </div>
              </div>
              <div className="text-right text-[11px] text-muted">
                <div>{edition.editionYear ?? 'Ano não informado'}</div>
                <div>{displayDate(edition.eventDate)}</div>
              </div>
            </div>
            {edition.description && (
              <p className="mt-3 text-xs text-ink-soft leading-relaxed">{edition.description}</p>
            )}
          </section>

          <section>
            <div className="eyebrow mb-2">COMERCIAL</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-line p-3">
                <div className="text-muted">Preço adulto</div>
                <div className="font-semibold text-base mt-1">
                  {formatMoney(edition.adultPriceCents)}
                </div>
              </div>
              <div className="rounded-xl border border-line p-3">
                <div className="text-muted">Preço criança</div>
                <div className="font-semibold text-base mt-1">
                  {formatMoney(edition.childPriceCents)}
                </div>
              </div>
            </div>
          </section>

          <section>
            <div className="eyebrow mb-2">OPERAÇÃO</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="rounded-xl border border-line p-4">
                <div className="text-xs font-semibold">Estado da edição</div>
                {canManage ? (
                  <>
                    <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                      <select
                        className="field !py-2 text-xs min-w-0"
                        value={status}
                        onChange={(event) => setStatus(event.target.value as EventStatus)}
                        disabled={busy}
                        aria-label="Estado da edição"
                      >
                        {EVENT_STATUSES.map((value) => (
                          <option key={value} value={value}>
                            {EVENT_STATUS_LABELS[value]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="btn-quiet !py-2 text-xs whitespace-nowrap"
                        onClick={saveStatus}
                        disabled={busy || status === edition.status}
                      >
                        {busy ? <Loader2 size={13} className="animate-spin inline" /> : 'Salvar estado'}
                      </button>
                    </div>
                    {status === 'archived' && (
                      <p className="mt-2 text-[10px] text-amber-800 leading-relaxed">
                        Arquivar mantém reservas e histórico somente leitura.
                      </p>
                    )}
                  </>
                ) : (
                  <div className="mt-2 flex items-center gap-2">
                    <EventStatusBadge status={edition.status} />
                    <span className="text-[11px] text-muted">
                      Alterações de estado são administrativas.
                    </span>
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-line p-4">
                <div className="text-xs font-semibold">Período operacional atual</div>
                <p className="text-[11px] text-muted mt-1">
                  {isCurrent
                    ? 'Esta edição aparece no dashboard, reservas e importação atual.'
                    : 'Esta edição não aparece nas telas operacionais atuais.'}
                </p>
                {canManage ? (
                  <button
                    type="button"
                    className="btn-quiet !py-2 text-xs mt-3 flex items-center gap-1.5"
                    onClick={() => void toggleCurrentPeriod()}
                    disabled={busy || (isArchived && !isCurrent)}
                  >
                    {isArchived && !isCurrent && <Lock size={12} />}
                    {isCurrent ? 'Retirar do período atual' : 'Incluir no período atual'}
                  </button>
                ) : (
                  <div className="mt-3 text-[11px] text-muted flex items-center gap-1.5">
                    <Lock size={12} /> Somente administradores alteram o período.
                  </div>
                )}
              </div>
            </div>
          </section>

          <section>
            <div className="eyebrow mb-2">RESUMO</div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {[
                { label: 'Reservas', value: String(metrics.reservations), icon: CalendarDays },
                { label: 'Adultos', value: String(metrics.adults), icon: Users },
                { label: 'Crianças', value: String(metrics.children), icon: Users },
                { label: 'Cortesias', value: String(metrics.courtesy), icon: Users },
                { label: 'Total vendido', value: formatMoney(metrics.soldCents), icon: Wallet },
                {
                  label: 'Total pago',
                  value:
                    metrics.receivedCents === null ? 'Não apurado' : formatMoney(metrics.receivedCents),
                  icon: Wallet,
                },
                {
                  label: 'Saldo pendente',
                  value:
                    metrics.pendingCents === null ? 'Não apurado' : formatMoney(metrics.pendingCents),
                  icon: Wallet,
                },
                {
                  label: 'Reservas totais',
                  value: String(rawReservations),
                  icon: CalendarDays,
                },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <div key={item.label} className="rounded-xl border border-line p-3">
                    <div className="flex items-center gap-1.5 text-[10px] text-muted">
                      <Icon size={11} /> {item.label}
                    </div>
                    <div className="font-semibold mt-1 break-words">{item.value}</div>
                  </div>
                );
              })}
            </div>
            <p className="text-[10px] text-faint mt-2 leading-relaxed">
              Indicadores calculados pelos serviços existentes. Canceladas ficam fora e lista de
              espera fica fora por padrão. Valores históricos não são recalculados.
            </p>
          </section>

          {error && <ErrorBanner title="Não foi possível concluir" message={error} />}
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmArchive}
        title="Arquivar esta edição?"
        message="A edição sai do período atual e fica somente leitura no histórico. Reservas e valores são preservados."
        confirmLabel="Arquivar edição"
        onConfirm={async () => {
          await changeStatus('archived');
        }}
        onClose={() => setConfirmArchive(false)}
      />
    </>
  );
}
