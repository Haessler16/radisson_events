'use client';

import { useEffect } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="min-h-screen flex items-center justify-center bg-[#f7f6f2] p-5">
      <div className="panel w-full max-w-md p-8 text-center">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-700">
          <AlertTriangle size={24} strokeWidth={2} />
        </span>
        <h1 className="text-lg font-semibold mt-4">Algo deu errado</h1>
        <p className="text-xs text-[#8b867a] mt-2 leading-relaxed">
          Não foi possível carregar esta tela. Tente novamente; se o problema persistir, avise a
          equipe responsável.
        </p>
        <button className="btn-primary mt-5 inline-flex items-center gap-2" onClick={reset}>
          <RotateCcw size={16} /> Tentar novamente
        </button>
      </div>
    </main>
  );
}
