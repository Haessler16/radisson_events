'use client';

import { AnimatePresence, motion } from 'framer-motion';
import { CheckCircle2, Info, XCircle } from 'lucide-react';
import { useMotionPreset } from '@/lib/ui/motion';

export type ToastItem = {
  id: string;
  message: string;
  tone: 'success' | 'error' | 'info';
};

const styles = {
  success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  error: 'border-rose-200 bg-rose-50 text-rose-900',
  info: 'border-line bg-surface text-ink-soft',
};

const icons = {
  success: CheckCircle2,
  error: XCircle,
  info: Info,
};

export function Toasts({ items }: { items: ToastItem[] }) {
  const { toast } = useMotionPreset();

  return (
    <div
      className="fixed bottom-4 right-4 z-[80] w-[calc(100%-2rem)] max-w-sm space-y-2"
      role="status"
      aria-live="polite"
    >
      <AnimatePresence initial={false}>
        {items.map((toast) => {
          const Icon = icons[toast.tone];
          return (
            <motion.div
              key={toast.id}
              {...toast}
              className={`rounded-xl border px-4 py-3 text-xs shadow-lg flex gap-2 items-start ${styles[toast.tone]}`}
            >
              <Icon size={16} className="shrink-0 mt-0.5" />
              <span className="leading-relaxed">{toast.message}</span>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
