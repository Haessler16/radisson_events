-- ============================================================================
-- Radisson Eventos — 0005 Event types, editions and analytics
--
-- Aplicar DEPOIS de 0001–0004, primeiro em staging.
--
-- Adiciona:
--   * event_types (Natal, Réveillon) e vínculo em events;
--   * metadados de edição em events (edition_year explícito, status, descrição);
--   * duas edições históricas (Natal 2025 / Réveillon 2025), sem data inventada;
--   * reservation_legacy_financials (valores da planilha, separados de payments);
--   * event_metric_snapshots (upsert por evento + dia);
--   * índices, constraints, RLS e grants no mesmo modelo das migrations anteriores.
--
-- Não remove tabelas/colunas e não altera valores de edições existentes.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- Tipos de evento
-- ---------------------------------------------------------------------------
create table if not exists public.event_types (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  description text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- `do nothing` mantém nomes/descrições já ajustados pela gestão em execuções
-- repetidas. A migration nunca sobrescreve dados de tipo existentes.
insert into public.event_types (id, slug, name, description)
values
  (
    '55555555-5555-4555-8555-000000000001',
    'natal',
    'Natal',
    'Ceia de Natal do Radisson Hotel Curitiba.'
  ),
  (
    '55555555-5555-4555-8555-000000000002',
    'reveillon',
    'Réveillon',
    'Ceia de Réveillon do Radisson Hotel Curitiba.'
  )
on conflict (slug) do nothing;

-- ---------------------------------------------------------------------------
-- Extensão de events (a tabela continua sendo a edição concreta)
-- ---------------------------------------------------------------------------
alter table public.events
  add column if not exists event_type_id uuid references public.event_types(id) on delete restrict,
  add column if not exists edition_year integer,
  add column if not exists status text not null default 'open',
  add column if not exists description text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'events_status_check'
       and conrelid = 'public.events'::regclass
  ) then
    alter table public.events
      add constraint events_status_check
      check (status in ('planning', 'open', 'closed', 'archived'));
  end if;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'events_edition_year_check'
       and conrelid = 'public.events'::regclass
  ) then
    alter table public.events
      add constraint events_edition_year_check
      check (edition_year is null or (edition_year between 1900 and 2200));
  end if;
end;
$$;

-- Uma edição histórica pode não ter data confirmada pela gestão. Não inventar.
alter table public.events alter column event_date drop not null;

create index if not exists events_event_type_idx on public.events (event_type_id);
create index if not exists events_edition_idx on public.events (event_type_id, edition_year);

-- ---------------------------------------------------------------------------
-- Backfill das edições existentes (por nome/slug reais, sem alterar ids)
-- ---------------------------------------------------------------------------
update public.events e
set event_type_id = t.id
from public.event_types t
where e.event_type_id is null
  and t.slug = 'reveillon'
  and (e.name ilike '%reveillon%' or e.slug ilike '%reveillon%');

update public.events e
set event_type_id = t.id
from public.event_types t
where e.event_type_id is null
  and t.slug = 'natal'
  and (e.name ilike '%natal%' or e.slug ilike '%natal%');

update public.events
set edition_year = coalesce(
  substring(slug from '((19|20)[0-9]{2})')::integer,
  extract(year from event_date)::integer
)
where edition_year is null
  and (slug ~ '(19|20)[0-9]{2}' or event_date is not null);

-- Edições históricas importadas das planilhas entregues. A designação de ano
-- preserva a fonte ("Natal 2025", "Réveillon 2025"). A data fica pendente até
-- confirmação operacional da convenção comercial de ano/virada.
insert into public.events (
  id, slug, name, event_date, adult_price_cents, child_price_cents, courtesy_free,
  event_type_id, edition_year, status, description
)
values
  (
    '66666666-6666-4666-8666-000000000001',
    'natal-2025',
    'Natal',
    null,
    89650,
    44825,
    true,
    '55555555-5555-4555-8555-000000000001',
    2025,
    'archived',
    'Edição histórica importada de RESERVAS NATAL 2025-RHC-RECEPCAO10.xlsx. Data a confirmar pela gestão.'
  ),
  (
    '66666666-6666-4666-8666-000000000002',
    'reveillon-2025',
    'Réveillon',
    null,
    108900,
    54450,
    true,
    '55555555-5555-4555-8555-000000000002',
    2025,
    'archived',
    'Edição histórica importada de RESERVAS REVEILLON 2025.xlsx. Data a confirmar pela gestão.'
  )
