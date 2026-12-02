import type { LucideIcon } from 'lucide-react';

export function StatCard({
  label,
  value,
  sub,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  sub: string;
  icon: LucideIcon;
  tone?: 'gold' | 'green' | 'amber';
}) {
  const toneClass =
    tone === 'green'
      ? 'bg-emerald-50 text-emerald-700'
      : tone === 'amber'
        ? 'bg-amber-50 text-amber-700'
        : 'bg-[#f4f2ec] text-[#917b56]';
  return (
    <div className="panel p-5">
      <div className="flex justify-between items-start gap-3">
        <span className="text-xs text-[#8b867a]">{label}</span>
        <span className={`h-8 w-8 rounded-lg flex items-center justify-center shrink-0 ${toneClass}`}>
          <Icon size={16} />
        </span>
      </div>
      <div className="stat-number mt-3 break-words">{value}</div>
      <div className="text-[10px] text-[#9a9589] mt-2 leading-relaxed">{sub}</div>
    </div>
  );
}
