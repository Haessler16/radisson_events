import type { EventStatus } from '@/lib/domain/types';
import {
  EVENT_STATUS_LABELS,
  EVENT_STATUS_TONES,
} from '@/lib/domain/event-management';

export function EventStatusBadge({ status }: { status?: EventStatus }) {
  const value = status ?? 'open';
  return (
    <span className={`pill ${EVENT_STATUS_TONES[value]}`}>{EVENT_STATUS_LABELS[value]}</span>
  );
}
