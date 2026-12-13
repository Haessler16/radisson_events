'use client';

import type { ReactNode } from 'react';

export type EventsTab = 'editions' | 'types';

export function EventsTabs({
  value,
  onChange,
  editions,
  types,
}: {
  value: EventsTab;
  onChange: (tab: EventsTab) => void;
  editions: ReactNode;
  types: ReactNode;
}) {
  return (
    <div>
      <div
        role="tablist"
        aria-label="Seções de eventos"
        className="inline-flex rounded-[12px] border border-line-strong bg-surface p-1 mb-4"
      >
        <button
          role="tab"
          aria-selected={value === 'editions'}
          className={`rounded-[9px] px-4 py-2 text-xs transition ${
            value === 'editions'
              ? 'bg-gold text-on-accent font-semibold'
              : 'text-ink-soft hover:bg-surface-soft'
          }`}
          onClick={() => onChange('editions')}
        >
          Edições
        </button>
        <button
          role="tab"
          aria-selected={value === 'types'}
          className={`rounded-[9px] px-4 py-2 text-xs transition ${
            value === 'types'
              ? 'bg-gold text-on-accent font-semibold'
              : 'text-ink-soft hover:bg-surface-soft'
          }`}
          onClick={() => onChange('types')}
        >
          Tipos de eventos
        </button>
      </div>
      <div role="tabpanel">{value === 'editions' ? editions : types}</div>
    </div>
  );
}
