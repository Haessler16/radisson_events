import { Eye, Pencil } from 'lucide-react';
import type { EventRecord, EventTypeRecord } from '@/lib/domain/types';
import { editionYear, eventLabel } from '@/lib/domain/event-period';
import { resolveEventTypeName } from '@/lib/domain/event-management';
import { formatMoney } from '@/lib/domain/pricing';
import { EventStatusBadge } from './event-status-badge';

function displayDate(value: string): string {
  if (!value) return '—';
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('pt-BR');
}

export function EventEditionsTable({
  items,
  eventTypes,
  reservationCounts,
  soldByEvent,
  canManage,
  onDetails,
  onEdit,
}: {
  items: EventRecord[];
  eventTypes: EventTypeRecord[];
  reservationCounts: Record<string, number>;
  soldByEvent: Record<string, number>;
  canManage: boolean;
  onDetails: (event: EventRecord) => void;
  onEdit: (event: EventRecord) => void;
}) {
  return (
    <div className="table-wrap">
      <table className="!min-w-[900px]">
        <thead>
          <tr>
            <th>Evento</th>
            <th>Tipo</th>
            <th>Data</th>
            <th>Ano</th>
            <th>Estado</th>
            <th>Reservas</th>
            <th>Total vendido</th>
            <th aria-label="Ações" />
          </tr>
        </thead>
        <tbody>
          {items.map((event) => (
            <tr key={event.id} className="hover:bg-surface-raised">
              <td>
                <div className="font-semibold text-ink-soft">{eventLabel(event)}</div>
                <div className="text-[10px] text-faint mt-1">
                  {event.isCurrentPeriod ? 'No período operacional atual' : event.description || '—'}
                </div>
              </td>
              <td className="whitespace-nowrap">{resolveEventTypeName(event, eventTypes)}</td>
              <td className="whitespace-nowrap">{displayDate(event.eventDate)}</td>
              <td className="whitespace-nowrap">{editionYear(event) || '—'}</td>
              <td>
                <EventStatusBadge status={event.status} />
              </td>
              <td className="whitespace-nowrap">{reservationCounts[event.id] ?? 0}</td>
              <td className="whitespace-nowrap font-semibold">
                {formatMoney(soldByEvent[event.id] ?? 0)}
              </td>
              <td>
                <div className="flex justify-end gap-1">
                  <button
                    type="button"
                    className="btn-quiet !py-1.5 !px-2 text-[11px] flex items-center gap-1"
                    onClick={() => onDetails(event)}
                  >
                    <Eye size={12} /> Detalhes
                  </button>
                  {canManage && (
                    <button
                      type="button"
                      className="btn-quiet !py-1.5 !px-2 text-[11px] flex items-center gap-1"
                      onClick={() => onEdit(event)}
                    >
                      <Pencil size={12} /> Editar
                    </button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
