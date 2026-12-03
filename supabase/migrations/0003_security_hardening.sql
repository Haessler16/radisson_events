-- ============================================================================
-- Radisson Eventos — 0003 Security Hardening
--
-- Aplicar DEPOIS de 0001 e 0002, em staging primeiro.
-- Esta migration:
--   1. Cria um sistema mínimo de papéis (admin/operator) para separar permissões.
--   2. Substitui as políticas RLS globais (`using (true)`) por uma matriz por
--      tabela e por operação (SELECT/INSERT/UPDATE/DELETE).
--   3. Torna audit_logs append-only (sem UPDATE/DELETE/TRUNCATE).
--   4. Impede alteração de campos financeiros/de origem em UPDATE de reservas
--      por usuários não administradores.
--   5. Torna pagamentos imutáveis (apenas INSERT/DELETE, nunca UPDATE).
--   6. Substitui import_reservations_batch por uma versão SECURITY DEFINER com
--      search_path fixo, validação de parâmetros, ator derivado de auth.uid() e
--      idempotência (idempotency_key).
--   7. Adiciona contador de rate limit distribuído (função atômica).
--
-- Rollback: ver SECURITY_DEPLOYMENT_GUIDE.md (não apagar dados).
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Papéis
-- ---------------------------------------------------------------------------
create table if not exists public.user_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'operator')),
  created_at timestamptz not null default now()
);

alter table public.user_roles enable row level security;

drop policy if exists user_roles_select_own on public.user_roles;
create policy user_roles_select_own
  on public.user_roles for select to authenticated
  using (user_id = auth.uid());

revoke all on public.user_roles from anon;
grant select on public.user_roles to authenticated;
-- Papéis só são atribuídos por SQL/painel do Supabase (nenhuma rota de app escreve aqui).
revoke insert, update, delete on public.user_roles from authenticated;

-- Bootstrap: contas que já existiam mantêm o acesso atual (admin).
-- Novas contas começam como 'operator' (sem registro = operator).
insert into public.user_roles (user_id, role)
select id, 'admin' from auth.users
on conflict (user_id) do nothing;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.user_roles
    where user_id = auth.uid() and role = 'admin'
  );
$$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Colunas de auditoria (usuário autenticado + request id)
-- ---------------------------------------------------------------------------
alter table public.audit_logs add column if not exists actor_user_id text;
alter table public.audit_logs add column if not exists request_id text;
create index if not exists audit_logs_actor_user_idx on public.audit_logs (actor_user_id);
create index if not exists audit_logs_request_idx on public.audit_logs (request_id);

-- ---------------------------------------------------------------------------
-- 3. Auditoria append-only
-- ---------------------------------------------------------------------------
create or replace function public.audit_logs_block_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'audit_logs é somente inserção: alteração/exclusão não permitida.'
    using errcode = '42501';
end;
$$;

drop trigger if exists audit_logs_no_update on public.audit_logs;
create trigger audit_logs_no_update
  before update or delete on public.audit_logs
  for each row execute function public.audit_logs_block_mutation();

create or replace function public.audit_logs_block_truncate()
returns trigger
language plpgsql
as $$
begin
  raise exception 'audit_logs é somente inserção: TRUNCATE não permitido.'
    using errcode = '42501';
end;
$$;

drop trigger if exists audit_logs_no_truncate on public.audit_logs;
create trigger audit_logs_no_truncate
  before truncate on public.audit_logs
  for each statement execute function public.audit_logs_block_truncate();

-- ---------------------------------------------------------------------------
-- 4. Pagamentos imutáveis
-- ---------------------------------------------------------------------------
create or replace function public.payments_block_mutation()
returns trigger
language plpgsql
as $$
begin
  if new.amount_cents is distinct from old.amount_cents
     or new.reservation_id is distinct from old.reservation_id
     or new.method is distinct from old.method
     or new.origin is distinct from old.origin then
    raise exception 'Pagamentos não podem ser editados; registre um novo lançamento.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists payments_no_financial_change on public.payments;
create trigger payments_no_financial_change
  before update on public.payments
  for each row execute function public.payments_block_mutation();

