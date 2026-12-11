'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import { X } from 'lucide-react';
import { useMotionPreset } from '@/lib/ui/motion';

export function Modal({
  title,
  eyebrow,
  subtitle,
  onClose,
  children,
  footer,
  maxWidth = 'max-w-[820px]',
  labelledBy = 'modal-title',
}: {
  title: ReactNode;
  eyebrow: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  maxWidth?: string;
  labelledBy?: string;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const { fade, modal } = useMotionPreset();
  // O pai recria `onClose` a cada atualização (o polling de dados acontece a
  // cada 12s). Guardar a referência evita reexecutar o efeito e roubar o foco
  // do campo em que o usuário está digitando.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusable = panelRef.current?.querySelector<HTMLElement>(
      'input:not([type="hidden"]), select, textarea, button',
    );
    focusable?.focus();
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  return (
    <motion.div
      className="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-3 md:p-6"
      {...fade}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <motion.div
        ref={panelRef}
        {...modal}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        className={`bg-surface rounded-2xl w-full ${maxWidth} max-h-[94vh] overflow-auto shadow-2xl`}
      >
        <div className="p-5 md:p-6 border-b border-line flex justify-between items-start gap-3 sticky top-0 bg-surface z-10">
          <div>
            <div className="eyebrow">{eyebrow}</div>
            <h2 id={labelledBy} className="text-xl font-semibold mt-1">
              {title}
            </h2>
            {subtitle && <p className="text-xs text-muted mt-1">{subtitle}</p>}
          </div>
          <button className="btn-quiet !p-2" onClick={onClose} aria-label="Fechar">
            <X size={16} />
          </button>
        </div>
        <div className="p-5 md:p-6">{children}</div>
        {footer && (
          <div className="p-5 border-t border-line flex flex-wrap justify-end gap-2 sticky bottom-0 bg-surface">
            {footer}
          </div>
        )}
      </motion.div>
    </motion.div>
  );
}
