-- ============================================================================
-- Radisson Eventos — 0014 Mesas do evento e atribuições de reservas
--
-- Aplicar DEPOIS de 0001–0013, primeiro em staging. NÃO aplicar remotamente
-- sem revisão e aprovação.
--
-- Modelo:
--   * `event_tables`: mesas de uma edição concreta (`events.id`).
--     Capacidade 2/4/6/8 coerente com o tipo (two/four/large).
--   * `table_assignments`: atribuição atual de uma reserva a uma mesa.
--     Uma reserva só pode ter uma atribuição ativa; mesa e reserva pertencem
--     ao mesmo evento via foreign keys compostas.
--
-- Regras:
--   * ocupação = adults_count + children_count + courtesy_count;
--   * canceladas e lista de espera não ocupam;
--   * pagamentos pendentes NÃO liberam lugares;
--   * desasignar = DELETE físico + auditoria (sem histórico paralelo);
--   * estados available/partial/full são derivados da ocupação, nunca gravados.
--
-- Segurança:
--   * RLS em ambas as tabelas; owner/admin/eventos via can_manage_tables().
--   * `table_assignments` não aceita DML direto: somente SELECT + RPCs
--     SECURITY DEFINER. Isso impede saltar a validação de capacidade.
--   * Operações transacionais usam advisory lock por `event_id`.
--   * Nenhuma operação normal usa service_role.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Tabelas
-- ---------------------------------------------------------------------------
create table if not exists public.event_tables (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete restrict,
  table_number integer not null check (table_number between 1 and 9999),
  table_type text not null check (table_type in ('two', 'four', 'large')),
  capacity integer not null check (capacity in (2, 4, 6, 8)),
  position_x numeric not null default 0.5 check (position_x >= 0 and position_x <= 1),
  position_y numeric not null default 0.5 check (position_y >= 0 and position_y <= 1),
  rotation integer not null default 0 check (rotation >= 0 and rotation < 360),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint event_tables_type_capacity_check check (
    (table_type = 'two' and capacity = 2)
    or (table_type = 'four' and capacity = 4)
    or (table_type = 'large' and capacity in (6, 8))
  ),
  constraint event_tables_event_number_unique
    unique (event_id, table_number) deferrable initially immediate,
  constraint event_tables_id_event_unique unique (id, event_id)
);

create index if not exists event_tables_event_idx on public.event_tables (event_id);
create index if not exists event_tables_event_active_idx
  on public.event_tables (event_id, active);

drop trigger if exists event_tables_set_updated_at on public.event_tables;
create trigger event_tables_set_updated_at
  before update on public.event_tables
  for each row execute function public.set_updated_at();

-- Necessário para a FK composta (reservation_id, event_id).
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'reservations_id_event_unique'
       and conrelid = 'public.reservations'::regclass
  ) then
    alter table public.reservations
      add constraint reservations_id_event_unique unique (id, event_id);
  end if;
end;
$$;

create table if not exists public.table_assignments (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete restrict,
  event_table_id uuid not null,
  reservation_id uuid not null,
  assigned_at timestamptz not null default now(),
  assigned_by_employee_id uuid references public.employees(id) on delete set null,
  assigned_by_user_id text,
  checked_in_at timestamptz,
  checked_in_by_employee_id uuid references public.employees(id) on delete set null,
  checked_in_by_user_id text,
  constraint table_assignments_reservation_unique unique (reservation_id),
  constraint table_assignments_table_event_fk
    foreign key (event_table_id, event_id)
    references public.event_tables(id, event_id) on delete restrict,
  constraint table_assignments_reservation_event_fk
    foreign key (reservation_id, event_id)
    references public.reservations(id, event_id) on delete restrict
);

create index if not exists table_assignments_event_idx
  on public.table_assignments (event_id);
create index if not exists table_assignments_table_idx
  on public.table_assignments (event_table_id);
create index if not exists table_assignments_event_table_idx
  on public.table_assignments (event_id, event_table_id);

-- ---------------------------------------------------------------------------
-- 2. Ocupação derivada (fonte única no banco)
-- ---------------------------------------------------------------------------
create or replace function public.table_assigned_people(
  p_event_table_id uuid,
  p_exclude_reservation_id uuid default null
)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    sum(r.adults_count + r.children_count + r.courtesy_count),
    0
  )::integer
  from public.table_assignments a
  join public.reservations r on r.id = a.reservation_id
  where a.event_table_id = p_event_table_id
    and (p_exclude_reservation_id is null or a.reservation_id <> p_exclude_reservation_id)
    and r.canceled_at is null
    and r.waitlist = false;
$$;

revoke all on function public.table_assigned_people(uuid, uuid) from public;
revoke all on function public.table_assigned_people(uuid, uuid) from anon;
revoke all on function public.table_assigned_people(uuid, uuid) from authenticated;