-- ---------------------------------------------------------------------------
-- 5. Reservas: campos de origem/financeiros protegidos em UPDATE
-- ---------------------------------------------------------------------------
create or replace function public.reservations_protect_columns()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if public.is_admin() then
    return new;
  end if;

  if new.created_by_employee_id is distinct from old.created_by_employee_id
     or new.created_at is distinct from old.created_at
     or new.source is distinct from old.source
     or new.source_file is distinct from old.source_file
     or new.source_sheet is distinct from old.source_sheet
     or new.source_row is distinct from old.source_row
     or new.is_historical is distinct from old.is_historical then
    raise exception 'Campos de origem/atribuição só podem ser alterados por administradores.'
      using errcode = '42501';
  end if;

  if new.total_cents is distinct from old.total_cents then
    if old.is_historical then
      raise exception 'Valor histórico só pode ser alterado por administradores.'
        using errcode = '42501';
    end if;
    -- O total precisa corresponder à tabela de preços vigente do evento.
    if new.total_cents <> coalesce(
      (
        select e.adult_price_cents * new.adults_count + e.child_price_cents * new.children_count
        from public.events e
        where e.id = new.event_id
      ),
      -1
    ) then
      raise exception 'Valor total incompatível com os preços do evento.'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists reservations_protect_columns on public.reservations;
create trigger reservations_protect_columns
  before update on public.reservations
  for each row execute function public.reservations_protect_columns();

-- ---------------------------------------------------------------------------
-- 6. Remover políticas globais de 0001
-- ---------------------------------------------------------------------------
drop policy if exists authenticated_access_events on public.events;
drop policy if exists authenticated_access_employees on public.employees;
drop policy if exists authenticated_access_reservations on public.reservations;
drop policy if exists authenticated_access_reservation_guests on public.reservation_guests;
drop policy if exists authenticated_access_payments on public.payments;
drop policy if exists authenticated_access_info_blocks on public.info_blocks;
drop policy if exists authenticated_access_import_batches on public.import_batches;
drop policy if exists authenticated_access_app_settings on public.app_settings;
drop policy if exists authenticated_read_audit_logs on public.audit_logs;
drop policy if exists authenticated_insert_audit_logs on public.audit_logs;

-- ---------------------------------------------------------------------------
-- 7. Matriz de permissões
--    operator: operação diária (reservas, pagamentos, leitura)
--    admin:    cadastros, informações, configurações e valores históricos
-- ---------------------------------------------------------------------------

-- events: leitura para operação; escrita somente admin
drop policy if exists events_select_authenticated on public.events;
create policy events_select_authenticated
  on public.events for select to authenticated using (true);
drop policy if exists events_insert_admin on public.events;
create policy events_insert_admin
  on public.events for insert to authenticated with check (public.is_admin());
drop policy if exists events_update_admin on public.events;
create policy events_update_admin
  on public.events for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists events_delete_admin on public.events;
create policy events_delete_admin
  on public.events for delete to authenticated using (public.is_admin());

-- employees: leitura para operação; cadastro somente admin
drop policy if exists employees_select_authenticated on public.employees;
create policy employees_select_authenticated
  on public.employees for select to authenticated using (true);
drop policy if exists employees_insert_admin on public.employees;
create policy employees_insert_admin
  on public.employees for insert to authenticated with check (public.is_admin());
drop policy if exists employees_update_admin on public.employees;
create policy employees_update_admin
  on public.employees for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists employees_delete_admin on public.employees;
create policy employees_delete_admin
  on public.employees for delete to authenticated using (public.is_admin());

-- reservations: CRUD operacional, sem DELETE (cancelamento é lógico)
drop policy if exists reservations_select_authenticated on public.reservations;
create policy reservations_select_authenticated
  on public.reservations for select to authenticated using (true);

drop policy if exists reservations_insert_authenticated on public.reservations;
create policy reservations_insert_authenticated
  on public.reservations for insert to authenticated
  with check (
    public.is_admin()
    or (
      canceled_at is null
      and (
        created_by_employee_id is null
        or exists (
          select 1 from public.employees e
          where e.id = created_by_employee_id and e.active
        )
      )
    )
  );

