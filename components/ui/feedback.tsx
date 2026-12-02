import { AlertCircle, Loader2 } from 'lucide-react';

export function LoadingState({
  label = 'Carregando...',
  className = '',
}: {
  label?: string;
  className?: string;
}) {
  return (
    <div
      className={`panel flex flex-col items-center justify-center gap-3 p-10 text-center ${className}`}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#f4f2ec] text-[#917b56]">
        <Loader2 size={26} className="animate-spin" strokeWidth={1.8} />
      </span>
      <span className="text-sm text-[#8b867a]">{label}</span>
    </div>
  );
}

export function ErrorBanner({
  message,
  title = 'Não foi possível concluir a ação',
  className = '',
}: {
  message: string;
  title?: string;
  className?: string;
}) {
  return (
    <div
      role="alert"
      aria-live="assertive"
      className={`flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 ${className}`}
    >
      <AlertCircle size={18} className="mt-0.5 shrink-0" strokeWidth={2} />
      <div className="min-w-0">
        <div className="font-semibold">{title}</div>
        <p className="mt-0.5 leading-relaxed">{message}</p>
      </div>
    </div>
  );
}
