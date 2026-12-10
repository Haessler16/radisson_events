-- ============================================================================
-- Radisson Eventos — 0008 Período operacional atual
--
-- Aplicar DEPOIS de 0001–0007, primeiro em staging.
--
-- O ano da edição NÃO define se ela é atual: uma temporada comercial pode ter
-- Natal 2026 e Réveillon 2027 ativos ao mesmo tempo. A relação explícita fica
-- em `events.is_current_period`.
--
-- Regras:
--   * várias edições podem estar no período atual;
--   * edição arquivada nunca é atual (constraint);
--   * edição futura em `planning` não entra automaticamente (backfill só
--     promove `open`, que é o estado operacional de venda);
--   * o backfill não altera id, nome, data nem valores de nenhuma edição.
-- ============================================================================

begin;

alter table public.events
  add column if not exists is_current_period boolean not null default false;

comment on column public.events.is_current_period is
  'Indica que a edição faz parte do período operacional atual. Não é derivado do ano da edição.';

-- Backfill conservador: somente edições abertas viram período atual. Edições
-- encerradas, arquivadas ou em planejamento permanecem históricas/futuras.
update public.events
set is_current_period = true
where status = 'open'
  and is_current_period = false;

update public.events
set is_current_period = false
where status in ('closed', 'archived', 'planning')
  and is_current_period = true;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'events_current_period_not_archived'
       and conrelid = 'public.events'::regclass
  ) then
    alter table public.events
      add constraint events_current_period_not_archived
      check (not (is_current_period and status = 'archived'));
  end if;
end;
$$;

-- Índice parcial: as consultas do painel filtram apenas o período atual.
create index if not exists events_current_period_idx
  on public.events (event_type_id, edition_year)
  where is_current_period;

commit;