-- ---------------------------------------------------------------------------
-- 3. Guardas de integridade no banco (inclusive contra DML direto)
-- ---------------------------------------------------------------------------
create or replace function public.event_tables_guard_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_occupancy integer;
begin
  if new.event_id <> old.event_id then
    raise exception 'EVENT_MISMATCH' using errcode = '22023';
  end if;

  if new.capacity is distinct from old.capacity then
    v_occupancy := public.table_assigned_people(old.id, null);
    if new.capacity < v_occupancy then
      raise exception 'TABLE_CAPACITY_BELOW_OCCUPANCY' using errcode = '23514';
    end if;
  end if;

  if old.active and not new.active then
    if exists (
      select 1 from public.table_assignments a where a.event_table_id = old.id
    ) then
      raise exception 'TABLE_HAS_ASSIGNMENTS' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.event_tables_guard_update() from public;
revoke all on function public.event_tables_guard_update() from anon;
revoke all on function public.event_tables_guard_update() from authenticated;

drop trigger if exists event_tables_guard_update on public.event_tables;
create trigger event_tables_guard_update
  before update on public.event_tables
  for each row execute function public.event_tables_guard_update();

create or replace function public.event_tables_guard_delete()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (
    select 1 from public.table_assignments a where a.event_table_id = old.id
  ) then
    raise exception 'TABLE_HAS_ASSIGNMENTS' using errcode = '23514';
  end if;
  return old;
end;
$$;

revoke all on function public.event_tables_guard_delete() from public;
revoke all on function public.event_tables_guard_delete() from anon;
revoke all on function public.event_tables_guard_delete() from authenticated;

drop trigger if exists event_tables_guard_delete on public.event_tables;
create trigger event_tables_guard_delete
  before delete on public.event_tables
  for each row execute function public.event_tables_guard_delete();

create or replace function public.table_assignments_guard_active_table()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_active boolean;
begin
  select t.active
    into v_active
  from public.event_tables t
  where t.id = new.event_table_id
    and t.event_id = new.event_id;

  if not found then
    raise exception 'TABLE_NOT_FOUND' using errcode = '23503';
  end if;
  if not v_active then
    raise exception 'TABLE_INACTIVE' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.table_assignments_guard_active_table() from public;
revoke all on function public.table_assignments_guard_active_table() from anon;
revoke all on function public.table_assignments_guard_active_table() from authenticated;

drop trigger if exists table_assignments_guard_active_table on public.table_assignments;
create trigger table_assignments_guard_active_table
  before insert or update on public.table_assignments
  for each row execute function public.table_assignments_guard_active_table();

-- ---------------------------------------------------------------------------
-- 3b. Guarda de capacidade ao alterar uma reserva já atribuída
-- ---------------------------------------------------------------------------
create or replace function public.reservations_guard_update_table_assignment()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_assignment public.table_assignments%rowtype;
  v_table public.event_tables%rowtype;
  v_guests integer;
  v_occupancy integer;
  v_was_active boolean;
  v_is_active boolean;
begin
  -- Sem atribuição ativa: a reserva segue o fluxo normal.
  select * into v_assignment
  from public.table_assignments
  where reservation_id = old.id;

  if not found then
    return new;
  end if;

  -- Uma reserva atribuída não pode mudar de edição.
  if new.event_id is distinct from old.event_id then
    raise exception 'TABLE_ASSIGNMENT_EVENT_MISMATCH' using errcode = '23514';
  end if;

  -- Serialização compartilhada com as RPCs de mesas.
  perform pg_advisory_xact_lock(hashtext('event_tables|' || old.event_id::text));

  -- Releitura sob lock: a atribuição pode ter mudado concorrentemente.
  select * into v_assignment
  from public.table_assignments
  where reservation_id = old.id
  for update;

  if not found then
    return new;
  end if;

  if v_assignment.event_id is distinct from new.event_id then
    raise exception 'TABLE_ASSIGNMENT_EVENT_MISMATCH' using errcode = '23514';
  end if;

  select * into v_table
  from public.event_tables
  where id = v_assignment.event_table_id
  for update;

  if not found then
    raise exception 'TABLE_NOT_FOUND' using errcode = '23503';
  end if;

  if v_table.event_id is distinct from new.event_id then
    raise exception 'EVENT_MISMATCH' using errcode = '23514';
  end if;

  v_guests := new.adults_count + new.children_count + new.courtesy_count;
  v_was_active := old.canceled_at is null and old.waitlist = false;
  v_is_active := new.canceled_at is null and new.waitlist = false;

  -- Apenas reservas ativas ocupam lugares. A reativação revalida a capacidade.
  if v_is_active then
    v_occupancy := public.table_assigned_people(v_table.id, old.id);
    if v_occupancy + v_guests > v_table.capacity then
      raise exception 'TABLE_CAPACITY_EXCEEDED' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.reservations_guard_update_table_assignment() from public;
revoke all on function public.reservations_guard_update_table_assignment() from anon;
revoke all on function public.reservations_guard_update_table_assignment() from authenticated;

