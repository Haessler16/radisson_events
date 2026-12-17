'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useMotionPreset } from '@/lib/ui/motion';

function useIsPhone(): boolean {
  const [isPhone, setIsPhone] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(max-width: 639px)');
    const update = () => setIsPhone(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return isPhone;
}

export function Drawer({
  title,
  eyebrow,
  subtitle,
  onClose,
  children,
  footer,
  labelledBy = 'drawer-title',
  nonModal = false,
  mobileSheet = false,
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
  /**
   * Em telas pequenas vira um bottom sheet com estados reduzido/expandido,
   * mantendo visível parte do mapa e as ações do rodapé.
   */
  mobileSheet?: boolean;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  const isPhone = useIsPhone();
  const [expanded, setExpanded] = useState(false);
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
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusable =
      panelRef.current?.querySelector<HTMLElement>('[data-drawer-close]') ??
      panelRef.current?.querySelector<HTMLElement>(
        'button:not(:disabled), input:not([type="hidden"]), select, textarea',
      );
    focusable?.focus();
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (!nonModal) document.body.style.overflow = previousOverflow;
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
    };
  }, [nonModal]);

  const sheetHeightClass = expanded
    ? 'h-[min(78vh,680px)]'
    : 'h-[min(46vh,360px)]';

  return (
    <motion.div
      className={`fixed inset-0 z-50 flex items-end justify-end sm:items-stretch ${
        nonModal ? 'pointer-events-none' : 'modal-backdrop'
      }`}
      {...fade}
      onMouseDown={(event) => {
        if (!nonModal && event.target === event.currentTarget) onClose();
      }}
    >
      <motion.aside
        ref={panelRef}
        initial={
          isPhone
            ? { y: reduced ? 0 : 40, opacity: 0 }
            : { x: reduced ? 0 : 28, opacity: 0 }
        }
        animate={{ x: 0, y: 0, opacity: 1 }}
        exit={
          isPhone
            ? { y: reduced ? 0 : 28, opacity: 0 }
            : { x: reduced ? 0 : 20, opacity: 0 }
        }
        transition={{ duration: reduced ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }}
        role="dialog"
        aria-modal={nonModal ? undefined : 'true'}
        aria-labelledby={labelledBy}
        className={`pointer-events-auto flex min-h-0 w-full flex-col border-line bg-surface shadow-2xl transition-[height] duration-200 ease-out motion-reduce:transition-none ${
          mobileSheet
            ? `rounded-t-2xl border-t ${sheetHeightClass} sm:h-full sm:max-w-[460px] sm:rounded-none sm:border-l sm:border-t-0`
            : 'h-full border-l sm:max-w-[460px]'
        }`}
      >
        <div className="sticky top-0 z-10 shrink-0 border-b border-line bg-surface p-4 md:p-5">
          {mobileSheet && (
            <div className="mb-1 flex justify-center sm:hidden" aria-hidden>
              <span className="h-1.5 w-10 rounded-full bg-line-strong" />
            </div>
          )}
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="eyebrow">{eyebrow}</div>
              <h2 id={labelledBy} className="mt-1 text-lg font-semibold">
                {title}
              </h2>
              {subtitle && <p className="mt-1 text-[11px] text-muted">{subtitle}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {mobileSheet && (
                <button
                  type="button"
                  className="btn-quiet flex h-11 w-11 items-center justify-center !p-0 sm:hidden"
                  onClick={() => setExpanded((value) => !value)}
                  aria-label={expanded ? 'Recolher painel' : 'Expandir painel'}
                  aria-expanded={expanded}
                  title={expanded ? 'Recolher painel' : 'Expandir painel'}
                >
                  {expanded ? (
                    <ChevronDown size={18} aria-hidden />
                  ) : (
                    <ChevronUp size={18} aria-hidden />
                  )}
                </button>
              )}
              <button
                type="button"
                data-drawer-close
                className="btn-quiet flex h-11 w-11 items-center justify-center !p-0"
                onClick={onClose}
                aria-label="Fechar painel"
                title="Fechar painel"
              >
                <X size={18} aria-hidden />
              </button>
            </div>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 md:p-5">
          {children}
        </div>
        {footer && (
          <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-line bg-surface p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            {footer}
          </div>
        )}
      </motion.aside>
    </motion.div>
  );
}
