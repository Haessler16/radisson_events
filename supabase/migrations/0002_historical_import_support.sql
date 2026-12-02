-- Radisson Eventos — ajuste para importação histórica sem responsável identificado
-- Revisar e aplicar via Supabase CLI depois de validar a migration no ambiente de staging.
-- A migration inicial define reservations.employee_id como NOT NULL, mas as planilhas
-- históricas têm reservas sem funcionário informado. Não atribuir essas reservas a
-- um funcionário fictício.

alter table public.reservations
  alter column employee_id drop not null;

-- A origem da linha torna a importação repetível sem duplicar a mesma reserva.
-- source_file/source_sheet/source_row já existem na migration inicial.
create unique index if not exists reservations_import_source_row_unique
  on public.reservations (event_id, source_file, source_sheet, source_row)
  where source = 'import'
    and source_file is not null
    and source_sheet is not null
    and source_row is not null;

-- Importação atômica: reserva(s), pagamento(s), lote e auditoria na mesma transação.
-- A aplicação envia o employee_id já resolvido (ou null); a função valida o vínculo.
create or replace function public.import_reservations_batch(
  p_event_id uuid,
  p_file_name text,
  p_rows jsonb,
  p_skipped_rows integer,
  p_review_rows integer,
  p_errors jsonb,
  p_actor_employee_id uuid,
  p_actor_label text
)
returns jsonb
language plpgsql
security invoker
as $$
declare
  v_row jsonb;
  v_batch_id uuid := gen_random_uuid();
  v_reservation_id uuid;
  v_employee_id uuid;
  v_employee_raw text;
  v_actor_id uuid := p_actor_employee_id;
  v_flags jsonb;
  v_inserted boolean;
  v_imported integer := 0;
  v_paid integer;
  v_duplicates jsonb := '[]'::jsonb;
  v_batch_errors jsonb := coalesce(p_errors, '[]'::jsonb);
begin
  if p_event_id is null or not exists (select 1 from public.events where id = p_event_id) then
    raise exception 'Evento não encontrado.' using errcode = 'P0002';
  end if;

  -- Serializa importações do mesmo evento/arquivo para que a checagem de origem
  -- e a gravação não concorram entre duas sessões.
  perform pg_advisory_xact_lock(
    hashtext(
      'import_reservations_batch|' || p_event_id::text || '|' || coalesce(p_file_name, '')
    )
  );

  -- O ator vem de x-actor-id (atribuição operacional, não autenticação).
  -- Um id ausente/excluído não pode derrubar a importação por FK.
  if v_actor_id is not null and not exists (
    select 1 from public.employees where id = v_actor_id
  ) then
    v_actor_id := null;
  end if;

  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb))
  loop
    v_flags := coalesce(v_row->'flags', '[]'::jsonb);
    v_inserted := false;

    -- Idempotência: mesma origem (arquivo + aba + linha) não importa duas vezes.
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

    -- Duplicidade por nome + evento + total (mesma regra dos stores da aplicação),
    -- necessária quando o arquivo é renomeado e a chave de origem muda.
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

    -- Cast seguro: employee_id malformado não aborta o lote; vira nulo + flag.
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

    -- A chave de origem e o código de reserva também são protegidos por índices
    -- únicos. Se outra sessão gravar primeiro, a linha é reportada como duplicada
    -- sem abortar o lote inteiro.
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
    review_rows, errors, created_by_employee_id
  ) values (
    v_batch_id, p_file_name, p_event_id,
    jsonb_array_length(coalesce(p_rows, '[]'::jsonb)) + coalesce(p_skipped_rows, 0),
    v_imported,
    coalesce(p_skipped_rows, 0)
      + (jsonb_array_length(coalesce(p_rows, '[]'::jsonb)) - v_imported),
    coalesce(p_review_rows, 0), v_batch_errors, v_actor_id
  );

  insert into public.audit_logs (
    entity_type, entity_id, action, actor_employee_id, actor_label,
    before_state, after_state, metadata
  ) values (
    'import_batch', v_batch_id::text, 'importacao_confirmada',
    v_actor_id, coalesce(p_actor_label, 'Operação compartilhada'),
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
    'duplicates', v_duplicates
  );
end;
$$;

-- PostgreSQL concede EXECUTE a PUBLIC por padrão; revogar só de anon não basta.
revoke all on function public.import_reservations_batch(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text
) from public;
grant execute on function public.import_reservations_batch(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text
) to authenticated;
grant execute on function public.import_reservations_batch(
  uuid, text, jsonb, integer, integer, jsonb, uuid, text
) to service_role;

-- Não adicionar automaticamente um constraint de unicidade a payments:
-- o fluxo de importação cria reserva + pagamento(s) na mesma transação.
