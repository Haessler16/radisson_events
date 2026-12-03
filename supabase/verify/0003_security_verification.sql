-- ============================================================================
-- Radisson Eventos — Verificação da migration 0003 (SOMENTE LEITURA)
--
-- Este script NÃO altera nada. Pode ser executado no SQL Editor do Supabase
-- (staging ou produção) quantas vezes forem necessárias.
--
-- Como ler o resultado:
--   status = 'PASS'  -> a garantia está aplicada.
--   status = 'FAIL'  -> a migration não está completa; NÃO libere o app.
--   status = 'INFO'  -> dado operacional (não bloqueia).
--
-- Uma única consulta: o SQL Editor mostra a tabela inteira de uma vez.
-- ============================================================================

with expected_policies (tablename, policyname, cmd) as (
  values
    ('events', 'events_select_authenticated', 'SELECT'),
    ('events', 'events_insert_admin', 'INSERT'),
    ('events', 'events_update_admin', 'UPDATE'),
    ('events', 'events_delete_admin', 'DELETE'),
    ('employees', 'employees_select_authenticated', 'SELECT'),
    ('employees', 'employees_insert_admin', 'INSERT'),
    ('employees', 'employees_update_admin', 'UPDATE'),
    ('employees', 'employees_delete_admin', 'DELETE'),
    ('reservations', 'reservations_select_authenticated', 'SELECT'),
    ('reservations', 'reservations_insert_authenticated', 'INSERT'),
    ('reservations', 'reservations_update_authenticated', 'UPDATE'),
    ('reservation_guests', 'reservation_guests_select_authenticated', 'SELECT'),
    ('reservation_guests', 'reservation_guests_insert_authenticated', 'INSERT'),
    ('reservation_guests', 'reservation_guests_update_authenticated', 'UPDATE'),
    ('reservation_guests', 'reservation_guests_delete_authenticated', 'DELETE'),
    ('payments', 'payments_select_authenticated', 'SELECT'),
    ('payments', 'payments_insert_authenticated', 'INSERT'),
    ('payments', 'payments_delete_authenticated', 'DELETE'),
    ('info_blocks', 'info_blocks_select_authenticated', 'SELECT'),
    ('info_blocks', 'info_blocks_insert_admin', 'INSERT'),
    ('info_blocks', 'info_blocks_update_admin', 'UPDATE'),
    ('info_blocks', 'info_blocks_delete_admin', 'DELETE'),
    ('audit_logs', 'audit_logs_select_authenticated', 'SELECT'),
    ('audit_logs', 'audit_logs_insert_authenticated', 'INSERT'),
    ('import_batches', 'import_batches_select_authenticated', 'SELECT'),
    ('app_settings', 'app_settings_select_admin', 'SELECT'),
    ('app_settings', 'app_settings_insert_admin', 'INSERT'),
    ('app_settings', 'app_settings_update_admin', 'UPDATE'),
    ('app_settings', 'app_settings_delete_admin', 'DELETE'),
    ('user_roles', 'user_roles_select_own', 'SELECT')
),
protected_tables (name) as (
  values
    ('events'), ('employees'), ('reservations'), ('reservation_guests'),
    ('payments'), ('info_blocks'), ('audit_logs'), ('import_batches'),
    ('app_settings'), ('user_roles'), ('rate_limit_counters')
)
-- ---------------------------------------------------------------------------
-- Papéis
-- ---------------------------------------------------------------------------
select 'ROL-01' as id, 'roles' as area,
       'Tabela public.user_roles existe' as check_name,
       'tabela presente' as expected,
       coalesce(to_regclass('public.user_roles')::text, '(ausente)') as actual,
       case when to_regclass('public.user_roles') is not null then 'PASS' else 'FAIL' end as status
