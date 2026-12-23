import { AlertCircle, Loader2 } from 'lucide-react';

export function Spinner({
  size = 16,
  className = '',
}: {
  size?: number;
  className?: string;
}) {
  return (
    <Loader2
      size={size}
      className={`animate-spin ${className}`}
      strokeWidth={1.8}
      aria-hidden
    />
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`skeleton ${className}`} aria-hidden />;
}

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
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-surface-soft text-gold">
        <Spinner size={26} />
      </span>
      <span className="text-sm text-muted">{label}</span>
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
