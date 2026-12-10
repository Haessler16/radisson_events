import type { ReservationView } from './types.ts';

/** Flags de qualidade de dados que exigem conferência operacional. */
export const REVIEW_FLAGS = [
  'pagamento_vazio',
  'pagamento_texto',
  'pagamento_negativo',
  'saldo_divergente',
  'saldo_texto',
  'saldo_negativo',
  'sem_convidados',
  'total_vazio',
  'total_texto',
  'telefone_vazio',
  'reserva_sem_codigo',
  'funcionario_vazio',
  'funcionario_nao_vinculado',
  'funcionario_invalido',
  'multiplos_codigos_reserva',
  'nome_ausente',
  'pagamento_acima_total',
  'hospedagem_desconhecida',
  'total_zero_pagantes',
  'conflito_financeiro',
  'conflito_origem',
  'historical_price_differs_from_current',
  'valor_historico',
] as const;

export function needsReview(reservation: Pick<ReservationView, 'dataQualityFlags'>): boolean {
  return reservation.dataQualityFlags.some((flag) =>
    (REVIEW_FLAGS as readonly string[]).includes(flag),
  );
}
