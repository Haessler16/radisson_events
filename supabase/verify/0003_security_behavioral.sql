-- ============================================================================
-- Radisson Eventos — Teste comportamental da migration 0003
--
-- ATENÇÃO
--   * Rode SOMENTE em staging, com psql (o script usa BEGIN/ROLLBACK).
--   * Tudo é revertido no final: nenhuma reserva, pagamento ou auditoria fica
--     gravada. Os dados de prova são temporários.
--   * Nunca execute contra produção.
--
-- Uso:
--   psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 \
--        -f supabase/verify/0003_security_behavioral.sql
--
-- A saída é a tabela proof_results (PASS / FAIL / SKIP). Se algo der FAIL,
-- a migration não está segurando o que promete: não libere o app.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- Coleta de resultados
-- ---------------------------------------------------------------------------
create temp table proof_results (
  id bigint generated always as identity,
  test text not null,
  expected text not null,
  result text not null,
  status text not null
) on commit drop;

create temp table proof_ctx (
  key text primary key,
  value text
) on commit drop;

-- Executa um comando esperando ERRO (permissão negada, RLS, trigger).
create function pg_temp.proof_expect_error(p_test text, p_expected text, p_sql text)
returns void
language plpgsql
as $$
declare
  v_state text;
  v_msg text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    insert into pg_temp.proof_results (test, expected, result, status)
    values (p_test, p_expected, 'erro ' || v_state || ' — ' || v_msg, 'PASS');
    return;
  end;
  insert into pg_temp.proof_results (test, expected, result, status)
  values (p_test, p_expected, 'operação permitida (nenhum erro)', 'FAIL');
end;
$$;

-- Executa um comando esperando N linhas afetadas (0 = RLS negou silenciosamente).
create function pg_temp.proof_expect_rows(p_test text, p_expected text, p_sql text, p_rows integer)
returns void
language plpgsql
as $$
declare
  v_rows integer;
  v_state text;
  v_msg text;
begin
  begin
    execute p_sql;
    get diagnostics v_rows = row_count;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    insert into pg_temp.proof_results (test, expected, result, status)
    values (p_test, p_expected, 'erro ' || v_state || ' — ' || v_msg, 'FAIL');
    return;
  end;
  insert into pg_temp.proof_results (test, expected, result, status)
  values (p_test, p_expected, v_rows || ' linha(s) afetada(s)',
          case when v_rows = p_rows then 'PASS' else 'FAIL' end);
end;
$$;

-- Executa um comando esperando SUCESSO.
create function pg_temp.proof_expect_ok(p_test text, p_expected text, p_sql text)
returns void
language plpgsql
as $$
declare
  v_state text;
  v_msg text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    insert into pg_temp.proof_results (test, expected, result, status)
    values (p_test, p_expected, 'erro ' || v_state || ' — ' || v_msg, 'FAIL');
    return;
  end;
  insert into pg_temp.proof_results (test, expected, result, status)
  values (p_test, p_expected, 'sem erro', 'PASS');
end;
$$;

-- ---------------------------------------------------------------------------
-- Dados de prova (temporários; revertidos no ROLLBACK)
-- ---------------------------------------------------------------------------
insert into public.reservations (
  event_id, employee_id, guest_name, adults_count, children_count,
  total_cents, is_historical, source
)
select e.id, emp.id, '__security_proof_historical__', 1, 0,
       e.adult_price_cents, true, 'manual'
from public.events e
cross join lateral (select id from public.employees order by created_at, id limit 1) emp
order by e.created_at, e.id
limit 1;

insert into public.reservations (
  event_id, employee_id, guest_name, adults_count, children_count,
  total_cents, is_historical, source
)
select e.id, emp.id, '__security_proof_manual__', 1, 0,
       e.adult_price_cents, false, 'manual'
from public.events e
cross join lateral (select id from public.employees order by created_at, id limit 1) emp
order by e.created_at, e.id
limit 1;

insert into pg_temp.proof_ctx (key, value)
select 'historical', id::text from public.reservations
 where guest_name = '__security_proof_historical__' limit 1;

insert into pg_temp.proof_ctx (key, value)
select 'manual', id::text from public.reservations
 where guest_name = '__security_proof_manual__' limit 1;

-- Primeiro admin real (se existir) para as provas positivas.
insert into pg_temp.proof_ctx (key, value)
select 'admin', user_id::text from public.user_roles
 where role = 'admin' order by user_id limit 1;

-- ===========================================================================
-- 1) OPERADOR (authenticated sem linha em user_roles = operator)
-- ===========================================================================
select set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '00000000-0000-4000-8000-00000000ad01',
    'role', 'authenticated',
    'aud', 'authenticated'
  )::text,
  true
);

set local role authenticated;

do $$
declare
  v_hist uuid := (select value::uuid from pg_temp.proof_ctx where key = 'historical');
  v_manual uuid := (select value::uuid from pg_temp.proof_ctx where key = 'manual');
