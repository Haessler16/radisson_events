import {
  ArrowDownRight,
  ArrowUpRight,
  Minus,
  AlertCircle,
  CalendarDays,
  Users,
  Ticket,
  Wallet,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { PageHeader } from '@/components/ui/page-header';
import { formatMoney } from '@/lib/domain/pricing';

export type AnalyticsEventTypeOption = {
  id: string;
  name: string;
};

export type AnalyticsEditionOption = {
  id: string;
  eventTypeId: string;
  year: number;
  label: string;
};

export type EditionComparisonMetrics = {
  reservations: number;
  adults: number;
  children: number;
  courtesy: number;
  guests: number;
  soldCents: number;
  /** null significa que a fonte não permite afirmar o valor recebido. */
  receivedCents: number | null;
  /** null significa que o saldo não pode ser calculado com segurança. */
  pendingCents: number | null;
  financialQuality: 'complete' | 'partial' | 'unknown' | 'review';
  isHistorical: boolean;
  hasDailySnapshots: boolean;
};

export type EventComparisonPanelProps = {
  eventTypes: AnalyticsEventTypeOption[];
  editions: AnalyticsEditionOption[];
  selectedEventTypeId: string;
  referenceEditionId: string;
  comparisonEditionId: string;
  referenceMetrics: EditionComparisonMetrics | null;
  comparisonMetrics: EditionComparisonMetrics | null;
  onEventTypeChange: (eventTypeId: string) => void;
  onReferenceEditionChange: (editionId: string) => void;
  onComparisonEditionChange: (editionId: string) => void;
};

type MetricKey = 'reservations' | 'guests' | 'adults' | 'children' | 'courtesy';

const numberFormat = new Intl.NumberFormat('pt-BR');

function formatNumber(value: number): string {
  return numberFormat.format(value);
}

function getDifference(current: number, previous: number) {
  const absolute = current - previous;
  const percentage = previous > 0 ? (absolute / previous) * 100 : null;

  return {
    absolute,
    percentage,
    direction: absolute > 0 ? 'up' : absolute < 0 ? 'down' : 'flat',
  } as const;
}

function Difference({ current, previous }: { current: number; previous: number }) {
  const difference = getDifference(current, previous);
  const Icon =
    difference.direction === 'up'
      ? ArrowUpRight
      : difference.direction === 'down'
        ? ArrowDownRight
        : Minus;

  const tone =
    difference.direction === 'up'
      ? 'text-emerald-700 dark:text-emerald-300'
      : difference.direction === 'down'
        ? 'text-danger'
        : 'text-muted';

  return (
    <span className={`inline-flex items-center gap-1 text-xs font-semibold ${tone}`}>
      <Icon size={14} aria-hidden />
      {difference.absolute > 0 ? '+' : ''}
      {formatNumber(difference.absolute)}
      {difference.percentage === null
        ? ' · base indisponível'
        : ` · ${difference.percentage > 0 ? '+' : ''}${difference.percentage.toFixed(1).replace('.', ',')}%`}
    </span>
  );
}

function ComparisonCard({
  label,
  icon: Icon,
  current,
  previous,
  currentLabel,
  previousLabel,
}: {
  label: string;
  icon: typeof Ticket;
  current: number;
  previous: number;
  currentLabel: string;
  previousLabel: string;
}) {
  return (
    <article className="panel min-w-0 p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-muted">{label}</span>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface-soft text-gold">
          <Icon size={16} aria-hidden />
        </span>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <div className="min-w-0">
          <div className="text-[10px] text-faint">{currentLabel}</div>
          <div className="mt-1 break-words text-2xl font-semibold tracking-tight">
            {formatNumber(current)}
          </div>
        </div>
        <div className="min-w-0 border-l border-line pl-3">
          <div className="text-[10px] text-faint">{previousLabel}</div>
          <div className="mt-1 break-words text-2xl font-semibold tracking-tight text-ink-soft">
            {formatNumber(previous)}
          </div>
        </div>
      </div>
      <div className="mt-3 border-t border-line pt-3">
        <Difference current={current} previous={previous} />
      </div>
    </article>
  );
}

function FinancialComparison({
  current,
  previous,
  currentLabel,
  previousLabel,
}: {
  current: EditionComparisonMetrics;
  previous: EditionComparisonMetrics;
  currentLabel: string;
  previousLabel: string;
}) {
  const canCompareReceived =
    current.receivedCents !== null && previous.receivedCents !== null;
  const canComparePending =
    current.pendingCents !== null && previous.pendingCents !== null;

  return (
    <section className="panel p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="eyebrow">FINANCEIRO</div>
          <h2 className="mt-1 font-semibold">Valores registrados</h2>
          <p className="mt-1 text-xs text-muted">
            Valores legados da planilha não representam transações de pagamento.
          </p>
        </div>
        <Wallet size={18} className="text-gold" aria-hidden />
      </div>

      <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div>
          <div className="text-xs text-muted">Total registrado</div>
          <div className="mt-1 text-lg font-semibold">{formatMoney(current.soldCents)}</div>
          <div className="text-[11px] text-faint">{currentLabel}</div>
          <div className="mt-2 text-lg font-semibold text-ink-soft">
            {formatMoney(previous.soldCents)}
          </div>
          <div className="text-[11px] text-faint">{previousLabel}</div>
        </div>

        <div>
          <div className="text-xs text-muted">Recebido</div>
          {canCompareReceived ? (
            <>
              <div className="mt-1 text-lg font-semibold">
                {formatMoney(current.receivedCents!)}
              </div>
              <div className="text-[11px] text-faint">{currentLabel}</div>
              <div className="mt-2 text-lg font-semibold text-ink-soft">
                {formatMoney(previous.receivedCents!)}
              </div>
              <div className="text-[11px] text-faint">{previousLabel}</div>
            </>
          ) : (
            <p className="mt-2 text-xs text-muted">
              Não é possível comparar com segurança: dados incompletos.
            </p>
          )}
        </div>

        <div>
          <div className="text-xs text-muted">A cobrar / pendente</div>
          {canComparePending ? (
            <>
              <div className="mt-1 text-lg font-semibold">
                {formatMoney(current.pendingCents!)}
              </div>
              <div className="text-[11px] text-faint">{currentLabel}</div>
              <div className="mt-2 text-lg font-semibold text-ink-soft">
                {formatMoney(previous.pendingCents!)}
              </div>
              <div className="text-[11px] text-faint">{previousLabel}</div>
            </>
          ) : (
            <p className="mt-2 text-xs text-muted">
              Não é possível calcular um saldo confiável para ambas as edições.
            </p>
          )}
        </div>
      </div>

      {(current.financialQuality !== 'complete' ||
        previous.financialQuality !== 'complete') && (
        <div className="mt-5 flex items-start gap-2 rounded-xl border border-line bg-surface-soft p-3 text-xs text-muted">
          <AlertCircle size={15} className="mt-0.5 shrink-0 text-gold" aria-hidden />
          <p>
            Pelo menos uma edição possui informações financeiras parciais ou divergentes.
            Os valores originais foram preservados e não devem ser interpretados como
            conciliação financeira.
          </p>
        </div>
      )}
    </section>
  );
}

export function EventComparisonPanel({
  eventTypes,
  editions,
  selectedEventTypeId,
  referenceEditionId,
  comparisonEditionId,
  referenceMetrics,
  comparisonMetrics,
  onEventTypeChange,
  onReferenceEditionChange,
  onComparisonEditionChange,
}: EventComparisonPanelProps) {
  const availableEditions = editions.filter(
    (edition) => edition.eventTypeId === selectedEventTypeId,
  );
  const referenceEdition = availableEditions.find(
    (edition) => edition.id === referenceEditionId,
  );
  const comparisonEdition = availableEditions.find(
    (edition) => edition.id === comparisonEditionId,
  );

  const hasComparison =
    Boolean(referenceEdition && comparisonEdition) &&
    Boolean(referenceMetrics && comparisonMetrics);

  const metricRows: { key: MetricKey; label: string; current: number; previous: number }[] =
    hasComparison
      ? [
          {
            key: 'reservations',
            label: 'Reservas',
            current: referenceMetrics!.reservations,
            previous: comparisonMetrics!.reservations,
          },
          {
            key: 'guests',
            label: 'Hóspedes',
            current: referenceMetrics!.guests,
            previous: comparisonMetrics!.guests,
          },
          {
            key: 'adults',
            label: 'Adultos',
            current: referenceMetrics!.adults,
            previous: comparisonMetrics!.adults,
          },
          {
            key: 'children',
            label: 'Crianças pagantes',
            current: referenceMetrics!.children,
            previous: comparisonMetrics!.children,
          },
          {
            key: 'courtesy',
            label: 'Cortesias',
            current: referenceMetrics!.courtesy,
            previous: comparisonMetrics!.courtesy,
          },
        ]
      : [];

  const chartData = hasComparison
    ? [
        {
          indicador: 'Adultos',
          referencia: referenceMetrics!.adults,
          comparacao: comparisonMetrics!.adults,
        },
        {
          indicador: 'Crianças',
          referencia: referenceMetrics!.children,
          comparacao: comparisonMetrics!.children,
        },
        {
          indicador: 'Cortesias',
          referencia: referenceMetrics!.courtesy,
          comparacao: comparisonMetrics!.courtesy,
        },
      ]
    : [];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="HISTÓRICO · COMPARATIVO"
        title={
          <>
            Análise de eventos<span className="text-gold">.</span>
          </>
        }
        subtitle="Compare os resultados finais de cada edição e acompanhe a evolução entre anos."
      />

      <section className="panel p-4 sm:p-5">
        <div className="mb-4 flex items-center gap-2">
          <CalendarDays size={16} className="text-gold" aria-hidden />
          <h2 className="text-sm font-semibold">Selecionar comparação</h2>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="min-w-0">
            <label htmlFor="analytics-event-type" className="mb-1.5 block text-[10px] font-semibold text-muted">
              Tipo de evento
            </label>
            <select
              id="analytics-event-type"
              className="field"
              value={selectedEventTypeId}
              onChange={(event) => onEventTypeChange(event.target.value)}
            >
              {eventTypes.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor="analytics-reference" className="mb-1.5 block text-[10px] font-semibold text-muted">
              Edição de referência
            </label>
            <select
              id="analytics-reference"
              className="field"
              value={referenceEditionId}
              onChange={(event) => onReferenceEditionChange(event.target.value)}
              disabled={availableEditions.length === 0}
            >
              {availableEditions.map((edition) => (
                <option key={edition.id} value={edition.id}>
                  {edition.label}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor="analytics-comparison" className="mb-1.5 block text-[10px] font-semibold text-muted">
              Comparar com
            </label>
            <select
              id="analytics-comparison"
              className="field"
              value={comparisonEditionId}
              onChange={(event) => onComparisonEditionChange(event.target.value)}
              disabled={availableEditions.length < 2}
            >
              {availableEditions.map((edition) => (
                <option key={edition.id} value={edition.id}>
                  {edition.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {!hasComparison ? (
        <section className="panel flex flex-col items-center px-6 py-12 text-center">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-surface-soft text-gold">
            <CalendarDays size={19} aria-hidden />
          </span>
          <h2 className="mt-4 font-semibold">Ainda não há duas edições para comparar</h2>
          <p className="mt-1 max-w-md text-xs leading-relaxed text-muted">
            Cadastre ou importe outra edição deste tipo de evento. Quando os dados estiverem
            disponíveis, a comparação aparecerá aqui.
          </p>
        </section>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="eyebrow">RESULTADO COMPARATIVO</div>
              <h2 className="mt-1 text-base font-semibold">
                {eventTypes.find((type) => type.id === selectedEventTypeId)?.name}
              </h2>
            </div>
            <span className="pill border border-line bg-surface text-muted">
              {referenceEdition!.year} vs. {comparisonEdition!.year}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <ComparisonCard
              label="Reservas"
              icon={Ticket}
              current={referenceMetrics!.reservations}
              previous={comparisonMetrics!.reservations}
              currentLabel={String(referenceEdition!.year)}
              previousLabel={String(comparisonEdition!.year)}
            />
            <ComparisonCard
              label="Hóspedes"
              icon={Users}
              current={referenceMetrics!.guests}
              previous={comparisonMetrics!.guests}
              currentLabel={String(referenceEdition!.year)}
              previousLabel={String(comparisonEdition!.year)}
            />
            <ComparisonCard
              label="Adultos"
              icon={Users}
              current={referenceMetrics!.adults}
              previous={comparisonMetrics!.adults}
              currentLabel={String(referenceEdition!.year)}
              previousLabel={String(comparisonEdition!.year)}
            />
            <ComparisonCard
              label="Crianças pagantes"
              icon={Users}
              current={referenceMetrics!.children}
              previous={comparisonMetrics!.children}
              currentLabel={String(referenceEdition!.year)}
              previousLabel={String(comparisonEdition!.year)}
            />
            <ComparisonCard
              label="Cortesias"
              icon={Users}
              current={referenceMetrics!.courtesy}
              previous={comparisonMetrics!.courtesy}
              currentLabel={String(referenceEdition!.year)}
              previousLabel={String(comparisonEdition!.year)}
            />
          </div>

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.2fr_0.8fr]">
            <section className="panel min-w-0 p-5 sm:p-6">
              <div>
                <div className="eyebrow">PERFIL DE PÚBLICO</div>
                <h2 className="mt-1 font-semibold">Composição de hóspedes</h2>
                <p className="mt-1 text-xs text-muted">
                  Distribuição de adultos, crianças pagantes e cortesias por edição.
                </p>
              </div>
              <div className="mt-5 h-[260px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                    <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="indicador"
                      tick={{ fill: 'var(--muted)', fontSize: 11 }}
                      axisLine={{ stroke: 'var(--line)' }}
                      tickLine={false}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fill: 'var(--muted)', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={{
                        background: 'var(--surface)',
                        border: '1px solid var(--line)',
                        borderRadius: 12,
                        color: 'var(--ink)',
                        fontSize: 12,
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: 11, color: 'var(--muted)' }} />
                    <Bar
                      dataKey="referencia"
                      name={String(referenceEdition!.year)}
                      fill="var(--gold)"
                      radius={[5, 5, 0, 0]}
                      maxBarSize={34}
                    />
                    <Bar
                      dataKey="comparacao"
                      name={String(comparisonEdition!.year)}
                      fill="var(--olive)"
                      radius={[5, 5, 0, 0]}
                      maxBarSize={34}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>

            <section className="panel p-5 sm:p-6">
              <div className="eyebrow">RESUMO</div>
              <h2 className="mt-1 font-semibold">Variação entre edições</h2>
              <div className="mt-4 space-y-4">
                {metricRows.map((metric) => (
                  <div key={metric.key} className="flex items-center justify-between gap-3 border-b border-line pb-3 last:border-0 last:pb-0">
                    <div className="min-w-0">
                      <div className="text-xs text-muted">{metric.label}</div>
                      <div className="mt-1 text-sm font-semibold">
                        {formatNumber(metric.current)}
                        <span className="mx-1.5 text-faint">→</span>
                        <span className="text-ink-soft">{formatNumber(metric.previous)}</span>
                      </div>
                    </div>
                    <Difference current={metric.current} previous={metric.previous} />
                  </div>
                ))}
              </div>
            </section>
          </div>

          <FinancialComparison
            current={referenceMetrics!}
            previous={comparisonMetrics!}
            currentLabel={String(referenceEdition!.year)}
            previousLabel={String(comparisonEdition!.year)}
          />

          <section className="panel overflow-hidden">
            <div className="p-5">
              <div className="eyebrow">DETALHAMENTO</div>
              <h2 className="mt-1 font-semibold">Indicadores por edição</h2>
            </div>
            <div className="table-wrap">
              <table className="min-w-[620px]">
                <thead>
                  <tr>
                    <th>Indicador</th>
                    <th>{referenceEdition!.year}</th>
                    <th>{comparisonEdition!.year}</th>
                    <th>Diferença</th>
                  </tr>
                </thead>
                <tbody>
                  {metricRows.map((metric) => (
                    <tr key={metric.key}>
                      <td className="font-medium text-ink">{metric.label}</td>
                      <td>{formatNumber(metric.current)}</td>
                      <td>{formatNumber(metric.previous)}</td>
                      <td><Difference current={metric.current} previous={metric.previous} /></td>
                    </tr>
                  ))}
                  <tr>
                    <td className="font-medium text-ink">Valor total registrado</td>
                    <td>{formatMoney(referenceMetrics!.soldCents)}</td>
                    <td>{formatMoney(comparisonMetrics!.soldCents)}</td>
                    <td className="text-muted">Comparação nominal</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {[referenceMetrics!, comparisonMetrics!].map((metrics, index) => {
              const edition = index === 0 ? referenceEdition! : comparisonEdition!;
              return (
                <div key={edition.id} className="flex items-start gap-2 rounded-xl border border-line bg-surface-soft p-3 text-xs text-muted">
                  <AlertCircle size={15} className="mt-0.5 shrink-0 text-gold" aria-hidden />
                  <p>
                    <strong className="font-semibold text-ink">{edition.year}:</strong>{' '}
                    {metrics.isHistorical
                      ? 'Resultado histórico importado.'
                      : 'Dados operacionais da edição.'}{' '}
                    {metrics.hasDailySnapshots
                      ? 'Há snapshots disponíveis para análise de evolução.'
                      : 'Não há histórico diário de evolução para esta edição.'}
                  </p>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