on conflict (slug) do nothing;

-- ---------------------------------------------------------------------------
-- Valores financeiros legados da planilha (1:1 com a reserva)
--
-- Não são pagamentos transacionais. `payments` continua sendo a fonte de
-- recebimento operacional; estes campos guardam o agregado informado pela
-- planilha, com proveniência e qualidade, sem duplicar a soma na análise.
-- ---------------------------------------------------------------------------
create table if not exists public.reservation_legacy_financials (
  reservation_id uuid primary key
    references public.reservations(id) on delete cascade,
  total_cents integer check (total_cents is null or total_cents >= 0),
  paid_cents integer check (paid_cents is null or paid_cents >= 0),
  due_cents integer check (due_cents is null or due_cents >= 0),
  financial_status text not null default 'unknown'
    check (financial_status in ('complete', 'partial', 'unknown', 'review')),
  source_file text,
  source_sheet text,
  source_row integer,
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists reservation_legacy_financials_set_updated_at
  on public.reservation_legacy_financials;
create trigger reservation_legacy_financials_set_updated_at
  before update on public.reservation_legacy_financials
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Snapshots diários de métricas
-- ---------------------------------------------------------------------------
create table if not exists public.event_metric_snapshots (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  snapshot_date date not null,
  reservations_count integer not null default 0 check (reservations_count >= 0),
  adults_count integer not null default 0 check (adults_count >= 0),
  children_count integer not null default 0 check (children_count >= 0),
  courtesy_count integer not null default 0 check (courtesy_count >= 0),
  guests_count integer not null default 0 check (guests_count >= 0),
  sold_cents bigint not null default 0 check (sold_cents >= 0),
  received_cents bigint check (received_cents is null or received_cents >= 0),
  pending_cents bigint check (pending_cents is null or pending_cents >= 0),
  financial_quality text not null default 'unknown'
    check (financial_quality in ('complete', 'partial', 'unknown', 'review')),
  created_at timestamptz not null default now(),
  constraint event_metric_snapshots_event_day_unique unique (event_id, snapshot_date)
);

create index if not exists event_metric_snapshots_event_day_idx
  on public.event_metric_snapshots (event_id, snapshot_date desc);

-- ---------------------------------------------------------------------------
-- RLS e grants (mesmo modelo das migrations anteriores)
-- ---------------------------------------------------------------------------
alter table public.event_types enable row level security;
alter table public.reservation_legacy_financials enable row level security;
alter table public.event_metric_snapshots enable row level security;

revoke all on public.event_types from anon;
revoke all on public.reservation_legacy_financials from anon;
revoke all on public.event_metric_snapshots from anon;

drop policy if exists authenticated_access_event_types on public.event_types;
create policy authenticated_access_event_types
  on public.event_types for all to authenticated using (true) with check (true);

drop policy if exists authenticated_access_reservation_legacy_financials
  on public.reservation_legacy_financials;
create policy authenticated_access_reservation_legacy_financials
  on public.reservation_legacy_financials for all to authenticated using (true) with check (true);

-- Leitura para o painel. Escrita somente pelo servidor Next.js, que valida a
-- sessão e calcula os indicadores; o navegador nunca escreve direto na tabela.
drop policy if exists authenticated_read_event_metric_snapshots
  on public.event_metric_snapshots;
create policy authenticated_read_event_metric_snapshots
  on public.event_metric_snapshots for select to authenticated using (true);

drop policy if exists authenticated_write_event_metric_snapshots
  on public.event_metric_snapshots;
create policy authenticated_write_event_metric_snapshots
  on public.event_metric_snapshots for insert to authenticated with check (true);

drop policy if exists authenticated_update_event_metric_snapshots
  on public.event_metric_snapshots;
create policy authenticated_update_event_metric_snapshots
  on public.event_metric_snapshots for update to authenticated using (true) with check (true);

grant select, insert, update, delete on public.event_types to authenticated;
grant select, insert, update, delete on public.reservation_legacy_financials to authenticated;
grant select, insert, update on public.event_metric_snapshots to authenticated;

commit;