drop trigger if exists reservations_guard_update_table_assignment on public.reservations;
create trigger reservations_guard_update_table_assignment
  before update on public.reservations
  for each row execute function public.reservations_guard_update_table_assignment();

-- ---------------------------------------------------------------------------
-- 4. RLS e grants
-- ---------------------------------------------------------------------------
alter table public.event_tables enable row level security;
alter table public.table_assignments enable row level security;

revoke all on public.event_tables from anon;
revoke all on public.table_assignments from anon;
revoke all on public.event_tables from authenticated;
revoke all on public.table_assignments from authenticated;

-- Aplicação usa RPCs para escrita de atribuições; DML direto não é concedido
-- para impedir saltar a validação de capacidade.
grant select, insert, update, delete on public.event_tables to authenticated;
grant select on public.table_assignments to authenticated;

drop policy if exists event_tables_select_tables on public.event_tables;
create policy event_tables_select_tables
  on public.event_tables for select to authenticated
  using (public.can_manage_tables());

drop policy if exists event_tables_insert_tables on public.event_tables;
create policy event_tables_insert_tables
  on public.event_tables for insert to authenticated
  with check (public.can_manage_tables());

drop policy if exists event_tables_update_tables on public.event_tables;
create policy event_tables_update_tables
  on public.event_tables for update to authenticated
  using (public.can_manage_tables())
  with check (public.can_manage_tables());

drop policy if exists event_tables_delete_tables on public.event_tables;
create policy event_tables_delete_tables
  on public.event_tables for delete to authenticated
  using (public.can_manage_tables());

drop policy if exists table_assignments_select_tables on public.table_assignments;
create policy table_assignments_select_tables
  on public.table_assignments for select to authenticated
  using (public.can_manage_tables());

-- ---------------------------------------------------------------------------
-- 5. RPC: atribuir reserva a mesa (transacional + advisory lock por edição)
-- ---------------------------------------------------------------------------
create or replace function public.assign_reservation_to_table(
  p_reservation_id uuid,
  p_event_table_id uuid,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_user_id text := auth.uid()::text;
  v_reservation public.reservations%rowtype;
  v_table public.event_tables%rowtype;
  v_existing public.table_assignments%rowtype;
  v_assignment public.table_assignments%rowtype;
  v_has_existing boolean := false;
  v_previous_table_id uuid;
  v_guests integer;
  v_occupancy integer;
  v_now timestamptz := now();
  v_action text;
begin
  if v_actor_user_id is null or not public.can_manage_tables() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if p_reservation_id is null or p_event_table_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  -- 2-4. Bloqueia a reserva e valida se pode ser atribuída.
  select * into v_reservation
  from public.reservations
  where id = p_reservation_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND');
  end if;

  if v_reservation.canceled_at is not null or v_reservation.waitlist then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_ASSIGNABLE');
  end if;

  v_guests := v_reservation.adults_count + v_reservation.children_count + v_reservation.courtesy_count;
  if v_guests < 1 then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_ASSIGNABLE');
  end if;

  -- 5-6. Mesa existe e pertence à mesma edição.
  select * into v_table
  from public.event_tables
  where id = p_event_table_id;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'TABLE_NOT_FOUND');
  end if;

  if v_table.event_id <> v_reservation.event_id then
    return jsonb_build_object('ok', false, 'code', 'EVENT_MISMATCH');
  end if;

  -- 7. Serializa atribuições concorrentes da mesma edição.
  perform pg_advisory_xact_lock(hashtext('event_tables|' || v_reservation.event_id::text));

  -- Releitura sob lock: mesa pode ter sido desativada/alterada.
  select * into v_table
  from public.event_tables
  where id = p_event_table_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'TABLE_NOT_FOUND');
  end if;
  if not v_table.active then
    return jsonb_build_object('ok', false, 'code', 'TABLE_INACTIVE');
  end if;

  -- 8-9. Ocupação atual excluindo a reserva que está sendo movida.
  v_occupancy := public.table_assigned_people(v_table.id, p_reservation_id);

  -- 10. Capacidade sob lock: impede duas recepções ocuparem a última vaga.
  if v_occupancy + v_guests > v_table.capacity then
    return jsonb_build_object('ok', false, 'code', 'TABLE_CAPACITY_EXCEEDED');
  end if;

  -- 11. Cria ou atualiza a atribuição (uma por reserva). Check-in é preservado.
  select * into v_existing
  from public.table_assignments
  where reservation_id = p_reservation_id
  for update;

  if found then
    v_has_existing := true;
    v_previous_table_id := v_existing.event_table_id;

    update public.table_assignments
    set event_table_id = v_table.id,
        event_id = v_table.event_id,
        assigned_at = v_now,
        assigned_by_employee_id = null,
        assigned_by_user_id = v_actor_user_id
    where id = v_existing.id
    returning * into v_assignment;
  else
    insert into public.table_assignments (
      event_id,
      event_table_id,
      reservation_id,
      assigned_at,
      assigned_by_employee_id,
      assigned_by_user_id
    ) values (
      v_table.event_id,
      v_table.id,
      v_reservation.id,
      v_now,
      null,
      v_actor_user_id
    )
    returning * into v_assignment;
  end if;

  v_action := case
    when v_has_existing and v_previous_table_id <> v_table.id then 'reserva_movida_mesa'
    else 'reserva_assinalada_mesa'
  end;

  -- 12. Auditoria na mesma transação.
  insert into public.audit_logs (
    entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
    request_id, before_state, after_state, metadata
  ) values (
    'table_assignment',
    v_assignment.id::text,
    v_action,
    null,
    v_actor_user_id,
    'Operação autenticada',
    p_request_id,
    case when v_has_existing then to_jsonb(v_existing) else null end,
    to_jsonb(v_assignment),
    jsonb_build_object(
      'eventId', v_table.event_id,
      'eventTableId', v_table.id,
      'reservationId', v_reservation.id,
      'previousTableId', v_previous_table_id,
      'guests', v_guests,
      'capacity', v_table.capacity,
      'occupancyBefore', v_occupancy
    )
  );

  -- 13. Resultado.
  return jsonb_build_object(
    'ok', true,
    'previousTableId', v_previous_table_id,
    'assignment', to_jsonb(v_assignment),
    'reservation', jsonb_build_object(
      'id', v_reservation.id,
      'event_id', v_reservation.event_id,
      'guest_name', v_reservation.guest_name,
      'booking_code', v_reservation.booking_code,
      'adults_count', v_reservation.adults_count,
      'children_count', v_reservation.children_count,
      'courtesy_count', v_reservation.courtesy_count,
      'waitlist', v_reservation.waitlist,
      'canceled_at', v_reservation.canceled_at
    )
  );
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'TABLE_ASSIGNMENT_CONFLICT');
end;
$$;

