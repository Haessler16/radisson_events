-- ============================================================================
-- Radisson Eventos — 0019 Checkout de reservas e mesas grandes de 10 lugares
--
-- Aplicar DEPOIS de 0001–0018, primeiro em staging. NÃO aplicar remotamente
-- sem revisão e aprovação.
--
-- Regras:
--   * checkout registra checked_out_at + responsável (empregado/usuário),
--     exige check-in prévio e não apaga/sobrescreve o check-in nem remove a
--     atribuição da reserva;
--   * checkout duplicado é idempotente (sem nova auditoria);
--   * reabertura controlada exige motivo auditável (5..500 caracteres), só
--     ocorre sobre checkout registrado e preserva o check-in;
--   * reservas canceladas, em lista de espera ou sem pessoas são recusadas
--     em check-in, checkout e reabertura;
--   * mesas grandes (`large`) passam a aceitar 6, 8 ou 10 lugares, coerente
--     com o limite de capacidade e sem permitir reduzir abaixo da ocupação
--     atual;
--   * RPCs SECURITY DEFINER, advisory lock por edição e valores devolvidos
--     mínimos (sem telefone, notas ou dados financeiros).
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Colunas de checkout na atribuição
-- ---------------------------------------------------------------------------
alter table public.table_assignments
  add column if not exists checked_out_at timestamptz,
  add column if not exists checked_out_by_employee_id uuid
    references public.employees(id) on delete set null,
  add column if not exists checked_out_by_user_id text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.table_assignments'::regclass
       and conname = 'table_assignments_checkout_coherence'
  ) then
    alter table public.table_assignments
      add constraint table_assignments_checkout_coherence check (
        (checked_out_at is null or checked_in_at is not null)
        and (
          checked_out_at is not null
          or (
            checked_out_by_employee_id is null
            and checked_out_by_user_id is null
          )
        )
      );
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Capacidades: two=2, four=4, large in (6, 8, 10)
-- ---------------------------------------------------------------------------
do $$
declare
  v_constraint record;
begin
  for v_constraint in
    select conname
      from pg_constraint
     where conrelid = 'public.event_tables'::regclass
       and contype = 'c'
       and (
         conname like '%capacity%'
         or pg_get_constraintdef(oid) like '%capacity in (2, 4, 6, 8)%'
       )
  loop
    execute format(
      'alter table public.event_tables drop constraint %I',
      v_constraint.conname
    );
  end loop;
end;
$$;

alter table public.event_tables
  add constraint event_tables_capacity_check
    check (capacity in (2, 4, 6, 8, 10)),
  add constraint event_tables_type_capacity_check
    check (
      (table_type = 'two' and capacity = 2)
      or (table_type = 'four' and capacity = 4)
      or (table_type = 'large' and capacity in (6, 8, 10))
    );