union all
select 'ROL-02', 'roles', 'RLS habilitada em public.user_roles', 'relrowsecurity = true',
       coalesce((select c.relrowsecurity::text from pg_class c
                  join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' and c.relname = 'user_roles'), '(tabela ausente)'),
       case when coalesce((select c.relrowsecurity from pg_class c
                            join pg_namespace n on n.oid = c.relnamespace
                           where n.nspname = 'public' and c.relname = 'user_roles'), false)
            then 'PASS' else 'FAIL' end
union all
select 'ROL-03', 'roles', 'Política user_roles_select_own (leitura apenas do próprio papel)',
       'SELECT, role=authenticated, using user_id = auth.uid()',
       coalesce((select p.cmd || ' / ' || array_to_string(p.roles, ',') || ' / ' || coalesce(p.qual, '(sem qual)')
                   from pg_policies p
                  where p.schemaname = 'public' and p.tablename = 'user_roles'
                    and p.policyname = 'user_roles_select_own'), '(ausente)'),
       case when exists (select 1 from pg_policies p
                          where p.schemaname = 'public' and p.tablename = 'user_roles'
                            and p.policyname = 'user_roles_select_own' and p.cmd = 'SELECT'
                            and 'authenticated' = any(p.roles)
                            and p.qual ilike '%auth.uid()%')
            then 'PASS' else 'FAIL' end
union all
select 'ROL-04', 'roles', 'public.is_admin() é SECURITY DEFINER com search_path fixo',
       'prosecdef = true e search_path = public, pg_temp',
       coalesce((select 'prosecdef=' || p.prosecdef::text || ' search_path=' ||
                        coalesce(array_to_string(p.proconfig, ' '), '(não definido)')
                   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'is_admin'), '(ausente)'),
       case when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                          where n.nspname = 'public' and p.proname = 'is_admin'
                            and p.prosecdef
                            and coalesce(p.proconfig::text, '') like '%search_path=public, pg_temp%')
            then 'PASS' else 'FAIL' end
union all
select 'ROL-05', 'roles', 'anon não tem privilégio algum em user_roles', '0 privilégios',
       coalesce((select count(*)::text from information_schema.role_table_grants g
                  where g.table_schema = 'public' and g.table_name = 'user_roles'
                    and g.grantee = 'anon'), '0'),
       case when coalesce((select count(*) from information_schema.role_table_grants g
                            where g.table_schema = 'public' and g.table_name = 'user_roles'
                              and g.grantee = 'anon'), 0) = 0
            then 'PASS' else 'FAIL' end
union all
select 'ROL-06', 'roles', 'authenticated não escreve em user_roles (papel só por SQL/painel)',
       '0 privilégios de INSERT/UPDATE/DELETE',
       coalesce((select string_agg(g.privilege_type, ', ') from information_schema.role_table_grants g
                  where g.table_schema = 'public' and g.table_name = 'user_roles'
                    and g.grantee = 'authenticated'
                    and g.privilege_type in ('INSERT', 'UPDATE', 'DELETE')), '(nenhum)'),
       case when coalesce((select count(*) from information_schema.role_table_grants g
                            where g.table_schema = 'public' and g.table_name = 'user_roles'
                              and g.grantee = 'authenticated'
                              and g.privilege_type in ('INSERT', 'UPDATE', 'DELETE')), 0) = 0
            then 'PASS' else 'FAIL' end
union all
select 'ROL-07', 'roles', 'CHECK de valores permitidos em user_roles.role', 'role in (admin, operator)',
       coalesce((select pg_get_constraintdef(c.oid) from pg_constraint c
                  join pg_class t on t.oid = c.conrelid
                  join pg_namespace n on n.oid = t.relnamespace
                 where n.nspname = 'public' and t.relname = 'user_roles' and c.contype = 'c'
                   and pg_get_constraintdef(c.oid) ilike '%operator%'), '(ausente)'),
       case when exists (select 1 from pg_constraint c
                          join pg_class t on t.oid = c.conrelid
                          join pg_namespace n on n.oid = t.relnamespace
                         where n.nspname = 'public' and t.relname = 'user_roles' and c.contype = 'c'
                           and pg_get_constraintdef(c.oid) ilike '%operator%')
            then 'PASS' else 'FAIL' end
union all
select 'ROL-08', 'roles', 'Contas do Auth sem linha em user_roles (= operator por padrão)',
       'informativo: operadores sem papel explícito',
       case when to_regclass('auth.users') is null then '(auth.users inacessível)'
            when (select count(*)::text from auth.users u
                  where not exists (select 1 from public.user_roles r where r.user_id = u.id)) is null
            then '(não conforme)'
            else (select count(*)::text from auth.users u
                    where not exists (select 1 from public.user_roles r where r.user_id = u.id))
       end as actual,
       'INFO'
union all
select 'ROL-09', 'roles', 'Papéis atribuídos', 'informativo',
       coalesce((select count(*)::text || ' admin / ' || (select count(*) from public.user_roles where role = 'operator')::text || ' operator'
                   from public.user_roles where role = 'admin'), '(tabela ausente)'),
       'INFO'
-- ---------------------------------------------------------------------------
-- RLS por tabela
-- ---------------------------------------------------------------------------
union all
select 'RLS-' || t.name, 'rls', 'RLS habilitada em public.' || t.name, 'relrowsecurity = true',
       coalesce((select c.relrowsecurity::text from pg_class c
                  join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' and c.relname = t.name), '(tabela ausente)'),
       case when coalesce((select c.relrowsecurity from pg_class c
                            join pg_namespace n on n.oid = c.relnamespace
                           where n.nspname = 'public' and c.relname = t.name), false)
            then 'PASS' else 'FAIL' end
from protected_tables t
union all
select 'RLS-GRANT-ANON', 'rls', 'anon sem privilégios nas tabelas privadas', '0 privilégios',
       coalesce((select count(*)::text from information_schema.role_table_grants g
                  where g.table_schema = 'public' and g.grantee = 'anon'
                    and g.table_name in ('events', 'employees', 'reservations', 'reservation_guests',
                                         'payments', 'info_blocks', 'audit_logs', 'import_batches',
                                         'app_settings', 'user_roles', 'rate_limit_counters')), '0'),
       case when coalesce((select count(*) from information_schema.role_table_grants g
                            where g.table_schema = 'public' and g.grantee = 'anon'
                              and g.table_name in ('events', 'employees', 'reservations', 'reservation_guests',
                                                   'payments', 'info_blocks', 'audit_logs', 'import_batches',
                                                   'app_settings', 'user_roles', 'rate_limit_counters')), 0) = 0
            then 'PASS' else 'FAIL' end
-- ---------------------------------------------------------------------------
-- Matriz de políticas (cada política esperada da 0003)
-- ---------------------------------------------------------------------------
union all
select 'POL-' || e.policyname, 'policies',
       'Política ' || e.policyname || ' em ' || e.tablename,
       'existe, cmd=' || e.cmd || ', role=authenticated',
       coalesce(p.cmd || ' / ' || array_to_string(p.roles, ','), '(ausente)'),
       case when p.policyname is null then 'FAIL'
            when p.cmd <> e.cmd then 'FAIL'
            when not ('authenticated' = any(p.roles)) then 'FAIL'
            else 'PASS' end
from expected_policies e
left join pg_policies p
       on p.schemaname = 'public' and p.tablename = e.tablename and p.policyname = e.policyname
union all
select 'POL-LEGACY', 'policies', 'Políticas globais de 0001 removidas',
       '0 políticas authenticated_access_*',
       coalesce((select count(*)::text from pg_policies p
                  where p.schemaname = 'public' and p.policyname like 'authenticated_access_%'), '0'),
       case when coalesce((select count(*) from pg_policies p
                            where p.schemaname = 'public' and p.policyname like 'authenticated_access_%'), 0) = 0
            then 'PASS' else 'FAIL' end
union all
select 'POL-EXTRA', 'policies', 'Nenhuma política inesperada nas tabelas protegidas',
       '0 políticas fora da matriz',
       coalesce((select string_agg(p.tablename || '.' || p.policyname, ', ') from pg_policies p
                  where p.schemaname = 'public'
                    and p.tablename in ('events', 'employees', 'reservations', 'reservation_guests',
                                        'payments', 'info_blocks', 'audit_logs', 'import_batches',
                                        'app_settings', 'user_roles')
                    and not exists (select 1 from expected_policies e
                                     where e.tablename = p.tablename and e.policyname = p.policyname)),
                '(nenhuma)'),
       case when coalesce((select count(*) from pg_policies p
                            where p.schemaname = 'public'
                              and p.tablename in ('events', 'employees', 'reservations', 'reservation_guests',
                                                  'payments', 'info_blocks', 'audit_logs', 'import_batches',
                                                  'app_settings', 'user_roles')
                              and not exists (select 1 from expected_policies e
                                               where e.tablename = p.tablename and e.policyname = p.policyname)), 0) = 0
            then 'PASS' else 'FAIL' end
-- ---------------------------------------------------------------------------
-- Auditoria append-only
-- ---------------------------------------------------------------------------
union all
select 'AUD-01', 'audit', 'Trigger audit_logs_no_update protege UPDATE',
       'BEFORE UPDATE ... FOR EACH ROW',
       coalesce((select pg_get_triggerdef(t.oid) from pg_trigger t
                  join pg_class c on c.oid = t.tgrelid
                  join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' and c.relname = 'audit_logs'
                   and t.tgname = 'audit_logs_no_update'), '(ausente)'),
       case when exists (select 1 from pg_trigger t
                          join pg_class c on c.oid = t.tgrelid
                          join pg_namespace n on n.oid = c.relnamespace
                         where n.nspname = 'public' and c.relname = 'audit_logs'
                           and t.tgname = 'audit_logs_no_update'
                           and pg_get_triggerdef(t.oid) ilike '%BEFORE UPDATE%'
                           and t.tgenabled <> 'D')
            then 'PASS' else 'FAIL' end
union all
select 'AUD-02', 'audit', 'Trigger audit_logs_no_truncate protege TRUNCATE',
       'BEFORE TRUNCATE ... FOR EACH STATEMENT',
       coalesce((select pg_get_triggerdef(t.oid) from pg_trigger t
                  join pg_class c on c.oid = t.tgrelid
                  join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' and c.relname = 'audit_logs'
                   and t.tgname = 'audit_logs_no_truncate'), '(ausente)'),
       case when exists (select 1 from pg_trigger t
                          join pg_class c on c.oid = t.tgrelid
                          join pg_namespace n on n.oid = c.relnamespace
                         where n.nspname = 'public' and c.relname = 'audit_logs'
                           and t.tgname = 'audit_logs_no_truncate'
                           and pg_get_triggerdef(t.oid) ilike '%BEFORE TRUNCATE%'
                           and t.tgenabled <> 'D')
            then 'PASS' else 'FAIL' end
union all
select 'AUD-03', 'audit', 'authenticated sem UPDATE/DELETE em audit_logs', '0 privilégios',
       coalesce((select string_agg(g.privilege_type, ', ') from information_schema.role_table_grants g
                  where g.table_schema = 'public' and g.table_name = 'audit_logs'
                    and g.grantee = 'authenticated'
                    and g.privilege_type in ('UPDATE', 'DELETE')), '(nenhum)'),
       case when coalesce((select count(*) from information_schema.role_table_grants g
                            where g.table_schema = 'public' and g.table_name = 'audit_logs'
                              and g.grantee = 'authenticated'
                              and g.privilege_type in ('UPDATE', 'DELETE')), 0) = 0
            then 'PASS' else 'FAIL' end
union all
select 'AUD-04', 'audit', 'Política de INSERT de auditoria amarra o autor ao auth.uid()',
       'with check (actor_user_id is null or actor_user_id = auth.uid()::text)',
       coalesce((select p.with_check from pg_policies p
                  where p.schemaname = 'public' and p.tablename = 'audit_logs'
                    and p.policyname = 'audit_logs_insert_authenticated'), '(ausente)'),
       case when exists (select 1 from pg_policies p
                          where p.schemaname = 'public' and p.tablename = 'audit_logs'
                            and p.policyname = 'audit_logs_insert_authenticated'
                            and p.cmd = 'INSERT' and p.with_check ilike '%auth.uid()%')
            then 'PASS' else 'FAIL' end
union all
select 'AUD-05', 'audit', 'Nenhuma política de UPDATE/DELETE em audit_logs', '0 políticas',
       coalesce((select count(*)::text from pg_policies p
                  where p.schemaname = 'public' and p.tablename = 'audit_logs'
                    and p.cmd in ('UPDATE', 'DELETE', 'ALL')), '0'),
       case when coalesce((select count(*) from pg_policies p
                            where p.schemaname = 'public' and p.tablename = 'audit_logs'
                              and p.cmd in ('UPDATE', 'DELETE', 'ALL')), 0) = 0
            then 'PASS' else 'FAIL' end
union all
select 'AUD-06', 'audit', 'Colunas de rastreio da auditoria', 'actor_user_id e request_id presentes',
       coalesce((select string_agg(column_name, ', ' order by column_name)
                   from information_schema.columns
                  where table_schema = 'public' and table_name = 'audit_logs'
                    and column_name in ('actor_user_id', 'request_id')), '(nenhuma)'),
       case when (select count(*) from information_schema.columns
                   where table_schema = 'public' and table_name = 'audit_logs'
                     and column_name in ('actor_user_id', 'request_id')) = 2
            then 'PASS' else 'FAIL' end
-- ---------------------------------------------------------------------------
-- Reservas e pagamentos (operator sem mudanças financeiras)
-- ---------------------------------------------------------------------------
union all
select 'FIN-01', 'finance', 'Trigger payments_no_financial_change existe',
       'BEFORE UPDATE ... FOR EACH ROW',
       coalesce((select pg_get_triggerdef(t.oid) from pg_trigger t
                  join pg_class c on c.oid = t.tgrelid
                  join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' and c.relname = 'payments'
                   and t.tgname = 'payments_no_financial_change'), '(ausente)'),
       case when exists (select 1 from pg_trigger t
                          join pg_class c on c.oid = t.tgrelid
                          join pg_namespace n on n.oid = c.relnamespace
                         where n.nspname = 'public' and c.relname = 'payments'
                           and t.tgname = 'payments_no_financial_change'
                           and pg_get_triggerdef(t.oid) ilike '%BEFORE UPDATE%'
                           and t.tgenabled <> 'D')
            then 'PASS' else 'FAIL' end
union all
select 'FIN-02', 'finance', 'Pagamentos não têm política de UPDATE (lançamento imutável)',
       '0 políticas de UPDATE',
       coalesce((select count(*)::text from pg_policies p
                  where p.schemaname = 'public' and p.tablename = 'payments'
                    and p.cmd in ('UPDATE', 'ALL')), '0'),
       case when coalesce((select count(*) from pg_policies p
                            where p.schemaname = 'public' and p.tablename = 'payments'
                              and p.cmd in ('UPDATE', 'ALL')), 0) = 0
            then 'PASS' else 'FAIL' end
union all
select 'FIN-03', 'finance', 'Trigger reservations_protect_columns existe',
       'BEFORE UPDATE ... FOR EACH ROW',
       coalesce((select pg_get_triggerdef(t.oid) from pg_trigger t
                  join pg_class c on c.oid = t.tgrelid
                  join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' and c.relname = 'reservations'
                   and t.tgname = 'reservations_protect_columns'), '(ausente)'),
       case when exists (select 1 from pg_trigger t
                          join pg_class c on c.oid = t.tgrelid
                          join pg_namespace n on n.oid = c.relnamespace
                         where n.nspname = 'public' and c.relname = 'reservations'
                           and t.tgname = 'reservations_protect_columns'
                           and pg_get_triggerdef(t.oid) ilike '%BEFORE UPDATE%'
                           and t.tgenabled <> 'D')
            then 'PASS' else 'FAIL' end
union all
select 'FIN-04', 'finance', 'Trigger de reservas ignora operador para valores históricos',
       'função contém is_historical e is_admin()',
       coalesce((select 'is_historical=' || (pg_get_functiondef(p.oid) ilike '%is_historical%')::text ||
                        ', is_admin=' || (pg_get_functiondef(p.oid) ilike '%is_admin()%')::text
                   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'reservations_protect_columns'), '(ausente)'),
       case when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                          where n.nspname = 'public' and p.proname = 'reservations_protect_columns'
                            and pg_get_functiondef(p.oid) ilike '%is_historical%'
                            and pg_get_functiondef(p.oid) ilike '%is_admin()%')
            then 'PASS' else 'FAIL' end
union all
select 'FIN-05', 'finance', 'Total de reserva validado contra a tabela de preços do evento',
       'função usa adult_price_cents e child_price_cents',
       coalesce((select 'adult=' || (pg_get_functiondef(p.oid) ilike '%adult_price_cents%')::text ||
                        ', child=' || (pg_get_functiondef(p.oid) ilike '%child_price_cents%')::text
                   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'reservations_protect_columns'), '(ausente)'),
       case when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                          where n.nspname = 'public' and p.proname = 'reservations_protect_columns'
                            and pg_get_functiondef(p.oid) ilike '%adult_price_cents%'
                            and pg_get_functiondef(p.oid) ilike '%child_price_cents%')
            then 'PASS' else 'FAIL' end
union all
select 'FIN-06', 'finance', 'Reservas não podem ser apagadas pelo cliente', '0 políticas de DELETE',
       coalesce((select count(*)::text from pg_policies p
                  where p.schemaname = 'public' and p.tablename = 'reservations'
                    and p.cmd in ('DELETE', 'ALL')), '0'),
       case when coalesce((select count(*) from pg_policies p
                            where p.schemaname = 'public' and p.tablename = 'reservations'
                              and p.cmd in ('DELETE', 'ALL')), 0) = 0
            then 'PASS' else 'FAIL' end
-- ---------------------------------------------------------------------------
-- Rate limit distribuído
-- ---------------------------------------------------------------------------
union all
select 'FUN-01', 'functions', 'public.consume_rate_limit é SECURITY DEFINER com search_path fixo',
       'prosecdef = true e search_path definido',
       coalesce((select 'prosecdef=' || p.prosecdef::text || ' search_path=' ||
                        coalesce(array_to_string(p.proconfig, ' '), '(não definido)')
                   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'consume_rate_limit' and p.pronargs = 4), '(ausente)'),
       case when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                          where n.nspname = 'public' and p.proname = 'consume_rate_limit' and p.pronargs = 4
                            and p.prosecdef
                            and coalesce(p.proconfig::text, '') like '%search_path=public, pg_temp%')
            then 'PASS' else 'FAIL' end
