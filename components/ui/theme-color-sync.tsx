'use client';

import { useEffect } from 'react';
import { THEME_COLORS } from '@/lib/ui/theme-colors';

/**
 * Mantém o `theme-color` do navegador alinhado ao tema ativo da aplicação
 * (classe `dark` em `<html>`), cobrindo o toggle manual e os limites de
 * impressão sem depender de `prefers-color-scheme`.
 */
export function ThemeColorSync() {
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) return;

    const sync = () => {
      meta.setAttribute(
        'content',
        document.documentElement.classList.contains('dark')
          ? THEME_COLORS.dark
          : THEME_COLORS.light,
      );
    };

    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, []);

  return null;
}
