import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { AnimatedNumber } from './animated-number';

export function StatCard({
  label,
  value,
  sub,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  sub: ReactNode;
  icon: LucideIcon;
  tone?: 'gold' | 'green' | 'amber';
}) {
  const toneClass =
    tone === 'green'
      ? 'bg-emerald-50 text-emerald-700'
      : tone === 'amber'
        ? 'bg-amber-50 text-amber-700'
        : 'bg-surface-soft text-gold';
  return (
    <div className="panel p-5">
      <div className="flex justify-between items-start gap-3">
        <span className="text-xs text-muted">{label}</span>
        <span className={`h-8 w-8 rounded-lg flex items-center justify-center shrink-0 ${toneClass}`}>
          <Icon size={16} />
        </span>
      </div>
      <div className="stat-number mt-3 break-words">
        <AnimatedNumber value={value} />
      </div>
      <div className="text-[12px] text-faint mt-2 leading-relaxed">{sub}</div>
    </div>
  );
}
