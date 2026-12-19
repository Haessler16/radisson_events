'use client';

import { useEffect, useMemo, useState } from 'react';
import { Copy, Loader2, Plus, Save, Trash2 } from 'lucide-react';
import { useApp } from '@/components/app-provider';
import { PageHeader } from '@/components/ui/page-header';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { LoadingState } from '@/components/ui/feedback';
import { sessionHasPermission } from '@/lib/security/session-permissions';
import { formatMoney } from '@/lib/domain/pricing';
import { currentPeriodEvents } from '@/lib/domain/event-period';

type EditableBlock = {
  id?: string;
  title: string;
  subtitle: string;
  content: string;
  position: number;
};

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
}

export default function InfoPage() {
  const { data, mutate, notify, session } = useApp();
  const canManage = sessionHasPermission(session, 'information.manage');
  const [blocks, setBlocks] = useState<EditableBlock[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [removeIndex, setRemoveIndex] = useState<number | null>(null);

  useEffect(() => {
    if (!data || dirty) return;
    setBlocks(
      data.infoBlocks.map((block) => ({
        id: block.id,
        title: block.title,
        subtitle: block.subtitle,
        content: block.content,
        position: block.position,
      })),
    );
  }, [data, dirty]);

  const currentEvents = useMemo(
    () => currentPeriodEvents(data?.events ?? []),
    [data?.events],
  );

  const priceLines = useMemo(
    () =>
      currentEvents.map(
        (event) =>
          `${event.name}: adulto ${formatMoney(event.adultPriceCents)} · criança 7–12 ${formatMoney(
            event.childPriceCents,
          )} · 0–6 cortesia`,
      ),
    [currentEvents],
  );

  function updateBlock(index: number, patch: Partial<EditableBlock>) {
    setBlocks((current) =>
      current.map((block, blockIndex) =>
        blockIndex === index ? { ...block, ...patch } : block,
      ),
    );
    setDirty(true);
  }

  function addBlock() {
    setBlocks((current) => [
      ...current,
      {
        title: 'Novo bloco',
        subtitle: 'Resposta rápida',
        content: '',
        position: current.length + 1,
      },
    ]);
    setDirty(true);
  }

  function removeBlock() {
    if (removeIndex === null) return;
    setBlocks((current) => current.filter((_, index) => index !== removeIndex));
    setRemoveIndex(null);
    setDirty(true);
  }

  async function save() {
    if (blocks.some((block) => !block.title.trim() || !block.content.trim())) {
      notify('Preencha título e conteúdo de todos os blocos antes de salvar.', 'error');
      return;
    }
    setBusy(true);
    try {
      await mutate('/api/info', 'PUT', {
        blocks: blocks.map((block, index) => ({
          ...block,
          position: index + 1,
        })),
      });
      setDirty(false);
      notify('Central de informações salva.');
    } catch (requestError) {
      notify(
        requestError instanceof Error ? requestError.message : 'Falha ao salvar as informações.',
        'error',
      );
    } finally {
      setBusy(false);
    }
  }

  async function copyBlock(index: number) {
    const block = blocks[index];
    try {
      await copyText(`${block.title}\n${block.subtitle}\n\n${block.content}`);
      notify('Bloco copiado.');
    } catch {
      notify('Não foi possível copiar. Verifique a permissão de área de transferência.', 'error');
    }
  }

  async function copyAll() {
    const body = [
      'RADISSON HOTEL CURITIBA — INFORMAÇÕES NATAL E RÉVEILLON',
      '',
      ...blocks.flatMap((block) => [
        `${block.title.toUpperCase()}${block.subtitle ? ` — ${block.subtitle}` : ''}`,
        block.content,
        '',
      ]),
      'VALORES PARA NOVAS RESERVAS',
      ...priceLines,
      '',
      'Desconto de 15% somente sobre a diária do pacote com hospedagem; não se aplica à ceia.',
    ].join('\n');
    try {
      await copyText(body);
      notify('Todas as informações copiadas.');
    } catch {
      notify('Não foi possível copiar. Verifique a permissão de área de transferência.', 'error');
    }
  }

  if (!data) {
    return <LoadingState label="Carregando informações..." />;
  }

  return (
    <>
      <PageHeader
        eyebrow="CENTRAL DE INFORMAÇÕES"
        title="Informações e atendimento"
        subtitle="Conteúdo de apoio para consultas rápidas durante o atendimento. As edições são salvas no banco e compartilhadas com a equipe."
        actions={
          <>
            <button className="btn-quiet flex items-center gap-2" onClick={() => void copyAll()}>
              <Copy size={14} /> Copiar tudo
            </button>
            {canManage && (
              <button
                className="btn-primary flex items-center gap-2"
                onClick={() => void save()}
                disabled={busy || !dirty}
              >
                {busy ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                Salvar alterações
              </button>
            )}
          </>
        }
      />

      <div className="panel p-5 mb-4">
        <div className="flex flex-wrap justify-between gap-2 items-start">
          <div>
            <div className="eyebrow">TABELA DE VALORES</div>
            <h2 className="font-semibold mt-1">Investimento por pessoa — novas reservas</h2>
          </div>
          <span className="text-[10px] text-faint">1º lote / PDF</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-4">
          {currentEvents.map((event) => (
            <div key={event.id} className="rounded-xl bg-surface-raised p-4">
              <div className="flex justify-between items-center">
                <div className="font-semibold text-sm">{event.name}</div>
                <div className="text-[10px] text-faint">{event.eventDate}</div>
              </div>
              <div className="flex justify-between text-xs py-2 border-b border-line">
                <span className="text-muted">Adultos</span>
                <b>{formatMoney(event.adultPriceCents)}</b>
              </div>
              <div className="flex justify-between text-xs py-2 border-b border-line">
                <span className="text-muted">Crianças de 7 a 12 anos</span>
                <b>{formatMoney(event.childPriceCents)}</b>
              </div>
              <div className="flex justify-between text-xs py-2">
                <span className="text-muted">Crianças de 0 a 6 anos</span>
                <b className="text-emerald-700">Cortesia</b>
              </div>
            </div>
          ))}
        </div>
        <p className="text-[10px] text-faint mt-3 leading-relaxed">
          Taxas adicionais não foram incluídas no cálculo porque não há regra inequívoca para
          incorporá-las aos preços por pessoa nos materiais fornecidos. Valores históricos de
          planilhas importadas são preservados.
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {blocks.map((block, index) => (
          <div className="panel p-5" key={block.id ?? `novo-${index}`}>
            <div className="flex justify-between items-start gap-2 mb-3">
              <div className="flex-1">
                <label className="eyebrow block mb-1" htmlFor={`subtitle-${index}`}>
                  Bloco {index + 1}
                </label>
                <input
                  id={`title-${index}`}
                  className="field font-semibold"
                  value={block.title}
                  maxLength={120}
                  disabled={!canManage}
                  onChange={(event) => updateBlock(index, { title: event.target.value })}
                  aria-label={`Título do bloco ${index + 1}`}
                />
                <input
                  id={`subtitle-${index}`}
                  className="field mt-2 text-xs"
                  value={block.subtitle}
                  maxLength={160}
                  disabled={!canManage}
                  onChange={(event) => updateBlock(index, { subtitle: event.target.value })}
                  aria-label={`Subtítulo do bloco ${index + 1}`}
                  placeholder="Subtítulo"
                />
              </div>
              <div className="flex gap-1.5">
                <button
                  className="btn-quiet !p-2"
                  onClick={() => void copyBlock(index)}
                  title="Copiar bloco"
                  aria-label={`Copiar bloco ${block.title}`}
                >
                  <Copy size={14} />
                </button>
                {canManage && (
                  <button
                    className="btn-quiet !p-2 text-rose-700"
                    onClick={() => setRemoveIndex(index)}
                    title="Excluir bloco"
                    aria-label={`Excluir bloco ${block.title}`}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            </div>
            <textarea
              className="field min-h-[190px] text-xs leading-6"
              value={block.content}
              disabled={!canManage}
              onChange={(event) => updateBlock(index, { content: event.target.value })}
              aria-label={`Conteúdo do bloco ${block.title}`}
              placeholder="Texto que será copiado no atendimento..."
            />
            <div className="flex justify-between items-center mt-3">
              <span className="text-[10px] text-faint">
                {block.content.length} caracteres · edição compartilhada
              </span>
              <button
                className="btn-quiet flex items-center gap-1.5"
                onClick={() => void copyBlock(index)}
              >
                <Copy size={12} /> Copiar
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2 justify-between items-center mt-4">
        {canManage ? (
          <button className="btn-quiet flex items-center gap-2" onClick={addBlock}>
            <Plus size={14} /> Adicionar bloco
          </button>
        ) : (
          <span className="text-[11px] text-muted">
            Visualização somente leitura. Seu perfil não pode editar as informações.
          </span>
        )}
        {canManage && dirty && (
          <span className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-full px-3 py-1">
            Alterações não salvas
          </span>
        )}
      </div>

      <ConfirmDialog
        open={removeIndex !== null}
        title="Excluir bloco de informações"
        message="O bloco será removido para toda a equipe após salvar. Esta ação fica registrada na auditoria."
        confirmLabel="Excluir bloco"
        onConfirm={async () => removeBlock()}
        onClose={() => setRemoveIndex(null)}
      />
    </>
  );
}
