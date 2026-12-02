import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="text-center py-12 px-4">
      <span className="h-12 w-12 rounded-2xl bg-[#f4f2ec] text-[#917b56] inline-flex items-center justify-center">
        <Icon size={20} />
      </span>
      <h3 className="text-sm font-semibold mt-4">{title}</h3>
      <p className="text-xs text-[#8b867a] mt-1 max-w-sm mx-auto leading-relaxed">{description}</p>
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}
