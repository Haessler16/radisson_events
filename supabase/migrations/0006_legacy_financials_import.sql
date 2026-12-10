-- ============================================================================
-- Radisson Eventos — 0006 Legacy financials on import
--
-- Aplicar DEPOIS de 0001–0005, primeiro em staging.
--
-- A planilha entrega apenas o agregado "VALOR PAGO", sem método, data ou origem
-- de cada transação. Criar uma linha em `payments` a partir desse agregado
-- inventa uma transação. Esta migration substitui o RPC de importação para:
--   * gravar total / pago / a cobrar em `reservation_legacy_financials`
--     (relação 1:1) com qualidade e proveniência;
--   * NÃO criar nenhuma linha em `payments` a partir da planilha;
--   * comparar versões reimportadas contra o registro legado (e não contra a
--     soma de pagamentos, que agora fica vazia para essas reservas);
--   * manter idempotência, advisory lock, mesma assinatura de 10 argumentos,
--     SECURITY DEFINER, search_path e auth.uid();
--   * preservar total, saldo e valores legados existentes (conflito = revisão).
--
-- Pagamentos importados por versões anteriores NÃO são movidos nem apagados
-- automaticamente. Faça a conciliação manual antes de qualquer limpeza.
-- ============================================================================

begin;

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
  v_reservation public.reservations%rowtype;
  v_source_found boolean;
  v_reservation_id uuid;
  v_employee_id uuid;
  v_employee_raw text;
  v_actor_id uuid := p_actor_employee_id;
  v_actor_user_id text := auth.uid()::text;
  v_flags jsonb;
  v_inserted boolean;
  v_imported integer := 0;
  v_updated integer := 0;
  v_unchanged integer := 0;
  v_skipped integer := 0;
  v_paid integer;
  v_new_total integer;
  v_new_due integer;
  v_legacy_total integer;
  v_legacy_paid integer;
  v_legacy_due integer;
  v_legacy_found boolean;
  v_existing_paid bigint;
  v_duplicates jsonb := '[]'::jsonb;
  v_conflicts jsonb := '[]'::jsonb;
  v_batch_errors jsonb := coalesce(p_errors, '[]'::jsonb);
  v_booking_code text;
  v_guest_name text;
  v_source_sheet text;
  v_source_row integer;
  v_financial_reason text;
  v_operational_changed boolean;
  v_before jsonb;
  v_after jsonb;
  v_result jsonb;
  v_other_id uuid;
  v_processed_ids uuid[] := '{}';
