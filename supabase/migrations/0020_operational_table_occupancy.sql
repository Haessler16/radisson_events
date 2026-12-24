-- ============================================================================
-- Radisson Eventos — 0020 Ocupação operacional exclui checkout concluído
--
-- Aplicar DEPOIS de 0001–0019, primeiro em staging. NÃO aplicar remotamente
-- sem revisão e aprovação.
--
-- Regra funcional:
--   * uma reserva com checkout registrado deixa de consumir capacidade
--     operativa da mesa, mas conserva integralmente a atribuição e o histórico;
--   * canceladas e lista de espera continuam fora da ocupação;
--   * reservas atribuídas sem checkout (inclusive sem check-in ou com checkout
--     reaberto) continuam consumindo capacidade;
--   * reabrir um checkout volta a consumir capacidade e é recusado se a
--     ocupação operacional atual mais as pessoas da reserva excederem a
--     capacidade da mesa;
--   * a atualização de uma reserva já em checkout não revalida capacidade,
--     pois ela não ocupa lugares operacionalmente enquanto o checkout existir.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Ocupação operativa: mesma fonte única, agora sem checkout concluído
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
    and a.checked_out_at is null
    and r.canceled_at is null
    and r.waitlist = false;
$$;

revoke all on function public.table_assigned_people(uuid, uuid) from public;
revoke all on function public.table_assigned_people(uuid, uuid) from anon;
revoke all on function public.table_assigned_people(uuid, uuid) from authenticated;

-- ---------------------------------------------------------------------------
-- 2. Guarda de capacidade ao alterar reserva já atribuída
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

  -- Apenas reservas ativas e sem checkout concluído ocupam lugares.
  -- A reabertura do checkout revalida a capacidade na RPC própria.
  if v_is_active and v_assignment.checked_out_at is null then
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

-- ---------------------------------------------------------------------------
-- 3. Reabertura do checkout revalida capacidade operacional sob lock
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
  v_table public.event_tables%rowtype;
  v_reservation public.reservations%rowtype;
  v_occupancy integer;
  v_guests integer;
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

  select * into v_table
  from public.event_tables
  where id = v_assignment.event_table_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'TABLE_NOT_FOUND');
  end if;

  if v_table.event_id <> v_assignment.event_id then
    return jsonb_build_object('ok', false, 'code', 'EVENT_MISMATCH');
  end if;

  v_occupancy := public.table_assigned_people(v_table.id, v_assignment.reservation_id);
  v_guests := coalesce(v_reservation.adults_count, 0)
    + coalesce(v_reservation.children_count, 0)
    + coalesce(v_reservation.courtesy_count, 0);
  if v_occupancy + v_guests > v_table.capacity then
    return jsonb_build_object('ok', false, 'code', 'TABLE_CAPACITY_EXCEEDED');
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

commit;
