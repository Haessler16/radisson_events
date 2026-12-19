'use client';

import { useMemo, useState } from 'react';
import { Pencil, Plus, Trophy, Users } from 'lucide-react';
import { useApp } from '@/components/app-provider';
import { PageHeader } from '@/components/ui/page-header';
import { sessionHasPermission } from '@/lib/security/session-permissions';
import { EmployeeModal } from '@/components/employees/employee-modal';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/feedback';
import { formatMoney } from '@/lib/domain/pricing';
import type { EmployeeRecord } from '@/lib/domain/types';

export default function EmployeesPage() {
  const { data, mutate, notify, session } = useApp();
  const canManage = sessionHasPermission(session, 'employees.manage');
  const [eventId, setEventId] = useState('all');
  const [includeWaitlist, setIncludeWaitlist] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<EmployeeRecord | null>(null);
  const [toggleTarget, setToggleTarget] = useState<EmployeeRecord | null>(null);

  const ranking = useMemo(() => {
    return (data?.employees ?? [])
      .map((employee) => {
        const reservations = (data?.reservations ?? []).filter(
          (reservation) =>
            reservation.employeeId === employee.id &&
            !reservation.canceledAt &&
            (includeWaitlist || !reservation.waitlist) &&
            (eventId === 'all' || reservation.eventId === eventId),
        );
        return {
          employee,
          count: reservations.length,
          people: reservations.reduce((sum, reservation) => sum + reservation.guestsTotal, 0),
          revenue: reservations.reduce((sum, reservation) => sum + reservation.totalCents, 0),
          received: reservations.reduce((sum, reservation) => sum + reservation.paidCents, 0),
          pending: reservations.reduce((sum, reservation) => sum + reservation.balanceCents, 0),
        };
      })
      .sort((a, b) => b.count - a.count || b.revenue - a.revenue);
  }, [data?.employees, data?.reservations, eventId, includeWaitlist]);

  const activeRanking = ranking.filter((row) => row.employee.active);
  const top = activeRanking.slice(0, 3);
  const maxCount = Math.max(1, activeRanking[0]?.count ?? 0);

  if (!data) {
    return <LoadingState label="Carregando equipe..." />;
  }

  async function toggleActive() {
    if (!toggleTarget) return;
    await mutate(`/api/employees/${toggleTarget.id}`, 'PATCH', {
      active: !toggleTarget.active,
    });
    notify(toggleTarget.active ? 'Funcionário desativado.' : 'Funcionário reativado.');
    setToggleTarget(null);
  }

  return (
    <>
      <PageHeader
        eyebrow="RESULTADOS DA EQUIPE"
        title="Funcionários"
        subtitle="Ranking calculado pelas reservas válidas de cada responsável. Canceladas são sempre excluídas; lista de espera não entra por padrão."
        actions={
          canManage ? (
            <button
              className="btn-primary flex items-center gap-2"
              onClick={() => {
                setEditing(null);
                setModalOpen(true);
              }}
            >
              <Plus size={15} /> Novo funcionário
            </button>
          ) : undefined
        }
      />

      <div className="panel p-4 mb-4 flex flex-col md:flex-row md:items-end gap-3">
        <div className="flex-1 max-w-xs">
          <label className="text-[10px] font-semibold text-muted block mb-1.5">Evento</label>
          <select className="field" value={eventId} onChange={(event) => setEventId(event.target.value)}>
            <option value="all">Todos os eventos</option>
            {data.events.map((event) => (
              <option key={event.id} value={event.id}>
                {event.name}
              </option>
            ))}
          </select>
        </div>
        <label className="flex items-center gap-2 text-xs pb-2.5">
          <input
            type="checkbox"
            checked={includeWaitlist}
            onChange={(event) => setIncludeWaitlist(event.target.checked)}
          />
          Incluir lista de espera no ranking
        </label>
        <span className="text-[10px] text-faint md:ml-auto pb-2.5">
          Critério: quantidade de reservas válidas; desempate pelo faturamento previsto.
        </span>
      </div>

      {top.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
          {top.map((row, index) => (
            <div key={row.employee.id} className="panel p-5">
              <div className="flex items-center justify-between">
                <span className="pill bg-surface-soft text-gold">{index + 1}º lugar</span>
                <Trophy size={16} className={index === 0 ? 'text-gold' : 'text-faint'} />
              </div>
              <div className="text-lg font-semibold mt-3">{row.employee.name}</div>
              <div className="text-xs text-muted mt-1">
                {row.count} reservas · {row.people} pessoas
              </div>
              <div className="text-sm font-semibold mt-3">{formatMoney(row.revenue)}</div>
              <div className="text-[10px] text-faint">{formatMoney(row.received)} recebidos</div>
            </div>
          ))}
        </div>
      )}

      <div className="panel overflow-hidden">
        <div className="p-5 border-b border-line flex flex-wrap justify-between gap-2 items-center">
          <div>
            <div className="eyebrow">RANKING COMPLETO</div>
            <h2 className="font-semibold mt-1">Desempenho por funcionário</h2>
          </div>
          <span className="text-[10px] text-faint">{data.employees.length} cadastrados</span>
        </div>

        {ranking.length === 0 ? (
          <EmptyState
            icon={Users}
            title="Nenhum funcionário cadastrado"
            description="Cadastre a equipe para poder associar reservas e acompanhar o ranking."
            action={
              canManage ? (
                <button
                  className="btn-primary flex items-center gap-2"
                  onClick={() => {
                    setEditing(null);
                    setModalOpen(true);
                  }}
                >
                  <Plus size={15} /> Novo funcionário
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Funcionário</th>
                  <th>Situação</th>
                  <th>Reservas válidas</th>
                  <th>Pessoas</th>
                  <th>Faturamento</th>
                  <th>Recebido</th>
                  <th>Pendente</th>
                  <th aria-label="Ações" />
                </tr>
              </thead>
              <tbody>
                {ranking.map((row, index) => (
                  <tr key={row.employee.id} className="hover:bg-surface-raised">
                    <td>
                      <div className="font-semibold flex items-center gap-2">
                        <span className="w-6 h-6 rounded-full bg-surface-muted text-muted inline-flex items-center justify-center text-[10px] font-bold">
                          {index + 1}
                        </span>
                        {row.employee.name}
                      </div>
                      <div className="h-1.5 bg-surface-muted rounded-full mt-2 overflow-hidden max-w-[220px]">
                        <div
                          className="h-full bg-gold"
                          style={{ width: `${Math.max(1, (row.count / maxCount) * 100)}%` }}
                        />
                      </div>
                    </td>
                    <td>
                      <span
                        className={`pill ${
                          row.employee.active
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-surface-muted text-ink-soft'
                        }`}
                      >
                        {row.employee.active ? 'Ativo' : 'Inativo'}
                      </span>
                    </td>
                    <td className="font-semibold">{row.count}</td>
                    <td>{row.people}</td>
                    <td className="font-semibold">{formatMoney(row.revenue)}</td>
                    <td>{formatMoney(row.received)}</td>
                    <td>{formatMoney(row.pending)}</td>
                    <td>
                      {canManage && (
                        <div className="flex gap-1.5">
                          <button
                            className="btn-quiet !p-2"
                            onClick={() => {
                              setEditing(row.employee);
                              setModalOpen(true);
                            }}
                            aria-label={`Editar ${row.employee.name}`}
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            className="btn-quiet !px-2.5 !py-2 text-[10px]"
                            onClick={() => setToggleTarget(row.employee)}
                          >
                            {row.employee.active ? 'Desativar' : 'Reativar'}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <p className="text-[11px] text-faint mt-3">
        Para manter o ranking correto, selecione o funcionário responsável em cada reserva. Ajustes
        manuais e alterações de estado são registrados na auditoria.
      </p>

      {modalOpen && (
        <EmployeeModal
          employee={editing}
          onClose={() => {
            setModalOpen(false);
            setEditing(null);
          }}
        />
      )}
      <ConfirmDialog
        open={Boolean(toggleTarget)}
        title={toggleTarget?.active ? 'Desativar funcionário' : 'Reativar funcionário'}
        message={
          toggleTarget?.active
            ? 'O funcionário deixará de aparecer nas opções de novas reservas. As reservas existentes são preservadas.'
            : 'O funcionário voltará a aparecer nas opções de novas reservas.'
        }
        confirmLabel={toggleTarget?.active ? 'Desativar' : 'Reativar'}
        danger={Boolean(toggleTarget?.active)}
        onConfirm={toggleActive}
        onClose={() => setToggleTarget(null)}
      />
    </>
  );
}