begin
  -- SECURITY DEFINER: só usuários autenticados. A identidade vem do JWT.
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

  -- Idempotência: devolve exatamente o resultado anterior do lote.
  if p_idempotency_key is not null then
    perform pg_advisory_xact_lock(
      hashtext('import_idempotency|' || p_idempotency_key::text)
    );

    select id, imported_rows, skipped_rows, result
      into v_existing_batch
    from public.import_batches
    where idempotency_key = p_idempotency_key
    limit 1;

    if found then
      return jsonb_build_object(
        'batch_id', v_existing_batch.id,
        'imported', v_existing_batch.imported_rows,
        'updated', coalesce((v_existing_batch.result->>'updated')::integer, 0),
        'unchanged', coalesce((v_existing_batch.result->>'unchanged')::integer, 0),
        'skipped', v_existing_batch.skipped_rows,
        'duplicates', coalesce(v_existing_batch.result->'duplicates', '[]'::jsonb),
        'conflicts', coalesce(v_existing_batch.result->'conflicts', '[]'::jsonb),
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

  -- Ator operacional precisa existir e estar ativo.
  if v_actor_id is not null and not exists (
    select 1 from public.employees where id = v_actor_id and active
  ) then
    v_actor_id := null;
  end if;

  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb))
  loop
    v_flags := coalesce(v_row->'flags', '[]'::jsonb);
    v_inserted := false;
    v_source_found := false;
    v_financial_reason := '';
    v_booking_code := btrim(coalesce(v_row->>'booking_code', ''));
    v_guest_name := btrim(coalesce(v_row->>'guest_name', ''));
    v_source_sheet := coalesce(v_row->>'source_sheet', '');
    v_source_row := (v_row->>'source_row')::integer;
    v_new_total := (v_row->>'total_cents')::integer;
    v_new_due := nullif(v_row->>'legacy_due_cents', '')::integer;
    v_paid := nullif(v_row->>'paid_cents', '')::integer;

    -- Cast seguro de employee_id. Referências históricas existentes são aceitas.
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

    -- 1) Identidade preferida: código de reserva dentro do mesmo evento/arquivo/aba.
    if v_booking_code <> '' then
      select r.* into v_reservation
      from public.reservations r
      where r.event_id = p_event_id
        and r.source = 'import'
        and public.import_normalize_key(r.source_file) = public.import_normalize_key(p_file_name)
        and public.import_normalize_key(r.source_sheet) = public.import_normalize_key(v_source_sheet)
        and btrim(r.booking_code) = v_booking_code
      order by r.created_at asc
      limit 1
      for update;
      v_source_found := found;
    else
      -- 2) Sem código: fila física + nome normalizado, mas somente na mesma origem.
      select r.* into v_reservation
      from public.reservations r
      where r.event_id = p_event_id
        and r.source = 'import'
        and public.import_normalize_key(r.source_file) = public.import_normalize_key(p_file_name)
        and public.import_normalize_key(r.source_sheet) = public.import_normalize_key(v_source_sheet)
        and r.source_row = v_source_row
        and public.import_normalize_name(r.guest_name) = public.import_normalize_name(v_guest_name)
      limit 1
      for update;
      v_source_found := found;
    end if;

    if v_source_found then
      if v_reservation.id = any(v_processed_ids) then
        v_duplicates := v_duplicates || jsonb_build_array(
          jsonb_build_object(
            'rowNumber', v_source_row,
            'guestName', v_guest_name,
            'reason', 'A mesma reserva de origem foi processada mais de uma vez neste lote.'
          )
        );
        continue;
      end if;
      v_processed_ids := array_append(v_processed_ids, v_reservation.id);

      -- Valores legados são a fonte de comparação. Sem registro legado
      -- (reservas antigas), usa-se total/saldo herdado + pagamentos já gravados.
      v_legacy_found := false;
      select l.total_cents, l.paid_cents, l.due_cents
        into v_legacy_total, v_legacy_paid, v_legacy_due
      from public.reservation_legacy_financials l
      where l.reservation_id = v_reservation.id;
      v_legacy_found := found;

      if v_legacy_found then
        if v_legacy_total is distinct from v_new_total then
          v_financial_reason := v_financial_reason
            || 'Total da planilha (' || v_new_total || ' centavo(s)) difere do total legado ('
            || coalesce(v_legacy_total::text, 'não informado') || '). ';
        end if;
        if v_legacy_due is distinct from v_new_due then
          v_financial_reason := v_financial_reason
            || 'Saldo herdado da planilha difere do valor legado atual. ';
        end if;
        if v_paid is not null and v_legacy_paid is distinct from v_paid then
          v_financial_reason := v_financial_reason
            || 'Valor pago informado (' || v_paid || ' centavo(s)) difere do valor legado ('
            || coalesce(v_legacy_paid::text, 'não informado') || '). ';
        end if;
      else
        if v_reservation.total_cents is distinct from v_new_total then
          v_financial_reason := v_financial_reason
            || 'Total da planilha (' || v_new_total || ' centavo(s)) difere do total atual ('
            || v_reservation.total_cents || ' centavo(s)). ';
        end if;
        if v_reservation.legacy_due_cents is distinct from v_new_due then
          v_financial_reason := v_financial_reason
            || 'Saldo herdado da planilha difere do valor atual. ';
        end if;

        select coalesce(sum(p.amount_cents), 0)
          into v_existing_paid
        from public.payments p
        where p.reservation_id = v_reservation.id;

        if v_paid is not null and v_paid <> v_existing_paid then
          v_financial_reason := v_financial_reason
            || 'Valor pago informado (' || v_paid || ' centavo(s)) difere dos pagamentos registrados ('
            || v_existing_paid || ' centavo(s)). ';
        end if;
      end if;

      if length(btrim(v_financial_reason)) > 0 then
        v_conflicts := v_conflicts || jsonb_build_array(
          jsonb_build_object(
            'rowNumber', v_source_row,
            'guestName', v_guest_name,
            'reason', btrim(v_financial_reason)
          )
        );
        continue;
      end if;

      v_operational_changed :=
        v_reservation.guest_name is distinct from v_guest_name
        or v_reservation.phone is distinct from coalesce(v_row->>'phone', '')
        or v_reservation.stay is distinct from coalesce((v_row->>'stay')::boolean, false)
        or v_reservation.adults_count is distinct from (v_row->>'adults')::integer
        or v_reservation.children_count is distinct from (v_row->>'children')::integer
        or v_reservation.courtesy_count is distinct from (v_row->>'courtesy')::integer
        or v_reservation.notes is distinct from coalesce(v_row->>'notes', '')
        or v_reservation.waitlist is distinct from coalesce((v_row->>'waitlist')::boolean, false)
        or not (
          v_reservation.data_quality_flags @> v_flags
          and v_flags @> v_reservation.data_quality_flags
        )
        or (
          v_employee_id is not null
          and v_reservation.employee_id is distinct from v_employee_id
        );

      if not v_operational_changed then
        v_unchanged := v_unchanged + 1;
        continue;
      end if;

      v_before := to_jsonb(v_reservation);

      -- Somente campos operacionais. Total, saldo legado, origem, valores
      -- legados e pagamentos permanecem intactos.
      update public.reservations
      set
        guest_name = v_guest_name,
        phone = coalesce(v_row->>'phone', ''),
        stay = coalesce((v_row->>'stay')::boolean, false),
        adults_count = (v_row->>'adults')::integer,
        children_count = (v_row->>'children')::integer,
        courtesy_count = (v_row->>'courtesy')::integer,
        notes = coalesce(v_row->>'notes', ''),
        waitlist = coalesce((v_row->>'waitlist')::boolean, false),
        data_quality_flags = v_flags,
        employee_id = case
          when v_employee_id is not null then v_employee_id
          else employee_id
        end,
        updated_at = now()
      where id = v_reservation.id;

      select to_jsonb(r) into v_after
      from public.reservations r
      where r.id = v_reservation.id;

      insert into public.audit_logs (
        entity_type, entity_id, action, actor_employee_id, actor_user_id, actor_label,
        request_id, before_state, after_state, metadata
      ) values (
        'reservation', v_reservation.id::text, 'reserva_atualizada_importacao',
        v_actor_id, v_actor_user_id,
        coalesce(
          (select e.name from public.employees e where e.id = v_actor_id),
          'Operação compartilhada'
        ),
        p_request_id,
        v_before,
        v_after,
        jsonb_build_object(
          'arquivo', p_file_name,
          'linha', v_source_row,
          'identidade', case when v_booking_code <> '' then 'codigo' else 'fila_nome' end
        )
      );

      v_updated := v_updated + 1;
      continue;
    end if;

    -- 3) Sem correspondência segura de origem. Bloqueia associação indevida de
    -- código já pertencente a outra reserva e reutilização da mesma fila física.
    if v_booking_code <> '' and exists (
      select 1 from public.reservations r
      where r.event_id = p_event_id
        and btrim(r.booking_code) = v_booking_code
    ) then
      v_duplicates := v_duplicates || jsonb_build_array(
        jsonb_build_object(
          'rowNumber', v_source_row,
          'guestName', v_guest_name,
          'reason', 'Código de reserva já pertence a outra reserva deste evento.'
        )
      );
      continue;
    end if;

    select r.id into v_other_id
    from public.reservations r
    where r.event_id = p_event_id
      and r.source = 'import'
      and public.import_normalize_key(r.source_file) = public.import_normalize_key(p_file_name)
      and public.import_normalize_key(r.source_sheet) = public.import_normalize_key(v_source_sheet)
      and r.source_row = v_source_row
    limit 1;

    if v_other_id is not null then
      v_duplicates := v_duplicates || jsonb_build_array(
        jsonb_build_object(
          'rowNumber', v_source_row,
          'guestName', v_guest_name,
          'reason', 'A fila física já está associada a outra reserva deste arquivo/aba.'
        )
      );
      continue;
    end if;

    -- Duplicidade por nome + evento + valor (arquivo renomeado, por exemplo).
    if exists (
      select 1 from public.reservations r
      where r.event_id = p_event_id
        and public.import_normalize_name(r.guest_name) = public.import_normalize_name(v_guest_name)
        and r.total_cents = v_new_total
    ) then
      v_duplicates := v_duplicates || jsonb_build_array(
        jsonb_build_object(
          'rowNumber', v_source_row,
          'guestName', v_guest_name,
          'reason', 'Nome, evento e valor já cadastrados.'
        )
      );
      continue;
    end if;

    begin
      insert into public.reservations (
        event_id, employee_id, guest_name, phone, booking_code, stay,
        adults_count, children_count, courtesy_count, notes, total_cents,
        legacy_due_cents, is_historical, source, source_file, source_sheet,
        source_row, waitlist, data_quality_flags, created_by_employee_id
      ) values (
        p_event_id, v_employee_id, v_guest_name, coalesce(v_row->>'phone', ''),
        v_booking_code, coalesce((v_row->>'stay')::boolean, false),
        (v_row->>'adults')::integer, (v_row->>'children')::integer,
        (v_row->>'courtesy')::integer, coalesce(v_row->>'notes', ''),
        v_new_total, v_new_due,
        true, 'import', p_file_name, v_source_sheet,
        v_source_row, coalesce((v_row->>'waitlist')::boolean, false),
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
          'rowNumber', v_source_row,
          'guestName', v_guest_name,
          'reason', 'Duplicidade de origem ou código de reserva detectada na gravação.'
        )
      );
      continue;
    end if;

    v_processed_ids := array_append(v_processed_ids, v_reservation_id);

    -- Valores financeiros da planilha: guardados como legado, com qualidade e
    -- proveniência. Nenhuma linha em `payments` é criada (o agregado não é uma
    -- transação com método, data e origem confiáveis).
    insert into public.reservation_legacy_financials (
      reservation_id, total_cents, paid_cents, due_cents, financial_status,
      source_file, source_sheet, source_row, note
    ) values (
      v_reservation_id,
      v_new_total,
      v_paid,
      v_new_due,
      case
        when v_new_total is null then 'unknown'
        when v_paid is null or v_new_due is null then 'partial'
        when v_paid > v_new_total then 'review'
        when abs(v_new_total - v_paid - v_new_due) > 1 then 'review'
        else 'complete'
      end,
      p_file_name,
      v_source_sheet,
      v_source_row,
      'Valores financeiros informados na planilha histórica. Não são pagamentos transacionais.'
    )
    on conflict (reservation_id) do nothing;

    v_imported := v_imported + 1;
  end loop;

  v_skipped := jsonb_array_length(v_duplicates) + jsonb_array_length(v_conflicts);
  v_result := jsonb_build_object(
    'imported', v_imported,
    'updated', v_updated,
    'unchanged', v_unchanged,
    'skipped', v_skipped,
    'duplicates', v_duplicates,
    'conflicts', v_conflicts
  );

  insert into public.import_batches (
    id, file_name, event_id, total_rows, imported_rows, skipped_rows,
    review_rows, errors, created_by_employee_id, idempotency_key, result
  ) values (
    v_batch_id, p_file_name, p_event_id,
    jsonb_array_length(coalesce(p_rows, '[]'::jsonb)) + coalesce(p_skipped_rows, 0),
    v_imported,
    coalesce(p_skipped_rows, 0) + v_skipped,
    coalesce(p_review_rows, 0), v_batch_errors, v_actor_id, p_idempotency_key, v_result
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
      'updated', v_updated,
      'unchanged', v_unchanged,
      'skipped', v_skipped,
      'reviewRows', coalesce(p_review_rows, 0),
      'origemFinanceira', 'reservation_legacy_financials'
    ),
    jsonb_build_object(
      'duplicados', jsonb_array_length(v_duplicates),
      'conflitos', jsonb_array_length(v_conflicts)
    )
  );

  return v_result || jsonb_build_object(
    'batch_id', v_batch_id,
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
