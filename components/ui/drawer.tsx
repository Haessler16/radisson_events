'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import { X } from 'lucide-react';
import { useMotionPreset } from '@/lib/ui/motion';

export function Drawer({
  title,
  eyebrow,
  subtitle,
  onClose,
  children,
  footer,
  labelledBy = 'drawer-title',
  nonModal = false,
}: {
  title: ReactNode;
  eyebrow: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  labelledBy?: string;
  /**
   * Painel flutuante sem backdrop: não escurece, não aplica blur e não
   * intercepta cliques no restante da página (ex.: mapa de mesas).
   */
  nonModal?: boolean;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  const { fade, reduced } = useMotionPreset();

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    if (!nonModal) document.body.style.overflow = 'hidden';
    const focusable = panelRef.current?.querySelector<HTMLElement>(
      'button:not(:disabled), input:not([type="hidden"]), select, textarea',
    );
    focusable?.focus();
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (!nonModal) document.body.style.overflow = previousOverflow;
    };
  }, [nonModal]);

  return (
    <motion.div
      className={`fixed inset-0 z-50 flex justify-end ${
        nonModal ? 'pointer-events-none' : 'modal-backdrop'
      }`}
      {...fade}
      onMouseDown={(event) => {
        if (!nonModal && event.target === event.currentTarget) onClose();
      }}
    >
      <motion.aside
        ref={panelRef}
        initial={{ x: reduced ? 0 : 28, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        exit={{ x: reduced ? 0 : 20, opacity: 0 }}
        transition={{ duration: reduced ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }}
        role="dialog"
        aria-modal={nonModal ? undefined : 'true'}
        aria-labelledby={labelledBy}
        className={`pointer-events-auto flex h-full w-full flex-col border-l border-line bg-surface shadow-2xl sm:max-w-[460px]`}
      >
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-line bg-surface p-4 md:p-5">
          <div className="min-w-0">
            <div className="eyebrow">{eyebrow}</div>
            <h2 id={labelledBy} className="mt-1 text-lg font-semibold">
              {title}
            </h2>
            {subtitle && <p className="mt-1 text-[11px] text-muted">{subtitle}</p>}
          </div>
          <button className="btn-quiet !p-2" onClick={onClose} aria-label="Fechar painel">
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-4 md:p-5">{children}</div>
        {footer && (
          <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t border-line bg-surface p-4">
            {footer}
          </div>
        )}
      </motion.aside>
    </motion.div>
  );
}
