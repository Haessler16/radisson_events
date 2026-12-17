-- ============================================================================
-- Radisson Eventos — 0016 Criação em lote de mesas do evento
--
-- Aplicar DEPOIS de 0001–0015, primeiro em staging. NÃO aplicar remotamente
-- sem revisão e aprovação.
--
-- Regras:
--   * somente owner/admin/eventos (`can_manage_tables()`);
--   * lote com 1..200 mesas, números únicos dentro do lote;
--   * nenhuma colisão com mesas existentes da edição, inclusive inativas;
--   * tipo/capacidade, posições (0..1) e rotação (0..359) validados;
--   * advisory lock por edição (mesmo lock das demais operações de mesas);
--   * inserts e auditorias (`mesa_criada`) do lote inteiro na mesma transação:
--     qualquer falha reverte todas as inserções.
-- ============================================================================

begin;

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
       or v_capacity_raw > 8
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
      or (v_table_type = 'large' and v_capacity in (6, 8))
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
