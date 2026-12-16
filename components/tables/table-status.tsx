'use client';

import { CheckCircle2, CircleDot, Users, type LucideIcon } from 'lucide-react';
import type { TableOccupancyStatus } from '@/lib/domain/tables';
import { TABLE_STATUS_LABELS } from '@/lib/ui/table-view-model';

export const TABLE_STATUS_STYLES: Record<
  TableOccupancyStatus,
  {
    badge: string;
    border: string;
    text: string;
    icon: LucideIcon;
  }
> = {
  available: {
    badge: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
    border: 'border-emerald-500',
    text: 'text-emerald-700',
    icon: CheckCircle2,
  },
  partial: {
    badge: 'bg-amber-50 text-amber-800 border border-amber-200',
    border: 'border-amber-500',
    text: 'text-amber-700',
    icon: CircleDot,
  },
  full: {
    badge: 'bg-rose-50 text-rose-700 border border-rose-200',
    border: 'border-rose-500',
    text: 'text-rose-700',
    icon: Users,
  },
};

export function TableStatusBadge({
  status,
  active = true,
}: {
  status: TableOccupancyStatus;
  active?: boolean;
}) {
  if (!active) {
    return (
      <span className="pill border border-line bg-surface-muted text-ink-soft">Inativa</span>
    );
  }
  const style = TABLE_STATUS_STYLES[status];
  const Icon = style.icon;
  return (
    <span className={`pill gap-1 ${style.badge}`}>
      <Icon size={11} aria-hidden />
      {TABLE_STATUS_LABELS[status]}
    </span>
  );
}
