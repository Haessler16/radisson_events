import type { ReservationStatus } from '@/lib/domain/types';

const styles: Record<ReservationStatus, string> = {
  Pago: 'bg-emerald-50 text-emerald-700',
  'Pagamento parcial': 'bg-amber-50 text-amber-700',
  'Aguardando pagamento': 'bg-orange-50 text-orange-700',
  Cancelado: 'bg-rose-50 text-rose-700',
  'Lista de espera': 'bg-surface-muted text-ink-soft',
};

export function StatusPill({ status }: { status: ReservationStatus }) {
  return <span className={`pill ${styles[status]}`}>{status}</span>;
}
