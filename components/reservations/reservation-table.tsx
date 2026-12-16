'use client';

import Link from 'next/link';
import { AlertTriangle, Pencil, ShieldAlert } from 'lucide-react';
import type { ReservationView } from '@/lib/domain/types';
import type { ReservationTableInfo } from '@/lib/ui/table-view-model';
import { formatMoney } from '@/lib/domain/pricing';
import { needsReview } from '@/lib/domain/flags';
import { StatusPill } from '../ui/status-pill';

/** Cores neutras alternadas por edição; não dependem do nome do evento. */
const EVENT_PILL_TONES = [
  'bg-danger-soft text-danger',
  'bg-olive-soft text-olive',
  'bg-gold-soft text-ink',
] as const;

function eventTone(eventSlug: string): string {
  const sum = [...eventSlug].reduce((total, char) => total + char.charCodeAt(0), 0);
  return EVENT_PILL_TONES[sum % EVENT_PILL_TONES.length];
}

export function ReservationTable({
  items,
  onEdit,
  emptyMessage = 'Nenhuma reserva encontrada.',
  showTableColumn = false,
  tableByReservation,
}: {
  items: ReservationView[];
  onEdit?: (reservation: ReservationView) => void;
  emptyMessage?: string;
  showTableColumn?: boolean;
  tableByReservation?: Record<string, ReservationTableInfo>;
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Hóspede</th>
            <th>Evento</th>
            {showTableColumn && <th>Mesa</th>}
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
              <td
                colSpan={7 + (showTableColumn ? 1 : 0) + (onEdit ? 1 : 0)}
                className="text-center text-faint py-10"
              >
                {emptyMessage}
              </td>
            </tr>
          ) : (
            items.map((reservation) => {
              const tableInfo = showTableColumn
                ? tableByReservation?.[reservation.id]
                : undefined;
              return (
              <tr key={reservation.id} className="hover:bg-surface-raised">
                <td>
                  <div className="font-semibold text-ink-soft flex items-center gap-1.5">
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
                  <div className="text-[10px] text-faint mt-1">
                    {reservation.bookingCode || reservation.phone || 'Sem contato informado'}
                    {reservation.stay ? ' · com hospedagem' : ''}
                  </div>
                </td>
                <td>
                  <span
                    className={`pill ${eventTone(reservation.eventSlug || reservation.eventName)}`}
                  >
                    {reservation.eventName}
                  </span>
                  {reservation.waitlist && (
                    <div className="text-[9px] text-ink-soft mt-1">Lista de espera</div>
                  )}
                </td>
                {showTableColumn && (
                  <td className="whitespace-nowrap">
                    {tableInfo ? (
                      <Link
                        href={`/mesas?eventoId=${encodeURIComponent(
                          tableInfo.eventId,
                        )}&mesa=${encodeURIComponent(tableInfo.tableId)}`}
                        className="pill border border-gold bg-gold-soft font-semibold text-ink hover:underline"
                        title={`Abrir o detalhe da mesa ${tableInfo.tableNumber}`}
                      >
                        Mesa {tableInfo.tableNumber}
                      </Link>
                    ) : (
                      <span className="text-faint">Não atribuída</span>
                    )}
                  </td>
                )}
                <td className="whitespace-nowrap">
                  {reservation.adults} ad. · {reservation.children} cr.
                  {reservation.courtesy > 0 && (
                    <span className="text-faint"> · {reservation.courtesy} cort.</span>
                  )}
                </td>
                <td className="font-semibold whitespace-nowrap">
                  {formatMoney(reservation.totalCents)}
                  {reservation.isHistorical && (
                    <div
                      className="text-[9px] text-faint font-normal"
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
                  {reservation.legacyQuality !== null ? (
                    <>
                      <div
                        className="font-semibold"
                        title={`Valor informado na planilha (${reservation.sourceFile ?? 'origem histórica'}). Não é um recebimento operacional.`}
                      >
                        {reservation.legacyPaidCents === null
                          ? 'Pagamento não informado'
                          : `${formatMoney(reservation.legacyPaidCents)} informado`}
                      </div>
                      <div className="text-[10px] text-faint">
                        {reservation.legacyDueCents === null
                          ? 'Saldo não informado na planilha'
                          : `${formatMoney(reservation.legacyDueCents)} a receber (planilha)`}
                      </div>
                      <div className="text-[10px] text-faint">
                        Recebido: {formatMoney(reservation.paidCents)}
                      </div>
                      {reservation.legacyQuality === 'review' && (
                        <div className="text-[10px] text-amber-700">
                          Revisar valores informados
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div>{formatMoney(reservation.paidCents)} recebido</div>
                      <div className="text-[10px] text-faint">
                        {formatMoney(reservation.balanceCents)} pendente
                      </div>
                      {reservation.creditCents > 0 && (
                        <div className="text-[10px] text-emerald-700">
                          crédito de {formatMoney(reservation.creditCents)}
                        </div>
                      )}
                    </>
                  )}
                </td>
                <td>{reservation.employeeName}</td>
                <td>
                  <StatusPill status={reservation.status} />
                  {reservation.isHistorical && (
                    <div className="text-[9px] text-faint mt-1">Pelo recebimento</div>
                  )}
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
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
