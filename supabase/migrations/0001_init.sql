-- Radisson Eventos — schema inicial
-- Execute no SQL Editor do Supabase ou via `supabase db push`.
-- Valores monetários são SEMPRE inteiros em centavos.
-- RLS habilitado em todas as tabelas. O aplicativo acessa o banco pelo servidor
-- Next.js com a sessão do usuário (role `authenticated`, RLS aplicado). A service
-- role fica apenas como fallback de sistema e nunca é exposta ao navegador.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Tabelas de referência
-- ---------------------------------------------------------------------------
create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  event_date date not null,
  adult_price_cents integer not null check (adult_price_cents >= 0),
  child_price_cents integer not null check (child_price_cents >= 0),
  courtesy_free boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.employees (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists employees_name_unique
  on public.employees (lower(btrim(name)));

create table if not exists public.reservations (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete restrict,
  employee_id uuid not null references public.employees(id) on delete restrict,
  guest_name text not null,
  phone text not null default '',
  booking_code text not null default '',
  stay boolean not null default false,
  adults_count integer not null default 0 check (adults_count >= 0),
  children_count integer not null default 0 check (children_count >= 0),
  courtesy_count integer not null default 0 check (courtesy_count >= 0),
  notes text not null default '',
  total_cents integer not null default 0 check (total_cents >= 0),
  legacy_due_cents integer check (legacy_due_cents is null or legacy_due_cents >= 0),
  is_historical boolean not null default false,
  source text not null default 'manual' check (source in ('manual', 'import')),
  source_file text,
  source_sheet text,
  source_row integer,
  status_override text check (
    status_override is null
    or status_override in ('Aguardando pagamento', 'Pagamento parcial', 'Pago')
  ),
  status_override_reason text,
  waitlist boolean not null default false,
  canceled_at timestamptz,
  canceled_reason text,
  data_quality_flags jsonb not null default '[]'::jsonb,
  created_by_employee_id uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint reservations_guests_check
    check (adults_count + children_count + courtesy_count >= 1),
  constraint reservations_override_reason_check
    check (status_override is null or length(btrim(coalesce(status_override_reason, ''))) >= 5)
);

create unique index if not exists reservations_booking_code_unique
  on public.reservations (event_id, booking_code)
  where booking_code <> '';

create index if not exists reservations_event_idx on public.reservations (event_id);
create index if not exists reservations_employee_idx on public.reservations (employee_id);
create index if not exists reservations_created_idx on public.reservations (created_at desc);
create index if not exists reservations_status_idx on public.reservations (waitlist, canceled_at);

create table if not exists public.reservation_guests (
  id uuid primary key default gen_random_uuid(),
  reservation_id uuid not null references public.reservations(id) on delete cascade,
  name text not null default '',
  age integer check (age is null or (age >= 0 and age <= 130)),
  category text not null check (category in ('adult', 'child', 'courtesy')),
  notes text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists reservation_guests_reservation_idx
  on public.reservation_guests (reservation_id);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  reservation_id uuid not null references public.reservations(id) on delete cascade,
  amount_cents integer not null check (amount_cents > 0),
  method text not null default 'outro'
    check (method in ('pix', 'cartao', 'dinheiro', 'transferencia', 'outro')),
  paid_at date not null default current_date,
  note text not null default '',
  origin text not null default 'manual' check (origin in ('manual', 'imported')),
  created_by_employee_id uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists payments_reservation_idx on public.payments (reservation_id);
create index if not exists payments_paid_at_idx on public.payments (paid_at);

create table if not exists public.info_blocks (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  subtitle text not null default '',
  content text not null,
  position integer not null default 1,
  updated_at timestamptz not null default now()
);
create index if not exists info_blocks_position_idx on public.info_blocks (position);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  entity_type text not null,
  entity_id text not null,
  action text not null,
  actor_employee_id uuid references public.employees(id) on delete set null,
  actor_label text not null default 'Operação compartilhada',
  before_state jsonb,
  after_state jsonb,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_created_idx on public.audit_logs (created_at desc);
create index if not exists audit_logs_entity_idx on public.audit_logs (entity_type, entity_id);

create table if not exists public.import_batches (
  id uuid primary key default gen_random_uuid(),
  file_name text not null,
  event_id uuid not null references public.events(id) on delete restrict,
  total_rows integer not null default 0,
  imported_rows integer not null default 0,
  skipped_rows integer not null default 0,
  review_rows integer not null default 0,
  errors jsonb not null default '[]'::jsonb,
  created_by_employee_id uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists import_batches_created_idx on public.import_batches (created_at desc);

create table if not exists public.app_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- updated_at
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists reservations_set_updated_at on public.reservations;
create trigger reservations_set_updated_at
  before update on public.reservations
  for each row execute function public.set_updated_at();

drop trigger if exists info_blocks_set_updated_at on public.info_blocks;
create trigger info_blocks_set_updated_at
  before update on public.info_blocks
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.events enable row level security;
alter table public.employees enable row level security;
alter table public.reservations enable row level security;
alter table public.reservation_guests enable row level security;
alter table public.payments enable row level security;
alter table public.info_blocks enable row level security;
alter table public.audit_logs enable row level security;
alter table public.import_batches enable row level security;
alter table public.app_settings enable row level security;

-- Não há políticas para o papel `anon`: qualquer acesso direto com a chave anônima
-- é negado. O servidor usa a sessão do usuário (`authenticated`) e aplica RLS.
revoke all on all tables in schema public from anon;

-- Políticas para um futuro login operacional compartilhado via Supabase Auth.
-- Enquanto o app usa apenas o servidor, estas políticas não são utilizadas.
do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'events', 'employees', 'reservations', 'reservation_guests',
    'payments', 'info_blocks', 'import_batches', 'app_settings'
  ]
  loop
    execute format(
      'drop policy if exists %I on public.%I;',
      'authenticated_access_' || table_name,
      table_name
    );
    execute format(
      'create policy %I on public.%I for all to authenticated using (true) with check (true);',
      'authenticated_access_' || table_name,
      table_name
    );
  end loop;
end;
$$;

-- Auditoria: leitura e inserção; nunca alteração/exclusão pelo cliente.
drop policy if exists authenticated_read_audit_logs on public.audit_logs;
create policy authenticated_read_audit_logs
  on public.audit_logs for select to authenticated using (true);
drop policy if exists authenticated_insert_audit_logs on public.audit_logs;
create policy authenticated_insert_audit_logs
  on public.audit_logs for insert to authenticated with check (true);
revoke update, delete on public.audit_logs from authenticated;

grant usage on schema public to authenticated;
grant select, insert, update, delete on
  public.events, public.employees, public.reservations, public.reservation_guests,
  public.payments, public.info_blocks, public.import_batches, public.app_settings
  to authenticated;
grant select, insert on public.audit_logs to authenticated;

-- ---------------------------------------------------------------------------
-- Dados iniciais (eventos, equipe e central de informações)
-- ---------------------------------------------------------------------------
insert into public.events
  (id, slug, name, event_date, adult_price_cents, child_price_cents, courtesy_free)
values
  ('11111111-1111-4111-8111-111111111111', 'natal-2026', 'Natal', '2026-12-24', 89650, 44825, true),
  ('22222222-2222-4222-8222-222222222222', 'reveillon-2027', 'Réveillon', '2026-12-31', 108900, 54450, true)
on conflict (id) do update set
  slug = excluded.slug,
  name = excluded.name,
  event_date = excluded.event_date,
  adult_price_cents = excluded.adult_price_cents,
  child_price_cents = excluded.child_price_cents,
  courtesy_free = excluded.courtesy_free;

insert into public.employees (id, name, active) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-000000000001', 'Amanda', true),
  ('aaaaaaaa-aaaa-4aaa-8aaa-000000000002', 'Bruna', true),
  ('aaaaaaaa-aaaa-4aaa-8aaa-000000000003', 'Caio', true),
  ('aaaaaaaa-aaaa-4aaa-8aaa-000000000004', 'Gabriel', true),
  ('aaaaaaaa-aaaa-4aaa-8aaa-000000000005', 'Guilherme', true),
  ('aaaaaaaa-aaaa-4aaa-8aaa-000000000006', 'Leandro', true),
  ('aaaaaaaa-aaaa-4aaa-8aaa-000000000007', 'José Maria', true)
on conflict (id) do update set name = excluded.name;

insert into public.info_blocks (id, title, subtitle, content, position) values
  ('33333333-3333-4333-8333-000000000001', 'Natal 2026', 'Restaurante Catanzaro',
   E'Natal no Restaurante Catanzaro.\nRéveillon na Ametista I e II.\n\nNatal: os hóspedes poderão escolher mesas.\nRéveillon: mesas compartilhadas — o mapa de mesa para escolha será compartilhado.', 1),
  ('33333333-3333-4333-8333-000000000002', 'Bebidas e rolha', 'O que está incluso',
   E'Bebidas inclusas: soft drinks — suco, água e refrigerante. 1 taça de espumante para a entrada.\nTaxa de rolha: R$ 88,00 (10% incluso).\nOs hóspedes podem escolher qualquer vinho da carta.', 2),
  ('33333333-3333-4333-8333-000000000003', 'Crianças e cortesias', 'Faixas de idade',
   E'Crianças de 0 a 6 anos: cortesia.\nCrianças de 7 a 12 anos: meia entrada (50% do valor adulto).\n13 anos ou mais: entrada inteira, cadastrar como adulto.\n\nRecreação infantil com monitor: sim.', 3),
  ('33333333-3333-4333-8333-000000000004', 'Hospedagem', 'Desconto de 15%',
   E'O desconto de 15% é aplicado somente sobre a diária do pacote com hospedagem. Não se aplica ao valor da ceia.\n\nEstacionamento: incluso, mediante carimbo do restaurante.', 4),
  ('33333333-3333-4333-8333-000000000005', 'Presentes e Papai Noel', 'Entrega de presentes',
   E'Presentes do Papai Noel: deixar na recepção, identificados com nome e sobrenome da criança.\nO Papai Noel estará no hotel entre 20h e 21h.', 5),
  ('33333333-3333-4333-8333-000000000006', 'Pontos a confirmar com a gestão', 'Não informar ao cliente sem validação',
   E'• Os preços informados incluem taxas ou há taxa adicional por pessoa?\n• O valor de criança de 7 a 12 anos é sempre exatamente 50% do adulto?\n• Como classificar linhas incompletas da planilha e textos livres de pagamento?\n• Existe alguma taxa de serviço não descrita nos materiais?\n\nEnquanto não houver confirmação, não inventar valores nem prometer condições.', 6)
on conflict (id) do update set
  title = excluded.title,
  subtitle = excluded.subtitle,
  content = excluded.content,
  position = excluded.position;
