import { Eye, Pencil } from 'lucide-react';
import type { EventRecord, EventTypeRecord } from '@/lib/domain/types';
import { editionYear, eventLabel } from '@/lib/domain/event-period';
import { resolveEventTypeName } from '@/lib/domain/event-management';
import { resolveEventIdentityForEdition } from '@/lib/ui/event-identity';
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
          {items.map((event) => {
            const identity = resolveEventIdentityForEdition(event, eventTypes);
            return (
            <tr
              key={event.id}
              className={`event-tone-${identity.key} hover:bg-surface-raised`}
            >
              <td>
                <div className="flex items-center gap-2 font-semibold text-ink-soft">
                  <span className="event-dot h-2 w-2 shrink-0 rounded-full" aria-hidden />
                  {eventLabel(event)}
                </div>
                <div className="text-[10px] text-faint mt-1">
                  {event.isCurrentPeriod ? 'No período operacional atual' : event.description || '—'}
                </div>
              </td>
              <td className="whitespace-nowrap">
                <span className="event-chip inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium">
                  <span className="event-dot h-1.5 w-1.5 rounded-full" aria-hidden />
                  {resolveEventTypeName(event, eventTypes)}
                </span>
              </td>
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
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
