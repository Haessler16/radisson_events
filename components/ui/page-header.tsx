import type { ReactNode } from 'react';

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  actions,
}: {
  eyebrow: string;
  title: ReactNode;
  subtitle: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
      <div>
        <div className="eyebrow mb-2">{eyebrow}</div>
        <h1 className="text-[27px] md:text-[32px] tracking-[-.04em] font-semibold">{title}</h1>
        <p className="text-sm text-muted mt-1 max-w-2xl">{subtitle}</p>
      </div>
      {actions && <div className="flex flex-wrap gap-2 self-start shrink-0">{actions}</div>}
    </div>
  );
}
