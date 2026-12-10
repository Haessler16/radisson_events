'use client';

import { useEffect, useMemo, useState } from 'react';
import { useApp } from '@/components/app-provider';
import {
  EventComparisonPanel,
  type AnalyticsEventTypeOption,
} from '@/components/analytics/event-comparison';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/feedback';
import { CalendarDays } from 'lucide-react';
import {
  computeEditionMetrics,
  defaultEditionPair,
  editionOptions,
  editionsForType,
  eventTypeOptions,
  type EditionOption,
} from '@/lib/domain/analytics';
import type { EventRecord } from '@/lib/domain/types';

export default function AnalisePage() {
  const { data, loading } = useApp();
  const [eventTypeId, setEventTypeId] = useState('');
  const [referenceEditionId, setReferenceEditionId] = useState('');
  const [comparisonEditionId, setComparisonEditionId] = useState('');

  const events = data?.events ?? [];
  const eventTypes = data?.eventTypes ?? [];

  const types = useMemo<AnalyticsEventTypeOption[]>(
    () => eventTypeOptions(events, eventTypes),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data?.events, data?.eventTypes],
  );

  const editions = useMemo<EditionOption[]>(
    () => editionOptions(events, eventTypes),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data?.events, data?.eventTypes],
  );

  // Seleção inicial: tipo atual e as duas edições mais recentes desse tipo.
  useEffect(() => {
    if (types.length === 0) return;
    if (types.some((type) => type.id === eventTypeId)) return;
    const nextTypeId = types[0].id;
    const pair = defaultEditionPair(editions, nextTypeId);
    setEventTypeId(nextTypeId);
    setReferenceEditionId(pair.referenceEditionId);
    setComparisonEditionId(pair.comparisonEditionId);
  }, [types, editions, eventTypeId]);

  const availableEditions = useMemo(
    () => editionsForType(editions, eventTypeId),
    [editions, eventTypeId],
  );

  const referenceEvent = events.find((event) => event.id === referenceEditionId) ?? null;
  const comparisonEvent = events.find((event) => event.id === comparisonEditionId) ?? null;

  function metricsFor(event: EventRecord | null) {
    if (!event || !data) return null;
    return computeEditionMetrics({
      event,
      reservations: data.reservations,
      payments: data.payments,
      legacyFinancials: data.legacyFinancials,
      snapshots: data.metricSnapshots,
    });
  }

  const referenceMetrics = useMemo(
    () => metricsFor(referenceEvent),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data?.reservations, data?.payments, data?.legacyFinancials, data?.metricSnapshots, referenceEvent],
  );

  const comparisonMetrics = useMemo(
    () => metricsFor(comparisonEvent),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data?.reservations, data?.payments, data?.legacyFinancials, data?.metricSnapshots, comparisonEvent],
  );

  function handleEventTypeChange(nextTypeId: string) {
    const pair = defaultEditionPair(editions, nextTypeId);
    setEventTypeId(nextTypeId);
    setReferenceEditionId(pair.referenceEditionId);
    setComparisonEditionId(pair.comparisonEditionId);
  }

  function handleReferenceChange(nextId: string) {
    setReferenceEditionId(nextId);
    if (nextId === comparisonEditionId) {
      const other = availableEditions.find((edition) => edition.id !== nextId);
      setComparisonEditionId(other?.id ?? '');
    }
  }

  function handleComparisonChange(nextId: string) {
    setComparisonEditionId(nextId);
    if (nextId === referenceEditionId) {
      const other = availableEditions.find((edition) => edition.id !== nextId);
      setReferenceEditionId(other?.id ?? '');
    }
  }

  if (!data) {
    return <LoadingState label="Carregando análise de eventos..." />;
  }

  if (!loading && types.length === 0) {
    return (
      <EmptyState
        icon={CalendarDays}
        title="Nenhuma edição cadastrada"
        description="Cadastre uma edição de evento para começar a comparar resultados entre anos."
      />
    );
  }

  return (
    <EventComparisonPanel
      eventTypes={types}
      editions={editions}
      selectedEventTypeId={eventTypeId}
      referenceEditionId={referenceEditionId}
      comparisonEditionId={comparisonEditionId}
      referenceMetrics={referenceMetrics}
      comparisonMetrics={comparisonMetrics}
      onEventTypeChange={handleEventTypeChange}
      onReferenceEditionChange={handleReferenceChange}
      onComparisonEditionChange={handleComparisonChange}
    />
  );
}