union all
select 'FUN-02', 'functions', 'anon pode consumir o rate limit (necessário no login pré-auth)',
       'EXECUTE para anon = true',
       coalesce((select has_function_privilege('anon', p.oid, 'EXECUTE')::text
                   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'consume_rate_limit' and p.pronargs = 4), '(ausente)'),
       case when coalesce((select has_function_privilege('anon', p.oid, 'EXECUTE')
                             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                            where n.nspname = 'public' and p.proname = 'consume_rate_limit' and p.pronargs = 4), false)
            then 'PASS' else 'FAIL' end
union all
select 'FUN-03', 'functions', 'rate_limit_counters fechado para clientes', 'RLS ativa e 0 privilégios para anon/authenticated',
       coalesce((select 'rls=' || c.relrowsecurity::text
                   from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = 'rate_limit_counters'), '(ausente)'),
       case when coalesce((select c.relrowsecurity from pg_class c
                            join pg_namespace n on n.oid = c.relnamespace
                           where n.nspname = 'public' and c.relname = 'rate_limit_counters'), false)
             and coalesce((select count(*) from information_schema.role_table_grants g
                            where g.table_schema = 'public' and g.table_name = 'rate_limit_counters'
                              and g.grantee in ('anon', 'authenticated')), 0) = 0
            then 'PASS' else 'FAIL' end