drop policy if exists reservations_update_authenticated on public.reservations;
create policy reservations_update_authenticated
  on public.reservations for update to authenticated
  using (true) with check (true);

-- Nenhuma política de DELETE: reservas nunca são apagadas pelo cliente.

-- reservation_guests: vinculados a uma reserva existente
drop policy if exists reservation_guests_select_authenticated on public.reservation_guests;
create policy reservation_guests_select_authenticated
  on public.reservation_guests for select to authenticated
  using (exists (select 1 from public.reservations r where r.id = reservation_id));

drop policy if exists reservation_guests_insert_authenticated on public.reservation_guests;
create policy reservation_guests_insert_authenticated
  on public.reservation_guests for insert to authenticated
  with check (exists (select 1 from public.reservations r where r.id = reservation_id));

drop policy if exists reservation_guests_update_authenticated on public.reservation_guests;
create policy reservation_guests_update_authenticated
  on public.reservation_guests for update to authenticated
  using (exists (select 1 from public.reservations r where r.id = reservation_id))
  with check (exists (select 1 from public.reservations r where r.id = reservation_id));

drop policy if exists reservation_guests_delete_authenticated on public.reservation_guests;
create policy reservation_guests_delete_authenticated
  on public.reservation_guests for delete to authenticated
  using (exists (select 1 from public.reservations r where r.id = reservation_id));

-- payments: INSERT em reserva não cancelada, SELECT e DELETE operacionais.
-- UPDATE é bloqueado por trigger (lançamento é imutável).
drop policy if exists payments_select_authenticated on public.payments;
create policy payments_select_authenticated
  on public.payments for select to authenticated using (true);

drop policy if exists payments_insert_authenticated on public.payments;
create policy payments_insert_authenticated
  on public.payments for insert to authenticated
  with check (
    exists (
      select 1 from public.reservations r
      where r.id = reservation_id and r.canceled_at is null
    )
    and (
      created_by_employee_id is null
      or exists (select 1 from public.employees e where e.id = created_by_employee_id)
    )
  );

drop policy if exists payments_delete_authenticated on public.payments;
create policy payments_delete_authenticated
  on public.payments for delete to authenticated
  using (exists (select 1 from public.reservations r where r.id = reservation_id));

-- info_blocks: leitura operacional; edição somente admin
drop policy if exists info_blocks_select_authenticated on public.info_blocks;
create policy info_blocks_select_authenticated
  on public.info_blocks for select to authenticated using (true);
drop policy if exists info_blocks_insert_admin on public.info_blocks;
create policy info_blocks_insert_admin
  on public.info_blocks for insert to authenticated with check (public.is_admin());
drop policy if exists info_blocks_update_admin on public.info_blocks;
create policy info_blocks_update_admin
  on public.info_blocks for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists info_blocks_delete_admin on public.info_blocks;
create policy info_blocks_delete_admin
  on public.info_blocks for delete to authenticated using (public.is_admin());

-- audit_logs: leitura autenticada; INSERT só com o próprio auth.uid(); sem escrita.
drop policy if exists audit_logs_select_authenticated on public.audit_logs;
create policy audit_logs_select_authenticated
  on public.audit_logs for select to authenticated using (true);

drop policy if exists audit_logs_insert_authenticated on public.audit_logs;
create policy audit_logs_insert_authenticated
  on public.audit_logs for insert to authenticated
  with check (actor_user_id is null or actor_user_id = auth.uid()::text);

revoke update, delete on public.audit_logs from authenticated;
grant select, insert on public.audit_logs to authenticated;

-- import_batches: leitura; escrita exclusivamente pela função definer abaixo.
drop policy if exists import_batches_select_authenticated on public.import_batches;
create policy import_batches_select_authenticated
  on public.import_batches for select to authenticated using (true);
revoke insert, update, delete on public.import_batches from authenticated;

-- app_settings: somente admin
drop policy if exists app_settings_select_admin on public.app_settings;
create policy app_settings_select_admin
  on public.app_settings for select to authenticated using (public.is_admin());
drop policy if exists app_settings_insert_admin on public.app_settings;
create policy app_settings_insert_admin
  on public.app_settings for insert to authenticated with check (public.is_admin());
