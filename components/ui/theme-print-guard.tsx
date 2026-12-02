'use client';

import { useEffect } from 'react';

/**
 * A impressão deve sair sempre no tema claro. Removemos a classe `dark`
 * apenas durante `beforeprint` e restauramos ao final, cobrindo também as
 * variantes `dark:` do Tailwind.
 */
export function ThemePrintGuard() {
  useEffect(() => {
    let wasDark = false;

    function beforePrint() {
      wasDark = document.documentElement.classList.contains('dark');
      document.documentElement.classList.remove('dark');
    }

    function afterPrint() {
      if (wasDark) document.documentElement.classList.add('dark');
    }

    window.addEventListener('beforeprint', beforePrint);
    window.addEventListener('afterprint', afterPrint);

    return () => {
      window.removeEventListener('beforeprint', beforePrint);
      window.removeEventListener('afterprint', afterPrint);
    };
  }, []);

  return null;
}