-- ---------------------------------------------------------------------------
-- Importação atômica e idempotente
-- ---------------------------------------------------------------------------
union all
select 'IMP-01', 'import', 'public.import_reservations_batch existe como SECURITY DEFINER com search_path e 10 parâmetros',
       'SECURITY DEFINER, search_path=public,pg_temp, pronargs=10',
       coalesce((select 'pronargs=' || p.pronargs::text || ' prosecdef=' || p.prosecdef::text ||
                        ' search_path=' || coalesce(array_to_string(p.proconfig, ' '), '(não definido)')
                   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'import_reservations_batch'), '(ausente)'),
       case when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                          where n.nspname = 'public' and p.proname = 'import_reservations_batch'
                            and p.pronargs = 10 and p.prosecdef
                            and coalesce(p.proconfig::text, '') like '%search_path=public, pg_temp%')
            then 'PASS' else 'FAIL' end
union all
select 'IMP-02', 'import', 'Importação executável por authenticated e negada a anon',
       'authenticated = true, anon = false',
       coalesce((select 'authenticated=' || has_function_privilege('authenticated', p.oid, 'EXECUTE')::text ||
                        ', anon=' || has_function_privilege('anon', p.oid, 'EXECUTE')::text
                   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'import_reservations_batch' and p.pronargs = 10), '(ausente)'),
       case when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                          where n.nspname = 'public' and p.proname = 'import_reservations_batch' and p.pronargs = 10
                            and has_function_privilege('authenticated', p.oid, 'EXECUTE')
                            and not has_function_privilege('anon', p.oid, 'EXECUTE'))
            then 'PASS' else 'FAIL' end