-- ---------------------------------------------------------------------------
-- 3. Check-in com validação de reserva e bloqueio após checkout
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

  if not found then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND');
  end if;

  if v_reservation.waitlist
     or v_reservation.canceled_at is not null
     or coalesce(v_reservation.adults_count, 0)
        + coalesce(v_reservation.children_count, 0)
        + coalesce(v_reservation.courtesy_count, 0) < 1 then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_ASSIGNABLE');
  end if;

  if v_assignment.checked_out_at is not null then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_ALREADY_CHECKED_OUT');
  end if;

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
-- 4. Checkout transacional e idempotente
-- ---------------------------------------------------------------------------
create or replace function public.check_out_table_reservation(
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

  if not found then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND');
  end if;

  if v_reservation.waitlist
     or v_reservation.canceled_at is not null
     or coalesce(v_reservation.adults_count, 0)
        + coalesce(v_reservation.children_count, 0)
        + coalesce(v_reservation.courtesy_count, 0) < 1 then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_ASSIGNABLE');
  end if;

  if v_assignment.checked_out_at is not null then
    return jsonb_build_object(
      'ok', true,
      'alreadyCheckedOut', true,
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

  if v_assignment.checked_in_at is null then
    return jsonb_build_object('ok', false, 'code', 'CHECKOUT_REQUIRES_CHECK_IN');
  end if;

  v_before := v_assignment;

  update public.table_assignments
  set checked_out_at = v_now,
      checked_out_by_employee_id = null,
      checked_out_by_user_id = v_actor_user_id
  where id = v_assignment.id
  returning * into v_assignment;

  insert into public.audit_logs (
    entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
    request_id, before_state, after_state, metadata
  ) values (
    'table_assignment',
    v_assignment.id::text,
    'checkout_mesa_registrado',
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
    'alreadyCheckedOut', false,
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

revoke all on function public.check_out_table_reservation(uuid, uuid, text) from public;
revoke all on function public.check_out_table_reservation(uuid, uuid, text) from anon;
grant execute on function public.check_out_table_reservation(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Reabertura controlada de checkout com motivo auditável
-- ---------------------------------------------------------------------------
create or replace function public.reopen_table_reservation_checkout(
  p_reservation_id uuid,
  p_event_id uuid,
  p_reason text,
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_user_id text := auth.uid()::text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_assignment public.table_assignments%rowtype;
  v_before public.table_assignments%rowtype;
  v_reservation public.reservations%rowtype;
begin
  if v_actor_user_id is null or not public.can_manage_tables() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if p_reservation_id is null
     or p_event_id is null
     or v_reason is null
     or char_length(v_reason) < 5
     or char_length(v_reason) > 500 then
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

  if not found then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND');
  end if;

  if v_reservation.waitlist
     or v_reservation.canceled_at is not null
     or coalesce(v_reservation.adults_count, 0)
        + coalesce(v_reservation.children_count, 0)
        + coalesce(v_reservation.courtesy_count, 0) < 1 then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_ASSIGNABLE');
  end if;

  if v_assignment.checked_out_at is null then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_CHECKED_OUT');
  end if;

  v_before := v_assignment;

  update public.table_assignments
  set checked_out_at = null,
      checked_out_by_employee_id = null,
      checked_out_by_user_id = null
  where id = v_assignment.id
  returning * into v_assignment;

  insert into public.audit_logs (
    entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
    request_id, before_state, after_state, metadata
  ) values (
    'table_assignment',
    v_assignment.id::text,
    'checkout_mesa_reaberto',
    null,
    v_actor_user_id,
    'Operação autenticada',
    p_request_id,
    to_jsonb(v_before),
    to_jsonb(v_assignment),
    jsonb_build_object(
      'eventId', v_assignment.event_id,
      'eventTableId', v_assignment.event_table_id,
      'reservationId', v_assignment.reservation_id,
      'reason', v_reason
    )
  );

  return jsonb_build_object(
    'ok', true,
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

revoke all on function public.reopen_table_reservation_checkout(uuid, uuid, text, text) from public;
revoke all on function public.reopen_table_reservation_checkout(uuid, uuid, text, text) from anon;
grant execute on function public.reopen_table_reservation_checkout(uuid, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Capacidade 10 nas RPCs administrativas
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
    or (p_table_type = 'large' and p_capacity in (6, 8, 10))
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
    or (p_table_type = 'large' and p_capacity in (6, 8, 10))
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

create or replace function public.create_event_tables_bulk(
  p_event_id uuid,
  p_tables jsonb,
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
  v_total integer;
  v_number_raw numeric;
  v_capacity_raw numeric;
  v_rotation_raw numeric;
  v_table_number integer;
  v_table_type text;
  v_capacity integer;
  v_rotation integer;
  v_x numeric;
  v_y numeric;
  v_numbers integer[] := '{}';
  v_table public.event_tables%rowtype;
  v_tables jsonb := '[]'::jsonb;
  v_created integer := 0;
  v_now timestamptz := now();
begin
  if v_actor_user_id is null or not public.can_manage_tables() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  if p_event_id is null
     or p_tables is null
     or jsonb_typeof(p_tables) <> 'array' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  v_total := jsonb_array_length(p_tables);
  if v_total = 0 or v_total > 200 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  if not exists (select 1 from public.events e where e.id = p_event_id) then
    return jsonb_build_object('ok', false, 'code', 'EVENT_NOT_FOUND');
  end if;

  -- Pré-validação integral do lote antes de qualquer INSERT.
  for v_item in
    select elem.value
    from jsonb_array_elements(p_tables) with ordinality as elem(value, ord)
    order by elem.ord
  loop
    if v_item is null
       or jsonb_typeof(v_item) <> 'object'
       or coalesce(jsonb_typeof(v_item->'tableNumber'), '') <> 'number'
       or coalesce(jsonb_typeof(v_item->'tableType'), '') <> 'string'
       or coalesce(jsonb_typeof(v_item->'capacity'), '') <> 'number'
       or coalesce(jsonb_typeof(v_item->'positionX'), '') <> 'number'
       or coalesce(jsonb_typeof(v_item->'positionY'), '') <> 'number'
       or coalesce(jsonb_typeof(v_item->'rotation'), '') <> 'number' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
    end if;

    v_number_raw := (v_item->>'tableNumber')::numeric;
    v_capacity_raw := (v_item->>'capacity')::numeric;
    v_rotation_raw := (v_item->>'rotation')::numeric;
    v_x := (v_item->>'positionX')::numeric;
    v_y := (v_item->>'positionY')::numeric;
    v_table_type := v_item->>'tableType';

    if v_number_raw <> trunc(v_number_raw)
       or v_number_raw < 1
       or v_number_raw > 9999
       or v_capacity_raw <> trunc(v_capacity_raw)
       or v_capacity_raw < 2
       or v_capacity_raw > 10
       or v_rotation_raw <> trunc(v_rotation_raw)
       or v_rotation_raw < 0
       or v_rotation_raw > 359
       or v_x < 0
       or v_x > 1
       or v_y < 0
       or v_y > 1 then
      return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
    end if;

    v_table_number := v_number_raw::integer;
    v_capacity := v_capacity_raw::integer;
    v_rotation := v_rotation_raw::integer;

    if not (
      (v_table_type = 'two' and v_capacity = 2)
      or (v_table_type = 'four' and v_capacity = 4)
      or (v_table_type = 'large' and v_capacity in (6, 8, 10))
    ) then
      return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
    end if;

    if v_table_number = any(v_numbers) then
      return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
    end if;
    v_numbers := array_append(v_numbers, v_table_number);
  end loop;

  perform pg_advisory_xact_lock(hashtext('event_tables|' || p_event_id::text));

  -- Conflitos com mesas existentes, incluindo as inativas.
  if exists (
    select 1
    from public.event_tables t
    where t.event_id = p_event_id
      and t.table_number = any(v_numbers)
  ) then
    return jsonb_build_object('ok', false, 'code', 'TABLE_NUMBER_CONFLICT');
  end if;

  for v_item in
    select elem.value
    from jsonb_array_elements(p_tables) with ordinality as elem(value, ord)
    order by elem.ord
  loop
    insert into public.event_tables (
      event_id, table_number, table_type, capacity,
      position_x, position_y, rotation, active, created_at, updated_at
    ) values (
      p_event_id,
      (v_item->>'tableNumber')::integer,
      v_item->>'tableType',
      (v_item->>'capacity')::integer,
      (v_item->>'positionX')::numeric,
      (v_item->>'positionY')::numeric,
      (v_item->>'rotation')::integer,
      true,
      v_now,
      v_now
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
      jsonb_build_object('eventId', p_event_id, 'tableNumber', v_table.table_number)
    );

    v_tables := v_tables || jsonb_build_array(to_jsonb(v_table));
    v_created := v_created + 1;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'tables', v_tables,
    'createdCount', v_created
  );
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'TABLE_NUMBER_CONFLICT');
  when check_violation then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
end;
$$;

revoke all on function public.create_event_tables_bulk(uuid, jsonb, text) from public;
revoke all on function public.create_event_tables_bulk(uuid, jsonb, text) from anon;
grant execute on function public.create_event_tables_bulk(uuid, jsonb, text) to authenticated;

commit;
