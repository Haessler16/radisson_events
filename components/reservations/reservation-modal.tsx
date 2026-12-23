'use client';

import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  CreditCard,
  Loader2,
  Minus,
  Plus,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { AdminStatus, PaymentMethod, ReservationView } from '@/lib/domain/types';
import {
  deriveStatus,
  formatMoney,
  reaisToCents,
  summarizePayments,
  totalForCounts,
} from '@/lib/domain/pricing';
import { currentPeriodEvents, eventLabel } from '@/lib/domain/event-period';
import { resolveEventIdentityForEdition } from '@/lib/ui/event-identity';
import { useMotionPreset } from '@/lib/ui/motion';
import { useApp } from '../app-provider';
import { Modal } from '../ui/modal';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { StatusPill } from '../ui/status-pill';
import { ErrorBanner } from '../ui/feedback';

const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: 'pix', label: 'PIX' },
  { value: 'cartao', label: 'Cartão' },
  { value: 'dinheiro', label: 'Dinheiro' },
  { value: 'transferencia', label: 'Transferência' },
  { value: 'outro', label: 'Outro' },
];

const OVERRIDE_OPTIONS: { value: AdminStatus | ''; label: string }[] = [
  { value: '', label: 'Automático (calculado pelo saldo)' },
  { value: 'Aguardando pagamento', label: 'Forçar: Aguardando pagamento' },
  { value: 'Pagamento parcial', label: 'Forçar: Pagamento parcial' },
  { value: 'Pago', label: 'Forçar: Pago' },
];

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  type = 'text',
  required,
  maxLength,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: string;
  required?: boolean;
  maxLength?: number;
}) {
  return (
    <div>
      <label className="text-xs font-semibold block mb-2">
        {label} {required && <span className="text-rose-600">*</span>}
      </label>
      <input
        className="field"
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        required={required}
        maxLength={maxLength}
      />
    </div>
  );
}

const FLAG_LABELS: Record<string, string> = {
  carga_inicial: 'Carga inicial de demonstração',
  pagamento_vazio: 'Valor pago em branco na planilha',
  pagamento_texto: 'Pagamento em texto livre na planilha',
  pagamento_negativo: 'Pagamento negativo na planilha',
  total_vazio: 'Valor total em branco na planilha',
  total_texto: 'Valor total em texto na planilha',
  saldo_divergente: 'Saldo informado difere do calculado',
  saldo_texto: 'Saldo informado em texto na planilha',
  saldo_negativo: 'Saldo negativo na planilha',
  sem_convidados: 'Nenhum convidado informado',
  total_zero_pagantes: 'Total zero com pagantes',
  lista_espera: 'Importado da lista de espera',
  funcionario_vazio: 'Funcionário não informado',
  funcionario_novo: 'Funcionário criado na importação',
  funcionario_nao_vinculado: 'Funcionário fora do cadastro; sem vínculo',
  funcionario_invalido: 'Identificador de funcionário inválido; sem vínculo',
  multiplos_codigos_reserva: 'Vários códigos de reserva na mesma linha',
  historical_price_differs_from_current: 'Valor histórico diferente da tabela atual',
  valor_historico: 'Valor histórico diferente da tabela atual',
  duplicado: 'Possível duplicidade',
  telefone_vazio: 'Telefone não informado',
  reserva_sem_codigo: 'Sem número de reserva',
};