union all
select 'IMP-03', 'import', 'Chave de idempotência da importação', 'coluna idempotency_key + índice único parcial',
       coalesce((select 'coluna=' || (count(*) > 0)::text
                   from information_schema.columns
                  where table_schema = 'public' and table_name = 'import_batches'
                    and column_name = 'idempotency_key'), '(tabela ausente)'),
       case when exists (select 1 from information_schema.columns
                          where table_schema = 'public' and table_name = 'import_batches'
                            and column_name = 'idempotency_key')
             and exists (select 1 from pg_indexes
                          where schemaname = 'public' and tablename = 'import_batches'
                            and indexname = 'import_batches_idempotency_key_unique')
            then 'PASS' else 'FAIL' end
union all
select 'IMP-04', 'import', 'import_batches só é escrita pela função definer',
       '0 privilégios de escrita para authenticated',
       coalesce((select string_agg(g.privilege_type, ', ') from information_schema.role_table_grants g
                  where g.table_schema = 'public' and g.table_name = 'import_batches'
                    and g.grantee = 'authenticated'
                    and g.privilege_type in ('INSERT', 'UPDATE', 'DELETE')), '(nenhum)'),
       case when coalesce((select count(*) from information_schema.role_table_grants g
                            where g.table_schema = 'public' and g.table_name = 'import_batches'
                              and g.grantee = 'authenticated'
                              and g.privilege_type in ('INSERT', 'UPDATE', 'DELETE')), 0) = 0
            then 'PASS' else 'FAIL' end
order by area, id;
