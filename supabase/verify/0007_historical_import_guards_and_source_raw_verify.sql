-- ============================================================================
-- Radisson Eventos — Verificação da migration 0007 (SOMENTE LEITURA)
--   source_raw, guardas de importação histórica e snapshots somente-leitura
--
-- Rode imediatamente após aplicar a 0007 (depois de 0005/0006).
-- status = PASS -> garantia aplicada; FAIL -> migration incompleta.
-- ============================================================================

with checks as (
  -- -------------------------------------------------------------------------
  -- Proveniência
  -- -------------------------------------------------------------------------
  select 'SRC-01' as id, 'reservations' as area,
         'Coluna source_raw existe e é jsonb' as check_name,
         'jsonb' as expected,
         coalesce((select data_type from information_schema.columns
                    where table_schema = 'public' and table_name = 'reservations'
                      and column_name = 'source_raw'), '(ausente)') as actual,
         case when exists (select 1 from information_schema.columns
                            where table_schema = 'public' and table_name = 'reservations'
                              and column_name = 'source_raw' and data_type = 'jsonb')
              then 'PASS' else 'FAIL' end as status
  union all
  -- -------------------------------------------------------------------------
  -- RPC de importação
  -- -------------------------------------------------------------------------
  select 'IMP-01', 'functions', 'RPC import_reservations_batch tem 11 argumentos',
         '11 argumentos (inclui p_is_historical)',
         coalesce((select p.pronargs::text from pg_proc p
                    join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname = 'public' and p.proname = 'import_reservations_batch'), '(ausente)'),
         case when exists (select 1 from pg_proc p
                            join pg_namespace n on n.oid = p.pronamespace
                           where n.nspname = 'public' and p.proname = 'import_reservations_batch'
                             and p.pronargs = 11)
              then 'PASS' else 'FAIL' end
  union all
  select 'IMP-02', 'functions', 'RPC de importação valida status histórico',
         'corpo contém p_is_historical e v_event_status',
         case when exists (
                select 1 from pg_proc p
                join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname = 'import_reservations_batch'
                  and pg_get_functiondef(p.oid) ilike '%p_is_historical%'
                  and pg_get_functiondef(p.oid) ilike '%v_event_status%'
              ) then 'encontrado' else '(não encontrado)' end,
         case when exists (
                select 1 from pg_proc p
                join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname = 'import_reservations_batch'
                  and pg_get_functiondef(p.oid) ilike '%p_is_historical%'
                  and pg_get_functiondef(p.oid) ilike '%v_event_status%'
              ) then 'PASS' else 'FAIL' end
  union all
  select 'IMP-03', 'functions', 'RPC de importação compara pago null-safe',
         'corpo contém "is distinct from v_paid"',
         case when exists (
                select 1 from pg_proc p
                join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname = 'import_reservations_batch'
                  and pg_get_functiondef(p.oid) ilike '%is distinct from v_paid%'
              ) then 'encontrado' else '(não encontrado)' end,
         case when exists (
                select 1 from pg_proc p
                join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname = 'import_reservations_batch'
                  and pg_get_functiondef(p.oid) ilike '%is distinct from v_paid%'
              ) then 'PASS' else 'FAIL' end
  union all
  select 'IMP-04', 'grants', 'authenticated pode executar a importação',
         'EXECUTE',
         has_function_privilege(
           'authenticated',
           'public.import_reservations_batch(uuid,text,jsonb,integer,integer,jsonb,uuid,text,uuid,text,boolean)',
           'EXECUTE')::text,
         case when has_function_privilege(
                     'authenticated',
                     'public.import_reservations_batch(uuid,text,jsonb,integer,integer,jsonb,uuid,text,uuid,text,boolean)',
                     'EXECUTE')
              then 'PASS' else 'FAIL' end
  union all
  -- -------------------------------------------------------------------------
  -- Captura de snapshots
  -- -------------------------------------------------------------------------
  select 'SNAP-01', 'functions', 'RPC capture_event_metric_snapshots existe',
         'função presente',
         coalesce(to_regprocedure('public.capture_event_metric_snapshots(date,jsonb)')::text, '(ausente)'),
         case when to_regprocedure('public.capture_event_metric_snapshots(date,jsonb)') is not null
              then 'PASS' else 'FAIL' end
  union all
  select 'SNAP-02', 'functions', 'Captura executa somente como service_role',
         'authenticated NÃO executa; service_role executa',
         'authenticated=' || has_function_privilege(
             'authenticated',
             'public.capture_event_metric_snapshots(date,jsonb)',
             'EXECUTE')::text
           || ', service_role=' || has_function_privilege(
             'service_role',
             'public.capture_event_metric_snapshots(date,jsonb)',
             'EXECUTE')::text,
         case when not has_function_privilege(
                       'authenticated',
                       'public.capture_event_metric_snapshots(date,jsonb)',
                       'EXECUTE')
                   and has_function_privilege(
                       'service_role',
                       'public.capture_event_metric_snapshots(date,jsonb)',
                       'EXECUTE')
              then 'PASS' else 'FAIL' end
  union all
  -- -------------------------------------------------------------------------
  -- RLS / policies
  -- -------------------------------------------------------------------------
  select 'POL-01', 'policies', 'Snapshots somente SELECT para authenticated',
         '0 políticas INSERT/UPDATE/DELETE/ALL',
         coalesce((select string_agg(policyname, ', ')
                     from pg_policies
                    where schemaname = 'public' and tablename = 'event_metric_snapshots'
                      and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')), '(nenhuma)'),
         case when not exists (select 1 from pg_policies
                                where schemaname = 'public' and tablename = 'event_metric_snapshots'
                                  and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL'))
              then 'PASS' else 'FAIL' end
  union all
  select 'POL-02', 'policies', 'Legado financeiro somente SELECT para authenticated',
         '0 políticas INSERT/UPDATE/DELETE/ALL',
         coalesce((select string_agg(policyname, ', ')
                     from pg_policies
                    where schemaname = 'public' and tablename = 'reservation_legacy_financials'
                      and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')), '(nenhuma)'),
         case when not exists (select 1 from pg_policies
                                where schemaname = 'public' and tablename = 'reservation_legacy_financials'
                                  and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL'))
              then 'PASS' else 'FAIL' end
  union all
  -- -------------------------------------------------------------------------
  -- Grants
  -- -------------------------------------------------------------------------
  select 'GRT-01', 'grants', 'authenticated não escreve em snapshots',
         'SELECT permitido; INSERT/UPDATE/DELETE negados',
         'select=' || has_table_privilege('authenticated', 'public.event_metric_snapshots', 'SELECT')::text
           || ', insert=' || has_table_privilege('authenticated', 'public.event_metric_snapshots', 'INSERT')::text
           || ', update=' || has_table_privilege('authenticated', 'public.event_metric_snapshots', 'UPDATE')::text
           || ', delete=' || has_table_privilege('authenticated', 'public.event_metric_snapshots', 'DELETE')::text,
         case when has_table_privilege('authenticated', 'public.event_metric_snapshots', 'SELECT')
                   and not has_table_privilege('authenticated', 'public.event_metric_snapshots', 'INSERT')
                   and not has_table_privilege('authenticated', 'public.event_metric_snapshots', 'UPDATE')
                   and not has_table_privilege('authenticated', 'public.event_metric_snapshots', 'DELETE')
              then 'PASS' else 'FAIL' end
  union all
  select 'GRT-02', 'grants', 'authenticated não escreve no legado financeiro',
         'SELECT permitido; INSERT/UPDATE/DELETE negados',
         'select=' || has_table_privilege('authenticated', 'public.reservation_legacy_financials', 'SELECT')::text
           || ', insert=' || has_table_privilege('authenticated', 'public.reservation_legacy_financials', 'INSERT')::text
           || ', update=' || has_table_privilege('authenticated', 'public.reservation_legacy_financials', 'UPDATE')::text
           || ', delete=' || has_table_privilege('authenticated', 'public.reservation_legacy_financials', 'DELETE')::text,
         case when has_table_privilege('authenticated', 'public.reservation_legacy_financials', 'SELECT')
                   and not has_table_privilege('authenticated', 'public.reservation_legacy_financials', 'INSERT')
                   and not has_table_privilege('authenticated', 'public.reservation_legacy_financials', 'UPDATE')
                   and not has_table_privilege('authenticated', 'public.reservation_legacy_financials', 'DELETE')
              then 'PASS' else 'FAIL' end
  union all
  -- -------------------------------------------------------------------------
  -- Dados operacionais (não bloqueia)
  -- -------------------------------------------------------------------------
  select 'DAT-01', 'dados', 'Reservas com source_raw',
         'informativo',
         coalesce((select count(*)::text from public.reservations where source_raw is not null), '0'),
         'INFO'
  union all
  select 'DAT-02', 'dados', 'Snapshots capturados',
         'informativo',
         coalesce((select count(*)::text from public.event_metric_snapshots), '0'),
         'INFO'
)
select id, area, check_name, expected, actual, status
from checks
order by case status when 'FAIL' then 0 when 'INFO' then 2 else 1 end, area, id;
