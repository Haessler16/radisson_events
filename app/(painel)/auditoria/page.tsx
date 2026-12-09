'use client';

import { useMemo, useState } from 'react';
import { History, Search, ShieldCheck } from 'lucide-react';
import { useApp } from '@/components/app-provider';
import { PageHeader } from '@/components/ui/page-header';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/feedback';

const ACTION_LABELS: Record<string, string> = {
  seed_inicial: 'Carga inicial',
  reserva_criada: 'Reserva criada',
  reserva_atualizada: 'Reserva atualizada',
  reserva_cancelada: 'Reserva cancelada',
  reserva_reativada: 'Reserva reativada',
  estado_alterado: 'Estado alterado',
  pagamento_lancado: 'Pagamento lançado',
  pagamento_excluido: 'Pagamento excluído',
  funcionario_criado: 'Funcionário criado',
  funcionario_atualizado: 'Funcionário atualizado',
  informacoes_atualizadas: 'Informações atualizadas',
  importacao_confirmada: 'Importação confirmada',
  importacao_sincronizada: 'Importação sincronizada',
};

const ENTITY_LABELS: Record<string, string> = {
  reservation: 'Reserva',
  payment: 'Pagamento',
  employee: 'Funcionário',
  info_block: 'Informações',
  import_batch: 'Importação',
  system: 'Sistema',
};

function summarize(log: { beforeState: unknown; afterState: unknown; metadata: unknown }): string {
  const after = (log.afterState ?? {}) as Record<string, unknown>;
  const metadata = (log.metadata ?? {}) as Record<string, unknown>;
  if (typeof after.guestName === 'string') return after.guestName;
  if (typeof after.name === 'string') return after.name;
  if (typeof after.title === 'string') return after.title;
  if (typeof after.amountCents === 'number') return `R$ ${(after.amountCents / 100).toFixed(2)}`;
  if (typeof metadata.motivo === 'string') return metadata.motivo;
  if (typeof metadata.fileName === 'string') return metadata.fileName;
  if (typeof after.fileName === 'string') return after.fileName;
  return '—';
}

export default function AuditPage() {
  const { data } = useApp();
  const [query, setQuery] = useState('');
  const [entity, setEntity] = useState('all');

  const logs = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (data?.auditLogs ?? []).filter((log) => {
      if (entity !== 'all' && log.entityType !== entity) return false;
      if (!term) return true;
      return `${log.action} ${log.actorLabel} ${log.entityId} ${summarize(log)}`
        .toLowerCase()
        .includes(term);
    });
  }, [data?.auditLogs, query, entity]);

  if (!data) {
    return <LoadingState label="Carregando auditoria..." />;
  }

  return (
    <>
      <PageHeader
        eyebrow="SEGURANÇA E RASTREABILIDADE"
        title="Auditoria"
        subtitle="Registro das alterações financeiras e administrativas. Telefones são mascarados nos logs para proteção de dados pessoais."
      />

      <div className="panel p-4 mb-4 grid grid-cols-1 md:grid-cols-[1fr_220px] gap-3">
        <div className="relative">
          <Search size={15} className="absolute left-3 top-3.5 text-faint" />
          <input
            className="field pl-9"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Buscar por ação, responsável ou registro..."
            aria-label="Buscar na auditoria"
          />
        </div>
        <select
          className="field"
          value={entity}
          onChange={(event) => setEntity(event.target.value)}
          aria-label="Filtrar por entidade"
        >
          <option value="all">Todas as entidades</option>
          {Object.entries(ENTITY_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>

      <div className="panel overflow-hidden">
        <div className="p-4 flex flex-wrap justify-between gap-2 border-b border-line">
          <span className="text-xs text-muted">{logs.length} registro(s) exibidos</span>
          <span className="text-[10px] text-faint flex items-center gap-1">
            <ShieldCheck size={12} /> Últimos 200 eventos
          </span>
        </div>

        {logs.length === 0 ? (
          <EmptyState
            icon={History}
            title="Nenhum evento encontrado"
            description="As próximas alterações de reservas, pagamentos e informações aparecerão aqui."
          />
        ) : (
          <div className="divide-y divide-line">
            {logs.map((log) => (
              <details key={log.id} className="group">
                <summary className="cursor-pointer list-none p-4 hover:bg-surface-raised flex flex-wrap items-start gap-3">
                  <span className="h-8 w-8 rounded-lg bg-surface-soft text-gold flex items-center justify-center shrink-0">
                    <History size={14} />
                  </span>
                  <div className="flex-1 min-w-[200px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">
                        {ACTION_LABELS[log.action] ?? log.action}
                      </span>
                      <span className="pill bg-surface-soft text-gold">
                        {ENTITY_LABELS[log.entityType] ?? log.entityType}
                      </span>
                    </div>
                    <div className="text-[11px] text-muted mt-1">
                      {summarize(log)} · por {log.actorLabel}
                    </div>
                  </div>
                  <div className="text-[10px] text-faint whitespace-nowrap">
                    {new Date(log.createdAt).toLocaleString('pt-BR')}
                  </div>
                </summary>
                <div className="px-4 pb-4 pl-[60px]">
                  <div className="text-[10px] text-faint mb-1">Identificador: {log.entityId}</div>
                  <pre className="text-[10px] leading-relaxed bg-surface-soft border border-line rounded-lg p-3 overflow-auto max-h-72 text-ink-soft">
                    {JSON.stringify(
                      {
                        antes: log.beforeState,
                        depois: log.afterState,
                        metadata: log.metadata,
                      },
                      null,
                      2,
                    )}
                  </pre>
                </div>
              </details>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
