'use client';

import { AlertTriangle, Pencil, ShieldAlert } from 'lucide-react';
import type { ReservationView } from '@/lib/domain/types';
import { formatMoney } from '@/lib/domain/pricing';
import { StatusPill } from '../ui/status-pill';

function needsReview(reservation: ReservationView): boolean {
  return reservation.dataQualityFlags.some((flag) =>
    [
      'pagamento_vazio',
      'pagamento_texto',
      'saldo_divergente',
      'sem_convidados',
      'total_vazio',
      'telefone_vazio',
      'reserva_sem_codigo',
      'carga_inicial',
    ].includes(flag),
  );
}

export function ReservationTable({
  items,
  onEdit,
  emptyMessage = 'Nenhuma reserva encontrada.',
}: {
  items: ReservationView[];
  onEdit?: (reservation: ReservationView) => void;
  emptyMessage?: string;
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Hóspede</th>
            <th>Evento</th>
            <th>Convidados</th>
            <th>Valor total</th>
            <th>Pagamento</th>
            <th>Responsável</th>
            <th>Status</th>
            {onEdit && <th aria-label="Ações" />}
          </tr>
        </thead>
        <tbody>
          {items.length === 0 ? (
            <tr>
              <td colSpan={onEdit ? 8 : 7} className="text-center text-[#999386] py-10">
                {emptyMessage}
              </td>
            </tr>
          ) : (
            items.map((reservation) => (
              <tr key={reservation.id} className="hover:bg-[#fbfaf7]">
                <td>
                  <div className="font-semibold text-[#39372f] flex items-center gap-1.5">
                    {reservation.guestName}
                    {needsReview(reservation) && (
                      <span
                        className="text-amber-600"
                        title="Registro sinalizado para revisão manual"
                        aria-label="Registro sinalizado para revisão"
                      >
                        <AlertTriangle size={13} />
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-[#999386] mt-1">
                    {reservation.bookingCode || reservation.phone || 'Sem contato informado'}
                    {reservation.stay ? ' · com hospedagem' : ''}
                  </div>
                </td>
                <td>
                  <span
                    className={`pill ${
                      reservation.eventName === 'Natal'
                        ? 'bg-[#f7eee9] text-[#9a6856]'
                        : 'bg-[#f0f1e9] text-[#72785b]'
                    }`}
                  >
                    {reservation.eventName}
                  </span>
                  {reservation.waitlist && (
                    <div className="text-[9px] text-slate-500 mt-1">Lista de espera</div>
                  )}
                </td>
                <td className="whitespace-nowrap">
                  {reservation.adults} ad. · {reservation.children} cr.
                  {reservation.courtesy > 0 && (
                    <span className="text-[#999386]"> · {reservation.courtesy} cort.</span>
                  )}
                </td>
                <td className="font-semibold whitespace-nowrap">
                  {formatMoney(reservation.totalCents)}
                  {reservation.isHistorical && (
                    <div
                      className="text-[9px] text-[#a49b88] font-normal"
                      title={`Origem: ${reservation.sourceFile ?? 'planilha'} — valores originais preservados`}
                    >
                      Histórico
                    </div>
                  )}
                  {reservation.statusOverride && (
                    <div className="text-[9px] text-amber-700 font-normal flex items-center gap-1">
                      <ShieldAlert size={10} /> Ajuste manual
                    </div>
                  )}
                </td>
                <td className="whitespace-nowrap">
                  <div>{formatMoney(reservation.paidCents)} recebido</div>
                  <div className="text-[10px] text-[#999386]">
                    {formatMoney(reservation.balanceCents)} pendente
                  </div>
                  {reservation.creditCents > 0 && (
                    <div className="text-[10px] text-emerald-700">
                      crédito de {formatMoney(reservation.creditCents)}
                    </div>
                  )}
                </td>
                <td>{reservation.employeeName}</td>
                <td>
                  <StatusPill status={reservation.status} />
                </td>
                {onEdit && (
                  <td>
                    <button
                      onClick={() => onEdit(reservation)}
                      className="btn-quiet !p-2"
                      aria-label={`Editar reserva de ${reservation.guestName}`}
                    >
                      <Pencil size={13} />
                    </button>
                  </td>
                )}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
