'use client';

import type { ReactNode } from 'react';
import { motion } from 'framer-motion';
import { useMotionPreset } from '@/lib/ui/motion';

export type EventsTab = 'editions' | 'types';

const TABS: { value: EventsTab; label: string }[] = [
  { value: 'editions', label: 'Edições' },
  { value: 'types', label: 'Tipos de eventos' },
];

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
  const { fade, layout } = useMotionPreset();

  return (
    <div>
      <div
        role="tablist"
        aria-label="Seções de eventos"
        className="inline-flex rounded-[12px] border border-line-strong bg-surface p-1 mb-4"
      >
        {TABS.map((tab) => {
          const selected = value === tab.value;
          return (
            <button
              key={tab.value}
              role="tab"
              aria-selected={selected}
              className={`relative rounded-[9px] px-4 py-2 text-xs transition-colors duration-150 ease-out ${
                selected ? 'text-on-accent font-semibold' : 'text-ink-soft hover:bg-surface-soft'
              }`}
              onClick={() => onChange(tab.value)}
            >
              {selected && (
                <motion.span
                  layoutId="events-tab-indicator"
                  className="absolute inset-0 rounded-[9px] bg-gold"
                  transition={layout}
                  aria-hidden
                />
              )}
              <span className="relative z-10">{tab.label}</span>
            </button>
          );
        })}
      </div>
      <motion.div key={value} role="tabpanel" {...fade}>
        {value === 'editions' ? editions : types}
      </motion.div>
    </div>
  );
}