revoke all on function public.assign_reservation_to_table(uuid, uuid, text) from public;
revoke all on function public.assign_reservation_to_table(uuid, uuid, text) from anon;
grant execute on function public.assign_reservation_to_table(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. RPC: desasignar (DELETE físico + auditoria)
-- ---------------------------------------------------------------------------
create or replace function public.unassign_reservation_from_table(
  p_reservation_id uuid,
  p_event_id uuid,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_user_id text := auth.uid()::text;
  v_assignment public.table_assignments%rowtype;
begin
  if v_actor_user_id is null or not public.can_manage_tables() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if p_reservation_id is null or p_event_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  perform pg_advisory_xact_lock(hashtext('event_tables|' || p_event_id::text));

  select * into v_assignment
  from public.table_assignments
  where reservation_id = p_reservation_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_ASSIGNED');
  end if;

  if v_assignment.event_id <> p_event_id then
    return jsonb_build_object('ok', false, 'code', 'EVENT_MISMATCH');
  end if;

  delete from public.table_assignments
  where id = v_assignment.id;

  insert into public.audit_logs (
    entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
    request_id, before_state, after_state, metadata
  ) values (
    'table_assignment',
    v_assignment.id::text,
    'reserva_desassinalada_mesa',
    null,
    v_actor_user_id,
    'Operação autenticada',
    p_request_id,
    to_jsonb(v_assignment),
    null,
    jsonb_build_object(
      'eventId', v_assignment.event_id,
      'eventTableId', v_assignment.event_table_id,
      'reservationId', v_assignment.reservation_id
    )
  );

  return jsonb_build_object(
    'ok', true,
    'reservationId', p_reservation_id,
    'eventId', p_event_id,
    'previousTableId', v_assignment.event_table_id
  );
end;
$$;

revoke all on function public.unassign_reservation_from_table(uuid, uuid, text) from public;
revoke all on function public.unassign_reservation_from_table(uuid, uuid, text) from anon;
grant execute on function public.unassign_reservation_from_table(uuid, uuid, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 7. RPC: check-in na mesa (não altera ocupação nem cria nova atribuição)
-- ---------------------------------------------------------------------------
create or replace function public.check_in_table_reservation(
  p_reservation_id uuid,
  p_event_id uuid,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_user_id text := auth.uid()::text;
  v_assignment public.table_assignments%rowtype;
  v_before public.table_assignments%rowtype;
  v_reservation public.reservations%rowtype;
  v_now timestamptz := now();
begin
  if v_actor_user_id is null or not public.can_manage_tables() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if p_reservation_id is null or p_event_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  perform pg_advisory_xact_lock(hashtext('event_tables|' || p_event_id::text));

  select * into v_assignment
  from public.table_assignments
  where reservation_id = p_reservation_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_ASSIGNED');
  end if;

  if v_assignment.event_id <> p_event_id then
    return jsonb_build_object('ok', false, 'code', 'EVENT_MISMATCH');
  end if;

  select * into v_reservation
  from public.reservations
  where id = p_reservation_id;

  if v_assignment.checked_in_at is not null then
    return jsonb_build_object(
      'ok', true,
      'alreadyCheckedIn', true,
      'assignment', to_jsonb(v_assignment),
      'reservation', jsonb_build_object(
        'id', v_reservation.id,
        'event_id', v_reservation.event_id,
        'guest_name', v_reservation.guest_name,
        'booking_code', v_reservation.booking_code,
        'adults_count', v_reservation.adults_count,
        'children_count', v_reservation.children_count,
        'courtesy_count', v_reservation.courtesy_count,
        'waitlist', v_reservation.waitlist,
        'canceled_at', v_reservation.canceled_at
      )
    );
  end if;

  v_before := v_assignment;

  update public.table_assignments
  set checked_in_at = v_now,
      checked_in_by_employee_id = null,
      checked_in_by_user_id = v_actor_user_id
  where id = v_assignment.id
  returning * into v_assignment;

  insert into public.audit_logs (
    entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
    request_id, before_state, after_state, metadata
  ) values (
    'table_assignment',
    v_assignment.id::text,
    'checkin_mesa_registrado',
    null,
    v_actor_user_id,
    'Operação autenticada',
    p_request_id,
    to_jsonb(v_before),
    to_jsonb(v_assignment),
    jsonb_build_object(
      'eventId', v_assignment.event_id,
      'eventTableId', v_assignment.event_table_id,
      'reservationId', v_assignment.reservation_id
    )
  );

  return jsonb_build_object(
    'ok', true,
    'alreadyCheckedIn', false,
    'assignment', to_jsonb(v_assignment),
    'reservation', jsonb_build_object(
      'id', v_reservation.id,
      'event_id', v_reservation.event_id,
      'guest_name', v_reservation.guest_name,
      'booking_code', v_reservation.booking_code,
      'adults_count', v_reservation.adults_count,
      'children_count', v_reservation.children_count,
      'courtesy_count', v_reservation.courtesy_count,
      'waitlist', v_reservation.waitlist,
      'canceled_at', v_reservation.canceled_at
    )
  );
end;
$$;

revoke all on function public.check_in_table_reservation(uuid, uuid, text) from public;
revoke all on function public.check_in_table_reservation(uuid, uuid, text) from anon;
grant execute on function public.check_in_table_reservation(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. RPC: salvar layout (posição/rotação) sem tocar em atribuições
-- ---------------------------------------------------------------------------
create or replace function public.save_event_tables_layout(
  p_event_id uuid,
  p_items jsonb,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_user_id text := auth.uid()::text;
  v_item jsonb;
  v_table_id uuid;
  v_table_event_id uuid;
  v_x numeric;
  v_y numeric;
  v_rotation numeric;
  v_rotation_int integer;
  v_ids uuid[] := '{}';
  v_xs numeric[] := '{}';
  v_ys numeric[] := '{}';
  v_rotations integer[] := '{}';
  v_before public.event_tables%rowtype;
  v_after public.event_tables%rowtype;
  v_before_list jsonb := '[]'::jsonb;
  v_after_list jsonb := '[]'::jsonb;
  v_changed integer := 0;
  v_index integer;
begin
  if v_actor_user_id is null or not public.can_manage_tables() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if p_event_id is null or p_items is null or jsonb_typeof(p_items) <> 'array' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  if jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 500 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  if not exists (select 1 from public.events e where e.id = p_event_id) then
    return jsonb_build_object('ok', false, 'code', 'EVENT_NOT_FOUND');
  end if;

  perform pg_advisory_xact_lock(hashtext('event_tables|' || p_event_id::text));

  -- Valida tudo antes de qualquer escrita.
  for v_item in select value from jsonb_array_elements(p_items)
  loop
    if v_item is null
       or jsonb_typeof(v_item) <> 'object'
       or coalesce(jsonb_typeof(v_item->'tableId'), '') <> 'string'
       or coalesce(jsonb_typeof(v_item->'positionX'), '') <> 'number'
       or coalesce(jsonb_typeof(v_item->'positionY'), '') <> 'number'
       or coalesce(jsonb_typeof(v_item->'rotation'), '') <> 'number' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
    end if;

    if (v_item->>'tableId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
    end if;
    v_table_id := (v_item->>'tableId')::uuid;
    if v_table_id = any(v_ids) then
      return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
    end if;

    v_x := (v_item->>'positionX')::numeric;
    v_y := (v_item->>'positionY')::numeric;
    v_rotation := (v_item->>'rotation')::numeric;
    if v_x < 0 or v_x > 1 or v_y < 0 or v_y > 1 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
    end if;
    if v_rotation <> trunc(v_rotation) or v_rotation < 0 or v_rotation >= 360 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
    end if;
    v_rotation_int := v_rotation::integer;

    select t.event_id into v_table_event_id
    from public.event_tables t
    where t.id = v_table_id;

    if not found then
      return jsonb_build_object('ok', false, 'code', 'TABLE_NOT_FOUND');
    end if;
    if v_table_event_id <> p_event_id then
      return jsonb_build_object('ok', false, 'code', 'EVENT_MISMATCH');
    end if;

    v_ids := array_append(v_ids, v_table_id);
    v_xs := array_append(v_xs, v_x);
    v_ys := array_append(v_ys, v_y);
    v_rotations := array_append(v_rotations, v_rotation_int);
  end loop;

  for v_index in 1..coalesce(array_length(v_ids, 1), 0)
  loop
    select * into v_before
    from public.event_tables
    where id = v_ids[v_index] and event_id = p_event_id
    for update;

    if v_before.position_x = v_xs[v_index]
       and v_before.position_y = v_ys[v_index]
       and v_before.rotation = v_rotations[v_index] then
      continue;
    end if;

    update public.event_tables
    set position_x = v_xs[v_index],
        position_y = v_ys[v_index],
        rotation = v_rotations[v_index]
    where id = v_ids[v_index] and event_id = p_event_id
    returning * into v_after;

    v_before_list := v_before_list || jsonb_build_array(to_jsonb(v_before));
    v_after_list := v_after_list || jsonb_build_array(to_jsonb(v_after));
    v_changed := v_changed + 1;
  end loop;

  if v_changed > 0 then
    insert into public.audit_logs (
      entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
      request_id, before_state, after_state, metadata
    ) values (
      'event_tables',
      p_event_id::text,
      'layout_mesas_atualizado',
      null,
      v_actor_user_id,
      'Operação autenticada',
      p_request_id,
      v_before_list,
      v_after_list,
      jsonb_build_object('eventId', p_event_id, 'changedCount', v_changed)
    );
  end if;

  return jsonb_build_object('ok', true, 'updatedCount', v_changed);
end;
$$;

revoke all on function public.save_event_tables_layout(uuid, jsonb, text) from public;
revoke all on function public.save_event_tables_layout(uuid, jsonb, text) from anon;
grant execute on function public.save_event_tables_layout(uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. RPCs de administração de mesas
-- ---------------------------------------------------------------------------
create or replace function public.create_event_table(
  p_event_id uuid,
  p_table_number integer,
  p_table_type text,
  p_capacity integer,
  p_position_x numeric,
  p_position_y numeric,
  p_rotation integer,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_user_id text := auth.uid()::text;
  v_table public.event_tables%rowtype;
  v_now timestamptz := now();
begin
  if v_actor_user_id is null or not public.can_manage_tables() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if p_event_id is null
     or p_table_number is null
     or p_table_number < 1
     or p_table_number > 9999
     or p_table_type is null
     or p_capacity is null
     or p_position_x is null
     or p_position_y is null
     or p_rotation is null
     or p_position_x < 0 or p_position_x > 1
     or p_position_y < 0 or p_position_y > 1
     or p_rotation < 0 or p_rotation >= 360 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  if not (
    (p_table_type = 'two' and p_capacity = 2)
    or (p_table_type = 'four' and p_capacity = 4)
    or (p_table_type = 'large' and p_capacity in (6, 8))
  ) then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  if not exists (select 1 from public.events e where e.id = p_event_id) then
    return jsonb_build_object('ok', false, 'code', 'EVENT_NOT_FOUND');
  end if;

  perform pg_advisory_xact_lock(hashtext('event_tables|' || p_event_id::text));

  if exists (
    select 1 from public.event_tables t
    where t.event_id = p_event_id and t.table_number = p_table_number
  ) then
    return jsonb_build_object('ok', false, 'code', 'TABLE_NUMBER_CONFLICT');
  end if;

  insert into public.event_tables (
    event_id, table_number, table_type, capacity,
    position_x, position_y, rotation, active, created_at, updated_at
  ) values (
    p_event_id, p_table_number, p_table_type, p_capacity,
    p_position_x, p_position_y, p_rotation, true, v_now, v_now
  )
  returning * into v_table;

  insert into public.audit_logs (
    entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
    request_id, before_state, after_state, metadata
  ) values (
    'event_table',
    v_table.id::text,
    'mesa_criada',
    null,
    v_actor_user_id,
    'Operação autenticada',
    p_request_id,
    null,
    to_jsonb(v_table),
    jsonb_build_object('eventId', p_event_id, 'tableNumber', p_table_number)
  );

  return jsonb_build_object('ok', true, 'table', to_jsonb(v_table));
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'TABLE_NUMBER_CONFLICT');
end;
$$;

revoke all on function public.create_event_table(
  uuid, integer, text, integer, numeric, numeric, integer, text
) from public;
revoke all on function public.create_event_table(
  uuid, integer, text, integer, numeric, numeric, integer, text
) from anon;
grant execute on function public.create_event_table(
  uuid, integer, text, integer, numeric, numeric, integer, text
) to authenticated;

create or replace function public.update_event_table(
  p_event_id uuid,
  p_event_table_id uuid,
  p_table_number integer,
  p_table_type text,
  p_capacity integer,
  p_active boolean,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_user_id text := auth.uid()::text;
  v_before public.event_tables%rowtype;
  v_table public.event_tables%rowtype;
  v_occupancy integer;
begin
  if v_actor_user_id is null or not public.can_manage_tables() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if p_event_id is null
     or p_event_table_id is null
     or p_table_number is null
     or p_table_number < 1
     or p_table_number > 9999
     or p_table_type is null
     or p_capacity is null
     or p_active is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  if not (
    (p_table_type = 'two' and p_capacity = 2)
    or (p_table_type = 'four' and p_capacity = 4)
    or (p_table_type = 'large' and p_capacity in (6, 8))
  ) then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  select * into v_before
  from public.event_tables
  where id = p_event_table_id;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'TABLE_NOT_FOUND');
  end if;
  if v_before.event_id <> p_event_id then
    return jsonb_build_object('ok', false, 'code', 'EVENT_MISMATCH');
  end if;

  perform pg_advisory_xact_lock(hashtext('event_tables|' || p_event_id::text));

  select * into v_before
  from public.event_tables
  where id = p_event_table_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'TABLE_NOT_FOUND');
  end if;
  if v_before.event_id <> p_event_id then
    return jsonb_build_object('ok', false, 'code', 'EVENT_MISMATCH');
  end if;

  if exists (
    select 1 from public.event_tables t
    where t.event_id = p_event_id
      and t.table_number = p_table_number
      and t.id <> v_before.id
  ) then
    return jsonb_build_object('ok', false, 'code', 'TABLE_NUMBER_CONFLICT');
  end if;

  v_occupancy := public.table_assigned_people(v_before.id, null);
  if p_capacity < v_occupancy then
    return jsonb_build_object('ok', false, 'code', 'TABLE_CAPACITY_BELOW_OCCUPANCY');
  end if;

  if not p_active and exists (
    select 1 from public.table_assignments a where a.event_table_id = v_before.id
  ) then
    return jsonb_build_object('ok', false, 'code', 'TABLE_HAS_ASSIGNMENTS');
  end if;

  update public.event_tables
  set table_number = p_table_number,
      table_type = p_table_type,
      capacity = p_capacity,
      active = p_active
  where id = p_event_table_id
  returning * into v_table;

  insert into public.audit_logs (
    entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
    request_id, before_state, after_state, metadata
  ) values (
    'event_table',
    v_table.id::text,
    'mesa_atualizada',
    null,
    v_actor_user_id,
    'Operação autenticada',
    p_request_id,
    to_jsonb(v_before),
    to_jsonb(v_table),
    jsonb_build_object('eventId', v_before.event_id)
  );

  return jsonb_build_object('ok', true, 'table', to_jsonb(v_table));
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'TABLE_NUMBER_CONFLICT');
end;
$$;

revoke all on function public.update_event_table(
  uuid, uuid, integer, text, integer, boolean, text
) from public;
revoke all on function public.update_event_table(
  uuid, uuid, integer, text, integer, boolean, text
) from anon;
grant execute on function public.update_event_table(
  uuid, uuid, integer, text, integer, boolean, text
) to authenticated;

create or replace function public.set_event_table_active(
  p_event_id uuid,
  p_event_table_id uuid,
  p_active boolean,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_user_id text := auth.uid()::text;
  v_before public.event_tables%rowtype;
  v_table public.event_tables%rowtype;
begin
  if v_actor_user_id is null or not public.can_manage_tables() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if p_event_id is null or p_event_table_id is null or p_active is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  select * into v_before
  from public.event_tables
  where id = p_event_table_id;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'TABLE_NOT_FOUND');
  end if;
  if v_before.event_id <> p_event_id then
    return jsonb_build_object('ok', false, 'code', 'EVENT_MISMATCH');
  end if;

  perform pg_advisory_xact_lock(hashtext('event_tables|' || p_event_id::text));

  select * into v_before
  from public.event_tables
  where id = p_event_table_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'TABLE_NOT_FOUND');
  end if;
  if v_before.event_id <> p_event_id then
    return jsonb_build_object('ok', false, 'code', 'EVENT_MISMATCH');
  end if;

  if not p_active and exists (
    select 1 from public.table_assignments a where a.event_table_id = v_before.id
  ) then
    return jsonb_build_object('ok', false, 'code', 'TABLE_HAS_ASSIGNMENTS');
  end if;

  if v_before.active = p_active then
    return jsonb_build_object('ok', true, 'table', to_jsonb(v_before));
  end if;

  update public.event_tables
  set active = p_active
  where id = p_event_table_id
  returning * into v_table;

  insert into public.audit_logs (
    entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
    request_id, before_state, after_state, metadata
  ) values (
    'event_table',
    v_table.id::text,
    case when p_active then 'mesa_ativada' else 'mesa_desativada' end,
    null,
    v_actor_user_id,
    'Operação autenticada',
    p_request_id,
    to_jsonb(v_before),
    to_jsonb(v_table),
    jsonb_build_object('eventId', v_before.event_id)
  );

  return jsonb_build_object('ok', true, 'table', to_jsonb(v_table));
end;
$$;

revoke all on function public.set_event_table_active(uuid, uuid, boolean, text) from public;
revoke all on function public.set_event_table_active(uuid, uuid, boolean, text) from anon;
grant execute on function public.set_event_table_active(uuid, uuid, boolean, text) to authenticated;

-- Renumeração usa unicidade adiável dentro da transação (estratégia segura
-- equivalente aos números temporários negativos), evitando conflito em trocas.
create or replace function public.renumber_event_tables(
  p_event_id uuid,
  p_items jsonb,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_user_id text := auth.uid()::text;
  v_item jsonb;
  v_table_id uuid;
  v_number integer;
  v_table public.event_tables%rowtype;
  v_before public.event_tables%rowtype;
  v_ids uuid[] := '{}';
  v_numbers integer[] := '{}';
  v_before_rows jsonb[] := '{}';
  v_before_numbers integer[] := '{}';
  v_index integer;
  v_updated integer := 0;
begin
  if v_actor_user_id is null or not public.can_manage_tables() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if p_event_id is null or p_items is null or jsonb_typeof(p_items) <> 'array' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  if jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 500 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  if not exists (select 1 from public.events e where e.id = p_event_id) then
    return jsonb_build_object('ok', false, 'code', 'EVENT_NOT_FOUND');
  end if;

  perform pg_advisory_xact_lock(hashtext('event_tables|' || p_event_id::text));

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    if v_item is null
       or jsonb_typeof(v_item) <> 'object'
       or coalesce(jsonb_typeof(v_item->'tableId'), '') <> 'string'
       or coalesce(jsonb_typeof(v_item->'tableNumber'), '') <> 'number' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
    end if;
    if (v_item->>'tableId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
    end if;
    v_table_id := (v_item->>'tableId')::uuid;
    v_number := (v_item->>'tableNumber')::numeric::integer;
    if v_number < 1 or v_number > 9999 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
    end if;
    if v_table_id = any(v_ids) or v_number = any(v_numbers) then
      return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
    end if;

    select t.* into v_table
    from public.event_tables t
    where t.id = v_table_id;

    if not found then
      return jsonb_build_object('ok', false, 'code', 'TABLE_NOT_FOUND');
    end if;
    if v_table.event_id <> p_event_id then
      return jsonb_build_object('ok', false, 'code', 'EVENT_MISMATCH');
    end if;

    v_ids := array_append(v_ids, v_table_id);
    v_numbers := array_append(v_numbers, v_number);
  end loop;

  -- Colisão apenas com mesas que NÃO estão sendo renumeradas.
  for v_index in 1..coalesce(array_length(v_ids, 1), 0)
  loop
    if exists (
      select 1 from public.event_tables t
      where t.event_id = p_event_id
        and t.table_number = v_numbers[v_index]
        and t.id <> all(v_ids)
    ) then
      return jsonb_build_object('ok', false, 'code', 'TABLE_NUMBER_CONFLICT');
    end if;
  end loop;

  set constraints event_tables_event_number_unique deferred;

  for v_index in 1..coalesce(array_length(v_ids, 1), 0)
  loop
    select * into v_before
    from public.event_tables
    where id = v_ids[v_index] and event_id = p_event_id
    for update;

    v_before_rows := array_append(v_before_rows, to_jsonb(v_before));
    v_before_numbers := array_append(v_before_numbers, v_before.table_number);

    update public.event_tables
    set table_number = v_numbers[v_index]
    where id = v_ids[v_index] and event_id = p_event_id;
  end loop;

  for v_index in 1..coalesce(array_length(v_ids, 1), 0)
  loop
    if v_before_numbers[v_index] = v_numbers[v_index] then
      continue;
    end if;
    v_updated := v_updated + 1;
    insert into public.audit_logs (
      entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
      request_id, before_state, after_state, metadata
    ) values (
      'event_table',
      v_ids[v_index]::text,
      'mesa_renumerada',
      null,
      v_actor_user_id,
      'Operação autenticada',
      p_request_id,
      v_before_rows[v_index],
      jsonb_build_object(
        'id', v_ids[v_index],
        'eventId', p_event_id,
        'tableNumber', v_numbers[v_index]
      ),
      jsonb_build_object(
        'eventId', p_event_id,
        'previousNumber', v_before_numbers[v_index],
        'nextNumber', v_numbers[v_index]
      )
    );
  end loop;

  return jsonb_build_object('ok', true, 'updatedCount', v_updated);
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'TABLE_NUMBER_CONFLICT');
end;
$$;

revoke all on function public.renumber_event_tables(uuid, jsonb, text) from public;
revoke all on function public.renumber_event_tables(uuid, jsonb, text) from anon;
grant execute on function public.renumber_event_tables(uuid, jsonb, text) to authenticated;

commit;