export function ReservationModal({
  reservation,
  initialEventId,
  onClose,
}: {
  reservation: ReservationView | null;
  initialEventId?: string;
  onClose: () => void;
}) {
  const { data, actorEmployeeId, mutate, notify } = useApp();
  const { cardHover } = useMotionPreset();
  const editing = Boolean(reservation);
  const events = useMemo(() => data?.events ?? [], [data?.events]);
  // Só edição aberta aceita reserva. Edições em planejamento, encerradas ou
  // arquivadas ficam fora do seletor; ao editar uma reserva existente, a edição
  // dela é mantida para preservar o registro histórico.
  const selectableEvents = useMemo(() => {
    const list = currentPeriodEvents(events).filter(
      (event) => (event.status ?? 'open') === 'open',
    );
    if (reservation) {
      const current = events.find((event) => event.id === reservation.eventId);
      if (current && !list.some((event) => event.id === current.id)) list.push(current);
    }
    return list;
  }, [events, reservation]);
  const defaultEvent =
    selectableEvents.find((event) => event.id === (reservation?.eventId ?? initialEventId)) ??
    selectableEvents[0];

  const [eventId, setEventId] = useState(defaultEvent?.id ?? '');
  const [employeeId, setEmployeeId] = useState(
    reservation?.employeeId ?? actorEmployeeId ?? data?.employees[0]?.id ?? '',
  );
  const [guestName, setGuestName] = useState(reservation?.guestName ?? '');
  const [phone, setPhone] = useState(reservation?.phone ?? '');
  const [bookingCode, setBookingCode] = useState(reservation?.bookingCode ?? '');
  const [stay, setStay] = useState(reservation?.stay ?? false);
  const [adults, setAdults] = useState(reservation?.adults ?? 1);
  const [children, setChildren] = useState(reservation?.children ?? 0);
  const [courtesy, setCourtesy] = useState(reservation?.courtesy ?? 0);
  const [notes, setNotes] = useState(reservation?.notes ?? '');
  const [statusOverride, setStatusOverride] = useState<AdminStatus | ''>(
    reservation?.statusOverride ?? '',
  );
  const [statusOverrideReason, setStatusOverrideReason] = useState(
    reservation?.statusOverrideReason ?? '',
  );
  const [recalculateHistorical, setRecalculateHistorical] = useState(false);

  const [initialPayment, setInitialPayment] = useState('');
  const [initialMethod, setInitialMethod] = useState<PaymentMethod>('pix');
  const [initialPaidAt, setInitialPaidAt] = useState(today());

  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('pix');
  const [paymentDate, setPaymentDate] = useState(today());
  const [paymentNote, setPaymentNote] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<
    null | 'cancel' | 'reactivate' | 'waitlist' | 'leave-waitlist'
  >(null);
  const [paymentToDelete, setPaymentToDelete] = useState<string | null>(null);

  const event = events.find((item) => item.id === eventId);
  const payments = useMemo(
    () =>
      (data?.payments ?? []).filter(
        (payment) => reservation && payment.reservationId === reservation.id,
      ),
    [data?.payments, reservation],
  );
  const paymentSummary = summarizePayments(reservation?.totalCents ?? 0, payments);
  const calculatedTotal =
    event && (!reservation?.isHistorical || recalculateHistorical)
      ? totalForCounts(adults, children, event.adultPriceCents, event.childPriceCents)
      : reservation?.totalCents ?? 0;
  const initialPaymentCents = reaisToCents(initialPayment);
  const previewPaid = editing ? paymentSummary.paidCents : initialPaymentCents;
  const previewBalance = Math.max(0, calculatedTotal - previewPaid);
  const previewCredit = Math.max(0, previewPaid - calculatedTotal);
  const previewStatus = deriveStatus({
    totalCents: calculatedTotal,
    paidCents: previewPaid,
    adults,
    children,
    courtesy,
    canceledAt: reservation?.canceledAt ?? null,
    waitlist: reservation?.waitlist ?? false,
    statusOverride: statusOverride || null,
  });
  const eventChanged = Boolean(reservation && reservation.eventId !== eventId);
  const legacyPaidCents = reservation?.legacyPaidCents ?? null;
  const legacyDueCents = reservation?.legacyDueCents ?? null;
  const hasLegacyRecord = reservation?.legacyQuality != null;

  function chooseEvent(nextEventId: string) {
    setEventId(nextEventId);
    if (reservation?.isHistorical) setRecalculateHistorical(true);
  }

  async function save(eventForm: React.FormEvent) {
    eventForm.preventDefault();
    setError('');
    if (!guestName.trim()) return setError('Informe o nome do responsável.');
    if (!employeeId) return setError('Selecione o funcionário responsável.');
    if (!eventId) return setError('Selecione o evento.');
    if (adults + children + courtesy < 1) return setError('Informe ao menos um convidado.');
    if (statusOverride && statusOverrideReason.trim().length < 5) {
      return setError('O ajuste manual de status exige um motivo com pelo menos 5 caracteres.');
    }
    if (reservation?.isHistorical && eventChanged && !recalculateHistorical) {
      return setError('Confirme o recálculo do valor histórico ao mudar de evento.');
    }
    setBusy(true);
    try {
      if (editing && reservation) {
        await mutate(`/api/reservations/${reservation.id}`, 'PATCH', {
          eventId,
          employeeId,
          guestName,
          phone,
          bookingCode,
          stay,
          adults,
          children,
          courtesy,
          notes,
          statusOverride: statusOverride || null,
          statusOverrideReason: statusOverride ? statusOverrideReason : null,
          recalculateHistorical,
        });
        notify('Reserva atualizada.');
      } else {
        await mutate('/api/reservations', 'POST', {
          eventId,
          employeeId,
          guestName,
          phone,
          bookingCode,
          stay,
          adults,
          children,
          courtesy,
          notes,
          initialPaymentCents,
          paymentMethod: initialMethod,
          paidAt: initialPaidAt,
          statusOverride: statusOverride || null,
          statusOverrideReason: statusOverride ? statusOverrideReason : null,
        });
        notify('Reserva registrada com sucesso.');
      }
      onClose();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Não foi possível salvar.');
    } finally {
      setBusy(false);
    }
  }

  async function addPayment() {
    if (!reservation) return;
    const amountCents = reaisToCents(paymentAmount);
    if (amountCents <= 0) {
      setError('Informe um valor de pagamento maior que zero.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await mutate(`/api/reservations/${reservation.id}/payments`, 'POST', {
        amountCents,
        method: paymentMethod,
        paidAt: paymentDate,
        note: paymentNote,
      });
      setPaymentAmount('');
      setPaymentNote('');
      notify('Pagamento lançado no histórico.');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Falha ao lançar pagamento.');
    } finally {
      setBusy(false);
    }
  }

  async function deletePayment() {
    if (!reservation || !paymentToDelete) return;
    await mutate(
      `/api/reservations/${reservation.id}/payments/${paymentToDelete}`,
      'DELETE',
    );
    notify('Pagamento excluído e registrado na auditoria.');
    setPaymentToDelete(null);
  }

  async function changeState(reason: string) {
    if (!reservation || !confirm) return;
    if (confirm === 'cancel') {
      await mutate(`/api/reservations/${reservation.id}/state`, 'PATCH', {
        canceled: true,
        reason,
      });
      notify('Reserva cancelada.');
    } else if (confirm === 'reactivate') {
      await mutate(`/api/reservations/${reservation.id}/state`, 'PATCH', {
        canceled: false,
        waitlist: false,
        reason,
      });
      notify('Reserva reativada.');
    } else if (confirm === 'waitlist') {
      await mutate(`/api/reservations/${reservation.id}/state`, 'PATCH', {
        waitlist: true,
        reason,
      });
      notify('Reserva movida para lista de espera.');
    } else {
      await mutate(`/api/reservations/${reservation.id}/state`, 'PATCH', {
        waitlist: false,
        reason,
      });
      notify('Reserva removida da lista de espera.');
    }
  }

  const confirmCopy: Record<
    Exclude<typeof confirm, null>,
    { title: string; message: string; label: string; danger: boolean }
  > = {
    cancel: {
      title: 'Cancelar reserva',
      message:
        'A reserva será marcada como cancelada e deixará de entrar nos indicadores e ranking. O histórico de pagamentos é preservado.',
      label: 'Cancelar reserva',
      danger: true,
    },
    reactivate: {
      title: 'Reativar reserva',
      message: 'A reserva voltará a contar nos indicadores e no ranking.',
      label: 'Reativar reserva',
      danger: false,
    },
    waitlist: {
      title: 'Mover para lista de espera',
      message: 'Por padrão, a lista de espera não entra no ranking nem no faturamento previsto.',
      label: 'Mover para lista de espera',
      danger: false,
    },
    'leave-waitlist': {
      title: 'Remover da lista de espera',
      message: 'A reserva voltará a ser considerada válida nos indicadores.',
      label: 'Remover da lista de espera',
      danger: false,
    },
  };

  return (
    <>
      <Modal
        title={editing ? 'Editar reserva' : 'Nova reserva'}
        eyebrow={editing ? 'GESTÃO DE RESERVA' : 'CADASTRO DE RESERVA'}
        subtitle="O total é calculado com valores inteiros em centavos. Reservas históricas não são recalculadas sem confirmação."
        onClose={onClose}
        maxWidth="max-w-[900px]"
        footer={
          <>
            {error && <ErrorBanner className="w-full" message={error} />}
            <button className="btn-quiet" onClick={onClose} disabled={busy}>
              Cancelar
            </button>
            <button
              type="submit"
              form="reservation-form"
              className="btn-primary flex items-center justify-center gap-2"
              disabled={busy}
              aria-busy={busy}
            >
              {busy && <Loader2 size={18} className="animate-spin" />}
              {busy ? 'Salvando...' : editing ? 'Salvar alterações' : 'Registrar reserva'}
            </button>
          </>
        }
      >
        <form id="reservation-form" onSubmit={save} noValidate className="space-y-6">
          <section>
            <label className="text-xs font-semibold block mb-2">Evento</label>
            {selectableEvents.length === 0 ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
                Nenhuma edição aberta no período operacional atual. Abra uma edição em
                Planejamento para “Aberto” antes de registrar reservas.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {selectableEvents.map((item) => {
                  const identity = resolveEventIdentityForEdition(
                    item,
                    data?.eventTypes ?? [],
                  );
                  const selected = eventId === item.id;
                  return (
                    <motion.button
                      type="button"
                      key={item.id}
                      onClick={() => chooseEvent(item.id)}
                      {...cardHover}
                      className={`card-interactive event-tone-${identity.key} rounded-xl p-3 border text-left ${
                        selected
                          ? 'event-option-selected'
                          : 'border-line hover:border-[color:var(--event-primary)]'
                      }`}
                    >
                      <div
                        className={`text-sm font-semibold flex items-center gap-1.5 ${
                          selected ? 'event-text' : ''
                        }`}
                      >
                        <span className="event-dot h-2 w-2 shrink-0 rounded-full" aria-hidden />
                        <CalendarDays size={14} className="event-accent shrink-0" aria-hidden />
                        {eventLabel(item)}
                      </div>
                      <div className="text-[10px] text-muted mt-1 pl-3.5">
                        {formatMoney(item.adultPriceCents)} / adulto ·{' '}
                        {formatMoney(item.childPriceCents)} / criança
                      </div>
                    </motion.button>
                  );
                })}
              </div>
            )}
          </section>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Field
              label="Nome do responsável"
              value={guestName}
              onChange={setGuestName}
              placeholder="Nome completo"
              required
              maxLength={160}
            />
            <Field
              label="Telefone / WhatsApp"
              value={phone}
              onChange={setPhone}
              placeholder="(00) 00000-0000"
              maxLength={40}
            />
            <Field
              label="Número da reserva"
              value={bookingCode}
              onChange={setBookingCode}
              placeholder="Código da reserva no hotel"
              maxLength={60}
            />
            <div>
              <label className="text-xs font-semibold block mb-2">
                Funcionário responsável <span className="text-rose-600">*</span>
              </label>
              <select
                className="field"
                value={employeeId}
                onChange={(eventSelect) => setEmployeeId(eventSelect.target.value)}
              >
                <option value="">Selecione</option>
                {(data?.employees ?? [])
                  .filter((employee) => employee.active || employee.id === employeeId)
                  .map((employee) => (
                    <option key={employee.id} value={employee.id}>
                      {employee.name}
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <section>
            <label className="text-xs font-semibold block mb-3">Quantidade de convidados</label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {[
                { key: 'free', label: '0–6 anos', sub: 'Cortesia', value: courtesy, set: setCourtesy },
                {
                  key: 'child',
                  label: '7–12 anos',
                  sub: event ? `${formatMoney(event.childPriceCents)} cada` : 'Meia entrada',
                  value: children,
                  set: setChildren,
                },
                {
                  key: 'adults',
                  label: 'Adultos / 13+',
                  sub: event ? `${formatMoney(event.adultPriceCents)} cada` : 'Valor integral',
                  value: adults,
                  set: setAdults,
                },
              ].map((item) => (
                <div className="rounded-xl border border-line p-3" key={item.key}>
                  <div className="text-xs font-semibold">{item.label}</div>
                  <div className="text-[10px] text-faint">{item.sub}</div>
                  <div className="mt-3 flex items-stretch overflow-hidden rounded-xl border border-line-strong bg-surface focus-within:border-gold focus-within:ring-[3px] focus-within:ring-[rgba(170,149,111,0.16)]">
                    <button
                      type="button"
                      onClick={() => item.set(Math.max(0, item.value - 1))}
                      disabled={item.value <= 0}
                      aria-label={`Diminuir ${item.label}`}
                      className="flex h-12 w-12 shrink-0 items-center justify-center text-gold transition hover:bg-gold-soft disabled:cursor-not-allowed disabled:opacity-30"
                    >
                      <Minus size={20} strokeWidth={2.5} />
                    </button>
                    <input
                      type="number"
                      min={0}
                      max={200}
                      inputMode="numeric"
                      aria-label={`Quantidade — ${item.label}`}
                      className="counter-input h-12 w-full min-w-0 border-0 bg-transparent text-center text-lg font-semibold text-ink outline-none"
                      value={item.value}
                      onChange={(eventInput) =>
                        item.set(Math.max(0, Math.trunc(Number(eventInput.target.value) || 0)))
                      }
                    />
                    <button
                      type="button"
                      onClick={() => item.set(Math.min(200, item.value + 1))}
                      disabled={item.value >= 200}
                      aria-label={`Aumentar ${item.label}`}
                      className="flex h-12 w-12 shrink-0 items-center justify-center text-gold transition hover:bg-gold-soft disabled:cursor-not-allowed disabled:opacity-30"
                    >
                      <Plus size={20} strokeWidth={2.5} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start">
            <label className="flex items-center gap-2 text-xs mt-1">
              <input
                type="checkbox"
                checked={stay}
                onChange={(eventCheck) => setStay(eventCheck.target.checked)}
              />
              Pacote com hospedagem
            </label>
            <div>
              <label className="text-xs font-semibold block mb-2">Observações</label>
              <textarea
                className="field min-h-[70px]"
                value={notes}
                maxLength={2000}
                onChange={(eventNotes) => setNotes(eventNotes.target.value)}
                placeholder="Informações adicionais..."
              />
            </div>
          </div>

          {reservation?.isHistorical && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
              <div className="font-semibold flex items-center gap-2">
                <AlertTriangle size={14} /> Registro histórico importado
              </div>
              <p className="mt-1 leading-relaxed">
                O valor total original ({formatMoney(reservation.totalCents)}) é preservado. Alterar
                evento ou quantidades não recalcula o valor automaticamente.
              </p>
              <label className="flex items-center gap-2 mt-3 font-semibold">
                <input
                  type="checkbox"
                  checked={recalculateHistorical}
                  onChange={(eventCheck) => setRecalculateHistorical(eventCheck.target.checked)}
                />
                Recalcular com a tabela atual (ação auditada)
              </label>
              {reservation.dataQualityFlags.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1">
                  {reservation.dataQualityFlags.map((flag) => (
                    <span
                      key={flag}
                      className="rounded-full bg-surface border border-amber-200 px-2 py-0.5 text-[10px]"
                    >
                      {FLAG_LABELS[flag] ?? flag}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          <section className="rounded-xl bg-surface-soft p-4">
            <div className="flex flex-wrap justify-between gap-2 text-xs text-muted">
              <span>Resumo financeiro</span>
              <span>
                {adults} adulto(s) · {children} criança(s) pagante(s) · {courtesy} cortesia(s)
              </span>
            </div>
            <div className="flex flex-wrap items-end justify-between gap-3 mt-2">
              <div>
                <div className="text-[10px] text-muted">Valor total</div>
                <div className="text-2xl font-semibold">{formatMoney(calculatedTotal)}</div>
                {reservation?.isHistorical && !recalculateHistorical && (
                  <div className="text-[10px] text-muted">valor histórico preservado</div>
                )}
              </div>
              <StatusPill status={previewStatus} />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-3 pt-3 border-t border-line-strong">
              <div>
                <div className="text-[10px] text-muted">Recebido (operacional)</div>
                <div className="text-sm font-semibold">{formatMoney(previewPaid)}</div>
              </div>
              <div>
                <div className="text-[10px] text-muted">Saldo pendente</div>
                <div className="text-sm font-semibold">{formatMoney(previewBalance)}</div>
              </div>
              <div>
                <div className="text-[10px] text-muted">Crédito</div>
                <div className={`text-sm font-semibold ${previewCredit > 0 ? 'text-emerald-700' : ''}`}>
                  {formatMoney(previewCredit)}
                </div>
              </div>
            </div>
            {hasLegacyRecord && (
              <p className="text-[10px] text-muted mt-3 pt-3 border-t border-line-strong">
                Informado na planilha:{' '}
                {legacyPaidCents === null
                  ? 'pagamento não informado'
                  : `${formatMoney(legacyPaidCents)} pago`}
                {legacyDueCents !== null && ` · ${formatMoney(legacyDueCents)} a receber`}.
                Este valor não é um recebimento operacional e não gera pagamento.
              </p>
            )}
          </section>

          {editing ? (
            <section className="border-t border-line pt-5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="eyebrow">LANÇAMENTOS</div>
                  <h3 className="font-semibold mt-1">Histórico de pagamentos</h3>
                </div>
                <div className="text-xs text-muted">
                  {payments.length} lançamento(s)
                </div>
              </div>
              <div className="mt-3 space-y-2">
                {payments.length === 0 ? (
                  <p className="text-xs text-faint bg-surface-soft border border-line rounded-lg px-3 py-3">
                    Nenhum pagamento operacional lançado.
                    {legacyPaidCents !== null && (
                      <>
                        {' '}
                        A planilha informou {formatMoney(legacyPaidCents)} como pago, sem criar
                        lançamento.
                      </>
                    )}
                  </p>
                ) : (
                  payments.map((payment) => (
                    <div
                      key={payment.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-3 py-2.5"
                    >
                      <div>
                        <div className="text-xs font-semibold">
                          {formatMoney(payment.amountCents)}{' '}
                          <span className="font-normal text-muted">
                            · {PAYMENT_METHODS.find((item) => item.value === payment.method)?.label}
                          </span>
                          {payment.origin === 'imported' && (
                            <span className="ml-2 pill bg-surface-soft text-gold">Importado</span>
                          )}
                        </div>
                        <div className="text-[10px] text-faint mt-0.5">
                          {payment.paidAt}
                          {payment.note ? ` · ${payment.note}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn-quiet !p-2 text-rose-700"
                        onClick={() => setPaymentToDelete(payment.id)}
                        aria-label={`Excluir pagamento de ${formatMoney(payment.amountCents)}`}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))
                )}
              </div>
              <div className="mt-4 rounded-xl border border-line p-3">
                <div className="text-xs font-semibold mb-2 flex items-center gap-1.5">
                  <Plus size={14} /> Lançar novo pagamento
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  <div>
                    <label className="text-[10px] text-muted block mb-1">Valor (R$)</label>
                    <input
                      className="field"
                      inputMode="decimal"
                      value={paymentAmount}
                      onChange={(eventInput) => setPaymentAmount(eventInput.target.value)}
                      placeholder="0,00"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-muted block mb-1">Forma</label>
                    <select
                      className="field"
                      value={paymentMethod}
                      onChange={(eventSelect) =>
                        setPaymentMethod(eventSelect.target.value as PaymentMethod)
                      }
                    >
                      {PAYMENT_METHODS.map((method) => (
                        <option key={method.value} value={method.value}>
                          {method.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] text-muted block mb-1">Data</label>
                    <input
                      type="date"
                      className="field"
                      value={paymentDate}
                      onChange={(eventDate) => setPaymentDate(eventDate.target.value)}
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-muted block mb-1">Observação</label>
                    <input
                      className="field"
                      value={paymentNote}
                      maxLength={500}
                      onChange={(eventNote) => setPaymentNote(eventNote.target.value)}
                      placeholder="Opcional"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-quiet mt-2 flex items-center gap-1.5"
                  onClick={() => void addPayment()}
                  disabled={busy}
                >
                  <CreditCard size={13} /> Lançar pagamento
                </button>
              </div>
            </section>
          ) : (
            <section className="border-t border-line pt-5">
              <h3 className="font-semibold text-sm">Pagamento inicial (opcional)</h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3">
                <Field
                  label="Valor recebido (R$)"
                  value={initialPayment}
                  onChange={setInitialPayment}
                  placeholder="0,00"
                />
                <div>
                  <label className="text-xs font-semibold block mb-2">Forma de pagamento</label>
                  <select
                    className="field"
                    value={initialMethod}
                    onChange={(eventSelect) =>
                      setInitialMethod(eventSelect.target.value as PaymentMethod)
                    }
                  >
                    {PAYMENT_METHODS.map((method) => (
                      <option key={method.value} value={method.value}>
                        {method.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-semibold block mb-2">Data</label>
                  <input
                    type="date"
                    className="field"
                    value={initialPaidAt}
                    onChange={(eventDate) => setInitialPaidAt(eventDate.target.value)}
                  />
                </div>
              </div>
              {previewCredit > 0 && (
                <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 mt-3">
                  O pagamento excede o total em {formatMoney(previewCredit)}. O valor será aceito e
                  exibido como crédito.
                </p>
              )}
            </section>
          )}

          {editing && (
            <section className="border-t border-line pt-5">
              <div className="eyebrow">AJUSTE ADMINISTRATIVO</div>
              <h3 className="font-semibold mt-1">Status e situações especiais</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-3">
                <div>
                  <label className="text-xs font-semibold block mb-2">Status manual</label>
                  <select
                    className="field"
                    value={statusOverride}
                    onChange={(eventSelect) =>
                      setStatusOverride(eventSelect.target.value as AdminStatus | '')
                    }
                  >
                    {OVERRIDE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-semibold block mb-2">Motivo do ajuste</label>
                  <input
                    className="field"
                    value={statusOverrideReason}
                    maxLength={500}
                    onChange={(eventReason) => setStatusOverrideReason(eventReason.target.value)}
                    placeholder="Obrigatório quando houver ajuste"
                    disabled={!statusOverride}
                  />
                </div>
              </div>
              {statusOverride && (
                <p className="text-[10px] text-amber-800 mt-2 flex items-center gap-1">
                  <ShieldAlert size={12} /> O status manual prevalece sobre o cálculo pelo saldo e
                  fica registrado na auditoria.
                </p>
              )}
              <div className="flex flex-wrap gap-2 mt-4">
                {reservation?.canceledAt ? (
                  <button
                    type="button"
                    className="btn-quiet flex items-center gap-1.5"
                    onClick={() => setConfirm('reactivate')}
                  >
                    <CheckCircle2 size={14} /> Reativar reserva
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-quiet flex items-center gap-1.5 text-rose-700"
                    onClick={() => setConfirm('cancel')}
                  >
                    <XCircle size={14} /> Cancelar reserva
                  </button>
                )}
                {reservation?.waitlist ? (
                  <button
                    type="button"
                    className="btn-quiet flex items-center gap-1.5"
                    onClick={() => setConfirm('leave-waitlist')}
                  >
                    <CalendarClock size={14} /> Remover da lista de espera
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-quiet flex items-center gap-1.5"
                    onClick={() => setConfirm('waitlist')}
                  >
                    <CalendarClock size={14} /> Mover para lista de espera
                  </button>
                )}
              </div>
              {reservation?.canceledAt && (
                <p className="text-[10px] text-rose-700 mt-2">
                  Cancelada em {new Date(reservation.canceledAt).toLocaleString('pt-BR')} ·{' '}
                  {reservation.canceledReason}
                </p>
              )}
            </section>
          )}

        </form>
      </Modal>

      {confirm && (
        <ConfirmDialog
          open
          title={confirmCopy[confirm].title}
          message={confirmCopy[confirm].message}
          confirmLabel={confirmCopy[confirm].label}
          danger={confirmCopy[confirm].danger}
          requireReason
          onConfirm={changeState}
          onClose={() => setConfirm(null)}
        />
      )}
      <ConfirmDialog
        open={Boolean(paymentToDelete)}
        title="Excluir pagamento"
        message="O lançamento será removido do histórico e a exclusão ficará registrada na auditoria."
        confirmLabel="Excluir pagamento"
        onConfirm={deletePayment}
        onClose={() => setPaymentToDelete(null)}
      />
    </>
  );
}
