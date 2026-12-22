'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, CalendarPlus, Loader2, Plus } from 'lucide-react';
import type { EventRecord, EventStatus, EventTypeRecord } from '@/lib/domain/types';
import {
  EVENT_STATUS_LABELS,
  EVENT_STATUSES,
} from '@/lib/domain/event-management';
import { centsToInput, formatMoney, reaisToCents, totalForCounts } from '@/lib/domain/pricing';
import { resolveEventIdentity } from '@/lib/ui/event-identity';
import { useApp } from '../app-provider';
import { Modal } from '../ui/modal';
import { ErrorBanner } from '../ui/feedback';

type EditionResponse = { event: EventRecord };
type TypeResponse = { eventType: EventTypeRecord };

const STEP_LABEL = ['Identificação', 'Configuração comercial', 'Operação'];

function displayDate(value: string): string {
  if (!value) return 'Data a definir';
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('pt-BR');
}

export function EventEditionFormDialog({
  edition,
  initialTypeId,
  onClose,
  onSaved,
}: {
  edition?: EventRecord | null;
  initialTypeId?: string;
  onClose: () => void;
  onSaved?: (event: EventRecord) => void;
}) {
  const { data, mutate, notify } = useApp();
  const editing = Boolean(edition);
  const events = data?.events ?? [];
  const eventTypes = useMemo(() => data?.eventTypes ?? [], [data?.eventTypes]);
  const selectableTypes = useMemo(
    () =>
      editing
        ? eventTypes
        : eventTypes.filter((type) => type.active),
    [eventTypes, editing],
  );
  const firstType =
    selectableTypes.find((type) => type.id === (edition?.eventTypeId ?? initialTypeId)) ??
    selectableTypes.find((type) => type.active) ??
    selectableTypes[0];
  const initialType =
    eventTypes.find((type) => type.id === (edition?.eventTypeId ?? initialTypeId)) ?? firstType;

  const [step, setStep] = useState(0);
  const [typeId, setTypeId] = useState(initialType?.id ?? '');
  const [editionYear, setEditionYear] = useState(
    String(edition?.editionYear ?? new Date().getFullYear() + 1),
  );
  const [name, setName] = useState(edition?.name ?? initialType?.name ?? '');
  const [eventDate, setEventDate] = useState(edition?.eventDate ?? '');
  const [description, setDescription] = useState(edition?.description ?? '');
  const [adultPrice, setAdultPrice] = useState(
    edition ? centsToInput(edition.adultPriceCents) : '',
  );
  const [childPrice, setChildPrice] = useState(
    edition ? centsToInput(edition.childPriceCents) : '',
  );
  const [status, setStatus] = useState<EventStatus>(edition?.status ?? 'planning');
  const [includeInCurrentPeriod, setIncludeInCurrentPeriod] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showTypeForm, setShowTypeForm] = useState(false);
  const [newTypeName, setNewTypeName] = useState('');
  const [newTypeDescription, setNewTypeDescription] = useState('');
  const [typeBusy, setTypeBusy] = useState(false);
  const [typeError, setTypeError] = useState('');

  const selectedType = eventTypes.find((type) => type.id === typeId) ?? initialType ?? null;
  const identity = resolveEventIdentity({
    eventTypeSlug: selectedType?.slug,
    eventTypeName: selectedType?.name,
    eventName: name,
  });
  const yearNumber = Number(editionYear);
  const adultCents = reaisToCents(adultPrice);
  const childCents = reaisToCents(childPrice);
  const reservationCount = edition
    ? (data?.reservations ?? []).filter((reservation) => reservation.eventId === edition.id).length
    : 0;
  const pricesChanged = Boolean(
    edition &&
      (adultCents !== edition.adultPriceCents || childCents !== edition.childPriceCents),
  );

  function chooseType(nextId: string) {
    const previousDefault = selectedType?.name;
    setTypeId(nextId);
    const nextType = eventTypes.find((type) => type.id === nextId);
    if (nextType && (!name.trim() || name.trim() === previousDefault)) {
      setName(nextType.name);
    }
  }

  async function createTypeInline() {
    setTypeError('');
    if (newTypeName.trim().length < 2) {
      setTypeError('Informe o nome do novo tipo.');
      return;
    }
    setTypeBusy(true);
    try {
      const response = await mutate<TypeResponse>('/api/events/types', 'POST', {
        name: newTypeName.trim(),
        description: newTypeDescription.trim() || null,
      });
      setTypeId(response.eventType.id);
      setName((current) =>
        !current.trim() || current.trim() === selectedType?.name
          ? response.eventType.name
          : current,
      );
      setNewTypeName('');
      setNewTypeDescription('');
      setShowTypeForm(false);
      notify('Tipo de evento criado e selecionado.');
    } catch (requestError) {
      setTypeError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível criar o tipo de evento.',
      );
    } finally {
      setTypeBusy(false);
    }
  }

  function validateStep(current: number): string | null {
    if (current === 0) {
      if (!typeId) return 'Selecione o tipo de evento.';
      if (!Number.isInteger(yearNumber) || yearNumber < 1900 || yearNumber > 2200) {
        return 'Informe um ano de edição válido.';
      }
      if (name.trim().length < 2) return 'Informe o nome visível da edição.';
      return null;
    }
    if (current === 1) {
      if (adultCents < 0 || childCents < 0) return 'Os preços não podem ser negativos.';
      return null;
    }
    return null;
  }

  function goNext() {
    const message = validateStep(step);
    if (message) {
      setError(message);
      return;
    }
    setError('');
    setStep((current) => Math.min(2, current + 1));
  }

  async function submit() {
    const message = validateStep(0) ?? validateStep(1);
    if (message) {
      setError(message);
      return;
    }
    if (!selectedType) {
      setError('Selecione o tipo de evento.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (editing && edition) {
        const response = await mutate<EditionResponse>(
          `/api/events/editions/${edition.id}`,
          'PATCH',
          {
            eventTypeId: typeId,
            editionYear: yearNumber,
            name: name.trim(),
            eventDate: eventDate || null,
            description: description.trim() || null,
            adultPriceCents: adultCents,
            childPriceCents: childCents,
            status,
          },
        );
        notify('Edição atualizada.');
        onSaved?.(response.event);
        onClose();
      } else {
        const response = await mutate<EditionResponse>('/api/events/editions', 'POST', {
          eventTypeId: typeId,
          editionYear: yearNumber,
          name: name.trim(),
          eventDate: eventDate || null,
          description: description.trim() || null,
          adultPriceCents: adultCents,
          childPriceCents: childCents,
          status,
          includeInCurrentPeriod,
        });
        notify('Edição criada.');
        onSaved?.(response.event);
        onClose();
      }
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível salvar a edição.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={editing ? `Editar ${edition?.name ?? 'edição'}` : 'Nova edição'}
      eyebrow={`EDIÇÃO · PASSO ${step + 1} DE 3`}
      subtitle="Configure a edição sem alterar reservas ou valores já registrados."
      onClose={onClose}
      maxWidth="max-w-[760px]"
      footer={
        <>
          <button
            type="button"
            className="btn-quiet"
            onClick={step === 0 ? onClose : () => setStep((current) => current - 1)}
            disabled={busy}
          >
            {step === 0 ? 'Cancelar' : 'Voltar'}
          </button>
          {step < 2 ? (
            <button
              type="button"
              className="btn-primary flex items-center gap-2"
              onClick={goNext}
              disabled={busy}
            >
              Continuar <ArrowRight size={14} />
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary flex items-center gap-2"
              onClick={() => void submit()}
              disabled={busy}
              aria-busy={busy}
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <CalendarPlus size={14} />}
              {busy ? 'Salvando...' : editing ? 'Salvar edição' : 'Criar edição'}
            </button>
          )}
        </>
      }
    >
      <div
        className={`event-tone-${identity.key} event-card mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2.5`}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          <span className="event-dot h-2 w-2 shrink-0 rounded-full" aria-hidden />
          <span className="event-text font-semibold">{identity.label}</span>
          <span className="event-chip inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium">
            {selectedType?.name ?? 'Tipo não selecionado'}
          </span>
          {name.trim() && (
            <span className="truncate text-[11px] text-muted">
              {name.trim()}
              {yearNumber ? ` ${yearNumber}` : ''}
            </span>
          )}
        </div>
        <span className="text-[10px] text-faint">{editing ? 'Editando edição' : 'Nova edição'}</span>
      </div>

      <div className="mb-5 flex flex-wrap gap-1.5" aria-label="Etapas">
        {STEP_LABEL.map((label, index) => (
          <span
            key={label}
            className={`rounded-full border px-2.5 py-1 text-[10px] ${
              index === step
                ? 'border-gold bg-gold-soft text-ink font-semibold'
                : index < step
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-line bg-surface text-faint'
            }`}
          >
            {index + 1}. {label}
          </span>
        ))}
      </div>

      {step === 0 && (
        <div className="space-y-4">
          <div>
            <label className="text-xs font-semibold block mb-2" htmlFor="edition-type">
              Tipo de evento <span className="text-rose-600">*</span>
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <select
                id="edition-type"
                className="field min-w-0"
                value={typeId}
                onChange={(event) => chooseType(event.target.value)}
              >
                {selectableTypes.length === 0 && <option value="">Nenhum tipo ativo</option>}
                {selectableTypes.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                    {!type.active ? ' (inativo)' : ''}
                  </option>
                ))}
              </select>
              {!editing && (
                <button
                  type="button"
                  className="btn-quiet flex items-center justify-center gap-1.5 whitespace-nowrap"
                  onClick={() => setShowTypeForm((current) => !current)}
                >
                  <Plus size={14} /> Criar novo tipo
                </button>
              )}
            </div>
            {selectedType && !selectedType.active && (
              <p className="mt-1 text-[11px] text-amber-800">
                Este tipo está inativo. A edição existente continua válida, mas o tipo não recebe
                novas edições.
              </p>
            )}
          </div>

          {showTypeForm && (
            <div className="rounded-xl border border-line bg-surface-soft p-3 space-y-2">
              <div className="eyebrow">NOVO TIPO SEM SAIR DO FLUXO</div>
              <input
                className="field"
                value={newTypeName}
                onChange={(event) => setNewTypeName(event.target.value)}
                placeholder="Ex.: Páscoa"
                maxLength={120}
              />
              <input
                className="field"
                value={newTypeDescription}
                onChange={(event) => setNewTypeDescription(event.target.value)}
                placeholder="Descrição opcional"
                maxLength={2000}
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  className="btn-primary !py-2 text-xs flex items-center gap-1.5"
                  onClick={() => void createTypeInline()}
                  disabled={typeBusy}
                >
                  {typeBusy && <Loader2 size={13} className="animate-spin" />}
                  Criar e selecionar
                </button>
              </div>
              {typeError && <ErrorBanner title="Não foi possível criar" message={typeError} />}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold block mb-2" htmlFor="edition-year">
                Ano da edição <span className="text-rose-600">*</span>
              </label>
              <input
                id="edition-year"
                type="number"
                className="field"
                value={editionYear}
                min={1900}
                max={2200}
                onChange={(event) => setEditionYear(event.target.value)}
                required
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-2" htmlFor="edition-date">
                Data do evento
              </label>
              <input
                id="edition-date"
                type="date"
                className="field"
                value={eventDate}
                onChange={(event) => setEventDate(event.target.value)}
              />
            </div>
          </div>

          <div>
            <label className="text-xs font-semibold block mb-2" htmlFor="edition-name">
              Nome visível <span className="text-rose-600">*</span>
            </label>
            <input
              id="edition-name"
              className="field"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Ex.: Páscoa"
              maxLength={160}
              required
            />
            <p className="text-[10px] text-faint mt-1">
              O ano é exibido automaticamente: <b>{name.trim() || 'Nome'} {yearNumber || '—'}</b>.
              Use um complemento apenas se precisar diferenciar duas edições do mesmo ano.
            </p>
          </div>

          <div>
            <label className="text-xs font-semibold block mb-2" htmlFor="edition-description">
              Descrição <span className="text-faint font-normal">(opcional)</span>
            </label>
            <textarea
              id="edition-description"
              className="field min-h-[84px]"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={2000}
              placeholder="Informações internas desta edição."
            />
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="space-y-4">
          <p className="text-xs text-muted leading-relaxed">
            Os preços pertencem apenas a esta edição. Edições do mesmo tipo podem ter valores
            diferentes. Valores em reais são convertidos para centavos inteiros no servidor.
          </p>

          {editing && reservationCount > 0 && adultPrice && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle size={14} /> Edição com {reservationCount} reserva(s)
              </div>
              <p className="mt-1 leading-relaxed">
                Alterar preços não recalcula reservas existentes e não modifica valores históricos.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold block mb-2" htmlFor="adult-price">
                Preço adulto (R$)
              </label>
              <input
                id="adult-price"
                className="field"
                inputMode="decimal"
                value={adultPrice}
                onChange={(event) => setAdultPrice(event.target.value)}
                placeholder="0,00"
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-2" htmlFor="child-price">
                Preço criança (R$)
              </label>
              <input
                id="child-price"
                className="field"
                inputMode="decimal"
                value={childPrice}
                onChange={(event) => setChildPrice(event.target.value)}
                placeholder="0,00"
              />
            </div>
          </div>

          <div className="rounded-xl border border-line bg-surface-soft px-3 py-2.5 text-xs">
            <span>
              <b>Cortesias sempre gratuitas</b>
              <span className="block text-[11px] text-muted mt-0.5">
                Convidados de cortesia não entram no total, não geram pagamento e continuam
                contabilizados como pessoas. Não há configuração por edição.
              </span>
            </span>
          </div>

          <div className="rounded-xl border border-line bg-surface-soft p-4">
            <div className="eyebrow">PRÉVIA DE PREÇOS</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3 text-xs">
              <div>
                <div className="text-muted">Adulto</div>
                <div className="font-semibold text-base">{formatMoney(adultCents)}</div>
              </div>
              <div>
                <div className="text-muted">Criança</div>
                <div className="font-semibold text-base">{formatMoney(childCents)}</div>
              </div>
            </div>
            <div className="text-[11px] text-faint mt-3">
              Exemplo: 2 adultos + 1 criança ={' '}
              <b>{formatMoney(totalForCounts(2, 1, adultCents, childCents))}</b>
            </div>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold block mb-2" htmlFor="edition-status">
                Estado inicial
              </label>
              <select
                id="edition-status"
                className="field"
                value={status}
                onChange={(event) => setStatus(event.target.value as EventStatus)}
              >
                {EVENT_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {EVENT_STATUS_LABELS[value]}
                  </option>
                ))}
              </select>
              <p className="text-[10px] text-faint mt-1">
                Novas edições começam em Planejamento por padrão.
              </p>
            </div>
            {!editing && (
              <label className="flex items-start gap-2 self-start rounded-xl border border-line bg-surface-soft px-3 py-2.5 text-xs sm:mt-7">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={includeInCurrentPeriod}
                  onChange={(event) => setIncludeInCurrentPeriod(event.target.checked)}
                  disabled={status === 'closed' || status === 'archived'}
                />
                <span>
                  <b>Incluir no período operacional atual</b>
                  <span className="block text-[11px] text-muted mt-0.5">
                    Decisão explícita. A inclusão usa o serviço transacional de período e pode ser
                    alterada depois.
                  </span>
                </span>
              </label>
            )}
          </div>

          <div className="rounded-xl border border-line bg-surface-soft p-4">
            <div className="eyebrow">RESUMO DA EDIÇÃO</div>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 mt-3 text-xs">
              <div>
                <dt className="text-muted">Tipo</dt>
                <dd className="font-semibold">{selectedType?.name ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-muted">Nome da edição</dt>
                <dd className="font-semibold">
                  {name.trim() || '—'} {yearNumber || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Ano</dt>
                <dd className="font-semibold">{yearNumber || '—'}</dd>
              </div>
              <div>
                <dt className="text-muted">Data</dt>
                <dd className="font-semibold">{displayDate(eventDate)}</dd>
              </div>
              <div>
                <dt className="text-muted">Adulto / Criança</dt>
                <dd className="font-semibold">
                  {formatMoney(adultCents)} · {formatMoney(childCents)}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Estado</dt>
                <dd className="font-semibold">{EVENT_STATUS_LABELS[status]}</dd>
              </div>
              <div>
                <dt className="text-muted">Período operacional</dt>
                <dd className="font-semibold">
                  {editing
                    ? edition?.isCurrentPeriod
                      ? 'No período atual'
                      : 'Fora do período atual'
                    : includeInCurrentPeriod
                      ? 'Incluir agora'
                      : 'Não incluir agora'}
                </dd>
              </div>
            </dl>
          </div>

          {pricesChanged && reservationCount > 0 && (
            <p className="text-[11px] text-amber-800 leading-relaxed">
              Os preços desta edição serão alterados, mas as {reservationCount} reserva(s)
              existentes mantêm o valor registrado.
            </p>
          )}
        </div>
      )}

      {error && <ErrorBanner className="mt-4" title="Revise os dados" message={error} />}
    </Modal>
  );
}
