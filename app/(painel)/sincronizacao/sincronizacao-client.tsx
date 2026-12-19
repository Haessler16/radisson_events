'use client';

import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  FolderOpen,
  FolderSync,
  Loader2,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
import { LoadingState } from '@/components/ui/feedback';
import { useSync } from '@/components/sync/sync-provider';
import { SYNC_TARGETS } from '@/lib/import/sync';
import type { FileSyncStatus, StoredFile } from '@/lib/sync/db';

const FILE_STATUS: Record<FileSyncStatus, { label: string; tone: string }> = {
  unknown: { label: 'Ainda não verificado', tone: 'bg-surface-soft text-ink-soft' },
  syncing: { label: 'Verificando', tone: 'bg-sky-50 text-sky-800' },
  synced: { label: 'Sincronizada', tone: 'bg-emerald-50 text-emerald-700' },
  unchanged: { label: 'Sem alterações', tone: 'bg-emerald-50 text-emerald-700' },
  review: { label: 'Revisão necessária', tone: 'bg-amber-50 text-amber-800' },
  error: { label: 'Erro', tone: 'bg-rose-50 text-rose-700' },
  missing: { label: 'Arquivo indisponível', tone: 'bg-rose-50 text-rose-700' },
  'needs-permission': { label: 'Aguardando autorização', tone: 'bg-amber-50 text-amber-800' },
};

function formatDateTime(value: number | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('pt-BR');
}

function formatDate(value: number | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('pt-BR');
}