begin
  if v_manual is null then
    insert into pg_temp.proof_results (test, expected, result, status)
    values ('operator: reservas de prova', 'evento e funcionário existentes',
            'sem dados para montar a prova', 'SKIP');
    return;
  end if;

  perform pg_temp.proof_expect_error(
    'operator: alterar total_cents de reserva histórica',
    '42501 (trigger de valores históricos)',
    format('update public.reservations set total_cents = total_cents + 100 where id = %L', v_hist)
  );

  perform pg_temp.proof_expect_error(
    'operator: alterar total_cents para valor fora da tabela de preços',
    '42501 (total incompatível com o evento)',
    format('update public.reservations set total_cents = total_cents + 1 where id = %L', v_manual)
  );

  perform pg_temp.proof_expect_error(
    'operator: alterar campos de origem (source) da reserva',
    '42501 (campos de origem protegidos)',
    format('update public.reservations set source = ''import'' where id = %L', v_manual)
  );

  perform pg_temp.proof_expect_error(
    'operator: alterar created_at da reserva',
    '42501 (campos de atribuição protegidos)',
    format('update public.reservations set created_at = now() - interval ''1 day'' where id = %L', v_manual)
  );

  perform pg_temp.proof_expect_rows(
    'operator: editar dado operacional da reserva (nome do hóspede)',
    '1 linha (permitido)',
    format('update public.reservations set guest_name = guest_name where id = %L', v_manual),
    1
  );

  perform pg_temp.proof_expect_rows(
    'operator: apagar reserva',
    '0 linhas (sem política de DELETE)',
    format('delete from public.reservations where id = %L', v_manual),
    0
  );

  perform pg_temp.proof_expect_rows(
    'operator: editar valor de pagamento',
    '0 linhas (sem política de UPDATE em payments)',
    'update public.payments set amount_cents = amount_cents + 1 where amount_cents > 0',
    0
  );

  perform pg_temp.proof_expect_error(
    'operator: criar evento',
    '42501 (escrita de eventos é admin)',
    'insert into public.events (slug, name, event_date, adult_price_cents, child_price_cents)
     values (''proof-evil'', ''Proof'', ''2027-01-01'', 1, 1)'
  );

  perform pg_temp.proof_expect_error(
    'operator: alterar preço de evento',
    '0 linhas ou 42501 (escrita de eventos é admin)',
    'update public.events set adult_price_cents = adult_price_cents'
  );

  perform pg_temp.proof_expect_error(
    'operator: alterar auditoria',
    '42501 (audit_logs é append-only)',
    'update public.audit_logs set action = ''adulterado'' where false'
  );

  perform pg_temp.proof_expect_error(
    'operator: apagar auditoria',
    '42501 (sem privilégio de DELETE)',
    'delete from public.audit_logs where false'
  );

  perform pg_temp.proof_expect_error(
    'operator: truncate na auditoria',
    '42501 (sem privilégio de TRUNCATE)',
    'truncate public.audit_logs'
  );

  perform pg_temp.proof_expect_error(
    'operator: gravar auditoria em nome de outro usuário',
    '42501 (RLS exige actor_user_id = auth.uid())',
    'insert into public.audit_logs (entity_type, entity_id, action, actor_user_id)
     values (''proof'', ''proof'', ''proof_check'', ''00000000-0000-4000-8000-00000000beef'')'
  );

  perform pg_temp.proof_expect_rows(
    'operator: gravar auditoria com o próprio auth.uid()',
    '1 linha (permitido)',
    'insert into public.audit_logs (entity_type, entity_id, action, actor_user_id)
     values (''proof'', ''proof'', ''proof_check'', auth.uid()::text)',
    1
  );

  perform pg_temp.proof_expect_error(
    'operator: alterar papel em user_roles',
    '42501 (sem privilégio de UPDATE)',
    'update public.user_roles set role = ''admin'''
  );
end;
$$;

-- ===========================================================================
-- 2) ANON (chave pública, sem sessão)
-- ===========================================================================
reset role;
set local role anon;

do $$
begin
  perform pg_temp.proof_expect_error(
    'anon: ler reservas',
    '42501 (sem privilégio/RLS)',
    'select 1 from public.reservations limit 1'
  );

  perform pg_temp.proof_expect_error(
    'anon: ler auditoria',
    '42501 (sem privilégio/RLS)',
    'select 1 from public.audit_logs limit 1'
  );

  perform pg_temp.proof_expect_error(
    'anon: executar importação',
    '42501 (EXECUTE só para authenticated)',
    'select public.import_reservations_batch(
       null, ''proof.xlsx'', ''[]''::jsonb, 0, 0, ''[]''::jsonb, null, null, null, null)'
  );

  perform pg_temp.proof_expect_ok(
    'anon: consumir rate limit (necessário no login pré-auth)',
    'sem erro',
    'select public.consume_rate_limit(''proof'', ''proof_rate_limit_key_0001'', 5, 60)'
  );
end;
$$;

-- ===========================================================================
-- 3) ADMIN (primeira conta com papel admin, se existir)
-- ===========================================================================
reset role;

select set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', coalesce((select value from pg_temp.proof_ctx where key = 'admin'), '00000000-0000-4000-8000-00000000ad02'),
    'role', 'authenticated',
    'aud', 'authenticated'
  )::text,
  true
);

set local role authenticated;

do $$
declare
  v_hist uuid := (select value::uuid from pg_temp.proof_ctx where key = 'historical');
  v_admin text := (select value from pg_temp.proof_ctx where key = 'admin');
begin
  if v_admin is null then
    insert into pg_temp.proof_results (test, expected, result, status)
    values ('admin: provas positivas', 'conta com papel admin em user_roles',
            'nenhum admin encontrado', 'SKIP');
    return;
  end if;

  perform pg_temp.proof_expect_rows(
    'admin: alterar preço de evento',
    '1 linha (permitido)',
    'update public.events set adult_price_cents = adult_price_cents',
    1
  );

  perform pg_temp.proof_expect_rows(
    'admin: alterar total de reserva histórica',
    '1 linha (permitido)',
    format('update public.reservations set total_cents = total_cents + 1 where id = %L', v_hist),
    1
  );

  perform pg_temp.proof_expect_error(
    'admin: alterar auditoria (sempre proibido)',
    '42501 (append-only mesmo para admin)',
    'update public.audit_logs set action = ''adulterado'' where false'
  );
end;
$$;

-- ===========================================================================
-- Resultado
-- ===========================================================================
reset role;

select
  test,
  expected,
  result,
  status
from pg_temp.proof_results
order by id;

rollback;