drop policy if exists app_settings_update_admin on public.app_settings;
create policy app_settings_update_admin
  on public.app_settings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists app_settings_delete_admin on public.app_settings;
create policy app_settings_delete_admin
  on public.app_settings for delete to authenticated using (public.is_admin());

-- anon nunca acessa dados privados
revoke all on public.events, public.employees, public.reservations,
  public.reservation_guests, public.payments, public.info_blocks,
  public.audit_logs, public.import_batches, public.app_settings
  from anon;

-- ---------------------------------------------------------------------------
-- 8. Rate limit distribuído (Postgres atômico)
-- ---------------------------------------------------------------------------
create table if not exists public.rate_limit_counters (
  bucket text not null,
  key_hash text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket, key_hash, window_start)
);

alter table public.rate_limit_counters enable row level security;
revoke all on public.rate_limit_counters from anon, authenticated;

create or replace function public.consume_rate_limit(
  p_bucket text,
  p_key_hash text,
  p_limit integer,
  p_window_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_window_start timestamptz;
  v_hits integer;
  v_reset timestamptz;
begin
  if p_bucket is null or length(p_bucket) = 0 or length(p_bucket) > 80 then
    raise exception 'Parâmetros de limite inválidos.' using errcode = '22023';
  end if;
  if p_key_hash is null or length(p_key_hash) < 16 or length(p_key_hash) > 256 then
    raise exception 'Parâmetros de limite inválidos.' using errcode = '22023';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 100000
     or p_window_seconds is null or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'Parâmetros de limite inválidos.' using errcode = '22023';
  end if;

  v_window_start := to_timestamp(
    floor(extract(epoch from clock_timestamp()) / p_window_seconds) * p_window_seconds
  );

  insert into public.rate_limit_counters (bucket, key_hash, window_start, hits)
  values (p_bucket, p_key_hash, v_window_start, 1)
  on conflict (bucket, key_hash, window_start)
    do update set hits = public.rate_limit_counters.hits + 1
  returning hits into v_hits;

  v_reset := v_window_start + make_interval(secs => p_window_seconds);

  -- Limpeza oportunista (1% das chamadas) para não crescer indefinidamente.
  if random() < 0.01 then
    delete from public.rate_limit_counters where window_start < now() - interval '1 day';
  end if;

  return jsonb_build_object(
    'allowed', v_hits <= p_limit,
    'hits', v_hits,
    'limit', p_limit,
    'remaining', greatest(p_limit - v_hits, 0),
    'reset_at', v_reset
  );
end;
$$;

revoke all on function public.consume_rate_limit(text, text, integer, integer) from public;
grant execute on function public.consume_rate_limit(text, text, integer, integer)
  to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. Importação atômica e idempotente
-- ---------------------------------------------------------------------------
alter table public.import_batches add column if not exists idempotency_key uuid;
create unique index if not exists import_batches_idempotency_key_unique
  on public.import_batches (idempotency_key)
  where idempotency_key is not null;

drop function if exists public.import_reservations_batch(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text
);

create or replace function public.import_reservations_batch(
  p_event_id uuid,
  p_file_name text,
  p_rows jsonb,
  p_skipped_rows integer,
  p_review_rows integer,
  p_errors jsonb,
  p_actor_employee_id uuid,
  p_actor_user_id text,
  p_idempotency_key uuid,
  p_request_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row jsonb;
  v_batch_id uuid := gen_random_uuid();
  v_existing_batch record;
  v_reservation_id uuid;
  v_employee_id uuid;
  v_employee_raw text;
  v_actor_id uuid := p_actor_employee_id;
  v_actor_user_id text := auth.uid()::text;
  v_flags jsonb;
  v_inserted boolean;
  v_imported integer := 0;
  v_paid integer;
  v_duplicates jsonb := '[]'::jsonb;
  v_batch_errors jsonb := coalesce(p_errors, '[]'::jsonb);
begin
  -- SECURITY DEFINER: só usuários autenticados. A identidade vem do JWT, nunca
  -- de parâmetro enviado pelo cliente.
  if v_actor_user_id is null then
    raise exception 'Sessão necessária.' using errcode = '42501';
  end if;

  if p_event_id is null or not exists (select 1 from public.events where id = p_event_id) then
    raise exception 'Evento não encontrado.' using errcode = 'P0002';
  end if;

  if p_file_name is null or length(btrim(p_file_name)) = 0 or length(p_file_name) > 240 then
    raise exception 'Nome de arquivo inválido.' using errcode = '22023';
  end if;

  if jsonb_typeof(coalesce(p_rows, '[]'::jsonb)) <> 'array' then
    raise exception 'Linhas de importação inválidas.' using errcode = '22023';
  end if;

  if jsonb_array_length(coalesce(p_rows, '[]'::jsonb)) > 2000 then
    raise exception 'Limite de linhas por importação excedido.' using errcode = '22023';
  end if;

  if coalesce(p_skipped_rows, 0) < 0 or coalesce(p_review_rows, 0) < 0 then
    raise exception 'Contadores inválidos.' using errcode = '22023';
  end if;

  -- Idempotência: a mesma chave nunca importa o mesmo lote duas vezes.
  if p_idempotency_key is not null then
    select id, imported_rows, skipped_rows
      into v_existing_batch
    from public.import_batches
    where idempotency_key = p_idempotency_key
    limit 1;

    if found then
      return jsonb_build_object(
        'batch_id', v_existing_batch.id,
        'imported', v_existing_batch.imported_rows,
        'duplicates', '[]'::jsonb,
        'replayed', true
      );
    end if;
  end if;

  -- Serializa importações do mesmo evento/arquivo.
  perform pg_advisory_xact_lock(
    hashtext(
      'import_reservations_batch|' || p_event_id::text || '|' || coalesce(p_file_name, '')
    )
  );

  -- Ator operacional precisa existir e estar ativo (referências históricas a
  -- funcionários inativos continuam preservadas na coluna employee_id).
  if v_actor_id is not null and not exists (
    select 1 from public.employees where id = v_actor_id and active
  ) then
    v_actor_id := null;
  end if;

  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb))
  loop
    v_flags := coalesce(v_row->'flags', '[]'::jsonb);
    v_inserted := false;

    -- Idempotência por origem (arquivo + aba + linha).
    select r.id into v_reservation_id
    from public.reservations r
    where r.event_id = p_event_id
      and r.source = 'import'
      and r.source_file = p_file_name
      and r.source_sheet = v_row->>'source_sheet'
      and r.source_row = (v_row->>'source_row')::integer
    limit 1;

    if v_reservation_id is not null then
      v_duplicates := v_duplicates || jsonb_build_array(
        jsonb_build_object(
          'rowNumber', (v_row->>'source_row')::integer,
          'guestName', v_row->>'guest_name',
          'reason', 'Linha já importada deste arquivo/aba.'
        )
      );
      continue;
    end if;

    -- Duplicidade por código de reserva dentro do evento.
    if coalesce(v_row->>'booking_code', '') <> '' and exists (
      select 1 from public.reservations r
      where r.event_id = p_event_id
        and r.booking_code = v_row->>'booking_code'
    ) then
      v_duplicates := v_duplicates || jsonb_build_array(
        jsonb_build_object(
          'rowNumber', (v_row->>'source_row')::integer,
          'guestName', v_row->>'guest_name',
          'reason', 'Código de reserva já cadastrado neste evento.'
        )
      );
      continue;
    end if;

    -- Duplicidade por nome + evento + total.
    if exists (
      select 1 from public.reservations r
      where r.event_id = p_event_id
        and lower(btrim(r.guest_name)) = lower(btrim(coalesce(v_row->>'guest_name', '')))
        and r.total_cents = (v_row->>'total_cents')::integer
    ) then
      v_duplicates := v_duplicates || jsonb_build_array(
        jsonb_build_object(
          'rowNumber', (v_row->>'source_row')::integer,
          'guestName', v_row->>'guest_name',
          'reason', 'Nome, evento e valor já cadastrados.'
        )
      );
      continue;
    end if;

    -- Cast seguro de employee_id; referências históricas inativas são mantidas.
    v_employee_raw := nullif(btrim(coalesce(v_row->>'employee_id', '')), '');
    v_employee_id := null;
    if v_employee_raw is not null then
      if v_employee_raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        v_employee_id := v_employee_raw::uuid;
        if not exists (select 1 from public.employees where id = v_employee_id) then
          v_employee_id := null;
        end if;
      else
        v_flags := v_flags || '["funcionario_invalido"]'::jsonb;
      end if;
    end if;

    begin
      insert into public.reservations (
        event_id, employee_id, guest_name, phone, booking_code, stay,
        adults_count, children_count, courtesy_count, notes, total_cents,
        legacy_due_cents, is_historical, source, source_file, source_sheet,
        source_row, waitlist, data_quality_flags, created_by_employee_id
      ) values (
        p_event_id, v_employee_id, v_row->>'guest_name', coalesce(v_row->>'phone', ''),
        coalesce(v_row->>'booking_code', ''), coalesce((v_row->>'stay')::boolean, false),
        (v_row->>'adults')::integer, (v_row->>'children')::integer,
        (v_row->>'courtesy')::integer, coalesce(v_row->>'notes', ''),
        (v_row->>'total_cents')::integer, (v_row->>'legacy_due_cents')::integer,
        true, 'import', p_file_name, v_row->>'source_sheet',
        (v_row->>'source_row')::integer, coalesce((v_row->>'waitlist')::boolean, false),
        v_flags, v_actor_id
      )
      returning id into v_reservation_id;
      v_inserted := true;
    exception when unique_violation then
      v_inserted := false;
    end;

    if not v_inserted then
      v_duplicates := v_duplicates || jsonb_build_array(
        jsonb_build_object(
          'rowNumber', (v_row->>'source_row')::integer,
          'guestName', v_row->>'guest_name',
          'reason', 'Duplicidade de origem ou código de reserva detectada na gravação.'
        )
      );
      continue;
    end if;

    v_paid := nullif(v_row->>'paid_cents', '')::integer;
    if v_paid is not null and v_paid > 0 then
      insert into public.payments (
        reservation_id, amount_cents, method, paid_at, note, origin,
        created_by_employee_id
      ) values (
        v_reservation_id, v_paid, 'outro', current_date,
        'Pagamento histórico importado da planilha.', 'imported',
        v_actor_id
      );
    end if;

    v_imported := v_imported + 1;
  end loop;

  insert into public.import_batches (
    id, file_name, event_id, total_rows, imported_rows, skipped_rows,
    review_rows, errors, created_by_employee_id, idempotency_key
  ) values (
    v_batch_id, p_file_name, p_event_id,
    jsonb_array_length(coalesce(p_rows, '[]'::jsonb)) + coalesce(p_skipped_rows, 0),
    v_imported,
    coalesce(p_skipped_rows, 0)
      + (jsonb_array_length(coalesce(p_rows, '[]'::jsonb)) - v_imported),
    coalesce(p_review_rows, 0), v_batch_errors, v_actor_id, p_idempotency_key
  );

  insert into public.audit_logs (
    entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
    request_id, before_state, after_state, metadata
  ) values (
    'import_batch', v_batch_id::text, 'importacao_confirmada',
    v_actor_id, v_actor_user_id,
    coalesce(
      (select e.name from public.employees e where e.id = v_actor_id),
      'Operação compartilhada'
    ),
    p_request_id,
    null,
    jsonb_build_object(
      'fileName', p_file_name,
      'imported', v_imported,
      'skipped', jsonb_array_length(coalesce(p_rows, '[]'::jsonb)) - v_imported,
      'reviewRows', coalesce(p_review_rows, 0)
    ),
    jsonb_build_object('duplicados', jsonb_array_length(v_duplicates))
  );

  return jsonb_build_object(
    'batch_id', v_batch_id,
    'imported', v_imported,
    'duplicates', v_duplicates,
    'replayed', false
  );
end;
$$;

revoke all on function public.import_reservations_batch(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text, uuid, text
) from public;
grant execute on function public.import_reservations_batch(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text, uuid, text
) to authenticated;
grant execute on function public.import_reservations_batch(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text, uuid, text
) to service_role;

commit;