function formatSize(bytes: number | null | undefined): string {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function fileFor(files: StoredFile[], key: string): StoredFile | undefined {
  return files.find((file) => file.key === key);
}

type OverallStatus = { label: string; tone: string; detail: string };

function overallStatus(input: {
  supported: boolean;
  hasFolder: boolean;
  needsPermission: boolean;
  running: boolean;
  enabled: boolean;
  hasErrors: boolean;
  hasReview: boolean;
}): OverallStatus {
  if (!input.supported) {
    return {
      label: 'Navegador não compatível',
      tone: 'bg-rose-50 text-rose-700',
      detail: 'Use Chrome ou Edge atualizado na recepção.',
    };
  }
  if (!input.hasFolder) {
    return {
      label: 'Não configurada',
      tone: 'bg-surface-soft text-ink-soft',
      detail: 'Selecione a pasta 00 - CEIAS_2026.',
    };
  }
  if (input.needsPermission) {
    return {
      label: 'Aguardando autorização',
      tone: 'bg-amber-50 text-amber-800',
      detail: 'O navegador precisa liberar a leitura da pasta.',
    };
  }
  if (input.running) {
    return {
      label: 'Verificando planilhas',
      tone: 'bg-sky-50 text-sky-800',
      detail: 'Leitura em andamento.',
    };
  }
  if (input.hasErrors) {
    return {
      label: 'Atenção necessária',
      tone: 'bg-rose-50 text-rose-700',
      detail: 'Uma ou mais planilhas não puderam ser processadas.',
    };
  }
  if (input.hasReview) {
    return {
      label: 'Revisão necessária',
      tone: 'bg-amber-50 text-amber-800',
      detail: 'A planilha tem linhas que exigem correção manual.',
    };
  }
  if (input.enabled) {
    return {
      label: 'Ativa',
      tone: 'bg-emerald-50 text-emerald-700',
      detail:
        'Verificada ao abrir o painel, ao voltar para esta aba e pelo botão "Sincronizar agora".',
    };
  }
  return {
    label: 'Desativada',
    tone: 'bg-surface-soft text-ink-soft',
    detail: 'Nenhuma verificação automática será executada.',
  };
}

export default function SyncPage() {
  const {
    ready,
    supported,
    folder,
    files,
    general,
    actionError,
    configureFolder,
    authorize,
    syncNow,
    retry,
    setEnabled,
  } = useSync();

  if (!ready) return <LoadingState label="Carregando sincronização..." />;

  const needsPermission =
    !supported ||
    folder?.permission === 'prompt' ||
    folder?.permission === 'denied' ||
    files.some((file) => file.status === 'needs-permission');

  const hasErrors = general.errors.length > 0 || files.some((file) => file.status === 'error');
  const hasReview = files.some((file) => file.status === 'review');

  const overall = overallStatus({
    supported,
    hasFolder: Boolean(folder),
    needsPermission,
    running: general.running,
    enabled: general.enabled,
    hasErrors,
    hasReview,
  });

  return (
    <>
      <PageHeader
        eyebrow="ATUALIZAÇÃO AUTOMÁTICA DE PLANILHAS"
        title="Sincronização de planilhas"
        subtitle="As planilhas de Natal e Réveillon são lidas direto da biblioteca local do OneDrive, com hash SHA-256 para detectar alterações reais. A importação usa o mesmo parser e o mesmo lote atômico da importação manual."
      />

      {!supported && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 flex gap-2">
          <AlertTriangle size={15} className="shrink-0 mt-0.5" />
          <span>
            Este navegador não oferece a File System Access API. Use Chrome ou Edge atualizado, com a
            aplicação aberta em HTTPS ou localhost. A importação manual continua funcionando normalmente.
          </span>
        </div>
      )}

      {actionError && (
        <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 flex gap-2">
          <XCircle size={15} className="shrink-0 mt-0.5" />
          {actionError}
        </div>
      )}

      <div className="panel p-5 mb-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="eyebrow">ESTADO GERAL</div>
            <div className="flex flex-wrap items-center gap-2 mt-2">
              <span className={`pill ${overall.tone}`}>{overall.label}</span>
              {general.running && <Loader2 size={14} className="animate-spin text-faint" />}
              {folder && (
                <span className="text-[11px] text-muted">
                  Pasta autorizada: <b>{folder.rootName}</b> · desde {formatDate(folder.configuredAt)}
                </span>
              )}
            </div>
            <p className="text-xs text-muted mt-2 max-w-2xl leading-relaxed">{overall.detail}</p>
          </div>
          <button
            className="btn-quiet flex items-center gap-2"
            onClick={() => void setEnabled(!general.enabled)}
            disabled={!folder || !supported}
          >
            <ShieldCheck size={14} />
            {general.enabled ? 'Desativar sincronização' : 'Ativar sincronização'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-4">
          <div className="rounded-lg border border-line px-3 py-2.5">
            <div className="text-[10px] text-muted flex items-center gap-1">
              <RefreshCw size={11} /> Última verificação
            </div>
            <div className="text-xs font-semibold mt-1">{formatDateTime(general.lastCheckAt)}</div>
          </div>
          <div className="rounded-lg border border-line px-3 py-2.5">
            <div className="text-[10px] text-muted flex items-center gap-1">
              <CheckCircle2 size={11} /> Última sincronização exitosa
            </div>
            <div className="text-xs font-semibold mt-1">{formatDateTime(general.lastSuccessAt)}</div>
          </div>
          <div className="rounded-lg border border-line px-3 py-2.5">
            <div className="text-[10px] text-muted flex items-center gap-1">
              <Clock size={11} /> Quando verifica
            </div>
            <div className="text-xs font-semibold mt-1">
              {general.enabled ? 'Ao abrir o painel e ao voltar à aba' : 'Desativada'}
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4">
        {SYNC_TARGETS.map((target) => {
          const file = fileFor(files, target.key);
          const status = FILE_STATUS[file?.status ?? 'unknown'];
          return (
            <div className="panel p-5" key={target.key}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2">
                  <span className="h-9 w-9 rounded-xl bg-surface-soft text-gold inline-flex items-center justify-center shrink-0">
                    <FileSpreadsheet size={16} />
                  </span>
                  <div>
                    <div className="text-sm font-semibold">{target.label}</div>
                    <div className="text-[10px] text-faint mt-0.5 break-all">{target.relativePath}</div>
                  </div>
                </div>
                <span className={`pill ${status.tone}`}>{status.label}</span>
              </div>

              <p className="text-[11px] text-muted mt-3 leading-relaxed min-h-[34px]">
                {file?.message || 'Ainda não verificado.'}
              </p>

              <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-[10px] mt-2">
                <div>
                  <dt className="text-faint">Tamanho</dt>
                  <dd className="font-semibold text-xs">{formatSize(file?.sizeBytes)}</dd>
                </div>
                <div>
                  <dt className="text-faint">Modificado no arquivo</dt>
                  <dd className="font-semibold text-xs">{formatDateTime(file?.lastModified)}</dd>
                </div>
                <div>
                  <dt className="text-faint">Última verificação</dt>
                  <dd className="font-semibold text-xs">{formatDateTime(file?.lastCheckedAt)}</dd>
                </div>
                <div>
                  <dt className="text-faint">Última sincronização</dt>
                  <dd className="font-semibold text-xs">{formatDateTime(file?.lastSyncedAt)}</dd>
                </div>
                <div>
                  <dt className="text-faint">Importadas na última execução</dt>
                  <dd className="font-semibold text-xs">{file?.imported ?? '—'}</dd>
                </div>
                <div>
                  <dt className="text-faint">Preservadas (já existentes)</dt>
                  <dd className="font-semibold text-xs">{file?.preserved ?? '—'}</dd>
                </div>
              </dl>

              <div className="text-[10px] text-faint mt-3 break-all">
                SHA-256: {file?.sha256 ? `${file.sha256.slice(0, 16)}…` : '—'}
              </div>
            </div>
          );
        })}
      </div>

      <div className="panel p-4 mb-4 flex flex-wrap items-center gap-2">
        <button
          className="btn-primary flex items-center gap-2"
          onClick={() => void configureFolder()}
          disabled={!supported || general.running}
        >
          <FolderOpen size={14} /> Configurar pasta
        </button>
        <button
          className="btn-quiet flex items-center gap-2"
          onClick={() => void authorize()}
          disabled={!supported || !folder || !needsPermission}
        >
          <ShieldCheck size={14} /> Autorizar acesso
        </button>
        <button
          className="btn-quiet flex items-center gap-2"
          onClick={() => void syncNow()}
          disabled={!supported || !folder || general.running || !general.enabled}
        >
          {general.running ? <Loader2 size={14} className="animate-spin" /> : <FolderSync size={14} />}
          Sincronizar agora
        </button>
        <button
          className="btn-quiet flex items-center gap-2"
          onClick={() => void retry()}
          disabled={!supported || !folder || general.running || !general.enabled}
        >
          <RefreshCw size={14} /> Reintentar
        </button>
        <span className="text-[10px] text-faint ml-auto max-w-sm leading-relaxed">
          {general.enabled
            ? 'A sincronização só roda com o Radisson Events aberto neste navegador. Fechar a aba interrompe as verificações até a próxima abertura.'
            : 'Sincronização desativada: nenhuma verificação é executada. Ative-a para liberar as ações.'}
        </span>
      </div>

      {(general.errors.length > 0 || general.warnings.length > 0) && (
        <div className="mb-4 space-y-2">
          {general.errors.length > 0 && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 space-y-1">
              <div className="font-semibold flex items-center gap-2">
                <XCircle size={14} /> Erros
              </div>
              {general.errors.map((message) => (
                <div key={message}>{message}</div>
              ))}
            </div>
          )}
          {general.warnings.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 space-y-1">
              <div className="font-semibold flex items-center gap-2">
                <AlertTriangle size={14} /> Avisos
              </div>
              {general.warnings.map((message) => (
                <div key={message}>{message}</div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="panel p-5 mt-4">
        <div className="eyebrow">COMO FUNCIONA</div>
        <ul className="text-[11px] text-ink-soft mt-2 space-y-1.5 leading-relaxed">
          <li>
            A pasta é escolhida uma única vez pelo botão <b>Configurar pasta</b> e a referência fica salva
            no navegador (IndexedDB). O Windows/OneDrive mantém os arquivos atualizados.
          </li>
          <li>
            A verificação acontece ao abrir o painel, ao voltar para a aba (ou ao retomar a
            conexão) e pelo botão <b>Sincronizar agora</b>. Não há agendador: com a aba parada,
            nada é lido até você voltar.
          </li>
          <li>
            Cada verificação lê tamanho, data e SHA-256. Se o hash for o mesmo da última versão
            processada, <b>nada é enviado</b>.
          </li>
          <li>
            Reservas já cadastradas são <b>preservadas</b> pelo <b>número de reserva</b>; pagamentos, preços
            históricos e valores não são recalculados nem sobrescritos, e nenhuma reserva é excluída por sair da
            planilha.
          </li>
          <li>
            Um mesmo nome com valor diferente não é importado nem descartado: a linha fica em <b>revisão</b> para
            conferência. Informe o número de reserva na planilha para resolver a dúvida.
          </li>
          <li>
            Se a planilha tiver linhas inválidas, o arquivo vai para revisão e <b>nada</b> é importado
            (sem importação parcial).
          </li>
        </ul>
      </div>
    </>
  );
}
