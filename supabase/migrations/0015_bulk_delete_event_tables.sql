-- ============================================================================
-- Radisson Eventos — 0015 Exclusão em lote de mesas do evento
--
-- Aplicar DEPOIS de 0001–0014, primeiro em staging. NÃO aplicar remotamente
-- sem revisão e aprovação.
--
-- Regras:
--   * somente owner/admin/eventos (`can_manage_tables()`);
--   * todas as mesas devem pertencer à mesma edição;
--   * nenhuma das mesas selecionadas pode possuir reservas atribuídas;
--   * a exclusão é atômica (advisory lock por event_id): se uma mesa falhar,
--     nenhuma é removida;
--   * cada mesa excluída gera auditoria antes/depois.
-- ============================================================================

begin;

create or replace function public.delete_event_tables(
  p_event_id uuid,
  p_table_ids uuid[],
  p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor_user_id text := auth.uid()::text;
  v_table_id uuid;
  v_table public.event_tables%rowtype;
  v_total integer;
  v_deleted integer := 0;
begin
  if v_actor_user_id is null or not public.can_manage_tables() then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  v_total := coalesce(array_length(p_table_ids, 1), 0);

  if p_event_id is null
     or p_table_ids is null
     or v_total = 0
     or v_total > 500 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  if exists (
    select 1 from unnest(p_table_ids) as ids(id) where ids.id is null
  ) then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  if (
    select count(distinct ids.id) from unnest(p_table_ids) as ids(id)
  ) <> v_total then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  if not exists (select 1 from public.events e where e.id = p_event_id) then
    return jsonb_build_object('ok', false, 'code', 'EVENT_NOT_FOUND');
  end if;

  perform pg_advisory_xact_lock(hashtext('event_tables|' || p_event_id::text));

  -- Pré-validação atômica: todas as mesas existem, pertencem à edição e
  -- estão livres antes de qualquer DELETE.
  for v_table_id in select ids.id from unnest(p_table_ids) as ids(id)
  loop
    select t.* into v_table
    from public.event_tables t
    where t.id = v_table_id;

    if not found then
      return jsonb_build_object('ok', false, 'code', 'TABLE_NOT_FOUND');
    end if;
    if v_table.event_id <> p_event_id then
      return jsonb_build_object('ok', false, 'code', 'EVENT_MISMATCH');
    end if;
    if exists (
      select 1 from public.table_assignments a where a.event_table_id = v_table_id
    ) then
      return jsonb_build_object('ok', false, 'code', 'TABLE_HAS_ASSIGNMENTS');
    end if;
  end loop;

  for v_table_id in select ids.id from unnest(p_table_ids) as ids(id)
  loop
    select t.* into v_table
    from public.event_tables t
    where t.id = v_table_id
      and t.event_id = p_event_id
    for update;

    delete from public.event_tables t
    where t.id = v_table_id
      and t.event_id = p_event_id;

    insert into public.audit_logs (
      entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
      request_id, before_state, after_state, metadata
    ) values (
      'event_table',
      v_table.id::text,
      'mesa_excluida',
      null,
      v_actor_user_id,
      'Operação autenticada',
      p_request_id,
      to_jsonb(v_table),
      null,
      jsonb_build_object('eventId', p_event_id, 'tableNumber', v_table.table_number)
    );

    v_deleted := v_deleted + 1;
  end loop;

  return jsonb_build_object('ok', true, 'deletedCount', v_deleted);
exception
  when foreign_key_violation then
    return jsonb_build_object('ok', false, 'code', 'TABLE_HAS_ASSIGNMENTS');
end;
$$;

revoke all on function public.delete_event_tables(uuid, uuid[], text) from public;
revoke all on function public.delete_event_tables(uuid, uuid[], text) from anon;
grant execute on function public.delete_event_tables(uuid, uuid[], text) to authenticated;

commit;
