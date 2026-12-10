-- ============================================================================
-- Radisson Eventos — Verificação da migration 0005 (SOMENTE LEITURA)
--   event_types, edições, valores legados e snapshots de métricas
--
-- Este script NÃO altera nada. Rode no SQL Editor do Supabase (staging ou
-- produção) quantas vezes precisar, imediatamente após aplicar a 0005.
--
-- IMPORTANTE: as checagens de política/grant refletem o estado FINAL após a
-- migration 0007, que torna `reservation_legacy_financials` e
-- `event_metric_snapshots` somente-leitura para `authenticated`. Aplique
-- 0005 -> 0006 -> 0007 antes de considerar esta verificação válida.
--
-- Como ler o resultado:
--   status = 'PASS' -> a garantia está aplicada.
--   status = 'FAIL' -> a migration não está completa; NÃO libere o app.
--   status = 'INFO' -> dado operacional (não bloqueia).
--
-- Uma única consulta: o SQL Editor mostra a tabela inteira de uma vez.
-- ============================================================================

with expected_policies as (
  select * from (
    values
      ('event_types', 'authenticated_access_event_types', 'ALL'),
      ('reservation_legacy_financials', 'authenticated_read_reservation_legacy_financials', 'SELECT'),
      ('event_metric_snapshots', 'authenticated_read_event_metric_snapshots', 'SELECT')
  ) as v(tablename, policyname, cmd)
),
new_tables as (
  select * from (
    values
      ('event_types'),
      ('reservation_legacy_financials'),
      ('event_metric_snapshots')
  ) as v(name)
)
-- ---------------------------------------------------------------------------
-- Tipos de evento
-- ---------------------------------------------------------------------------
select * from (
select 'TYP-01' as id, 'event_types' as area,
       'Tabela public.event_types existe' as check_name,
       'tabela presente' as expected,
       coalesce(to_regclass('public.event_types')::text, '(ausente)') as actual,
       case when to_regclass('public.event_types') is not null then 'PASS' else 'FAIL' end as status
union all
select 'TYP-02', 'event_types', 'Colunas de event_types',
       'id, slug, name, description, active, created_at',
       coalesce((select string_agg(column_name, ', ' order by column_name)
                   from information_schema.columns
                  where table_schema = 'public' and table_name = 'event_types'
                    and column_name in ('id','slug','name','description','active','created_at')),
                '(nenhuma)'),
       case when (select count(*) from information_schema.columns
                   where table_schema = 'public' and table_name = 'event_types'
                     and column_name in ('id','slug','name','description','active','created_at')) = 6
            then 'PASS' else 'FAIL' end
union all
select 'TYP-03', 'event_types', 'Tipo Natal semeado e ativo',
       'slug=natal, name=Natal, active=true',
       coalesce((select slug || ' / ' || name || ' / active=' || active::text
                   from public.event_types where slug = 'natal'), '(ausente)'),
       case when exists (select 1 from public.event_types
                          where slug = 'natal' and name = 'Natal' and active)
            then 'PASS' else 'FAIL' end
union all
select 'TYP-04', 'event_types', 'Tipo Réveillon semeado e ativo',
       'slug=reveillon, name=Réveillon, active=true',
       coalesce((select slug || ' / ' || name || ' / active=' || active::text
                   from public.event_types where slug = 'reveillon'), '(ausente)'),
       case when exists (select 1 from public.event_types
                          where slug = 'reveillon' and name = 'Réveillon' and active)
            then 'PASS' else 'FAIL' end
union all
select 'TYP-05', 'event_types', 'slug é único',
       'constraint UNIQUE em (slug)',
       coalesce((select string_agg(pg_get_constraintdef(c.oid), ' | ')
                   from pg_constraint c
                   join pg_class t on t.oid = c.conrelid
                   join pg_namespace n on n.oid = t.relnamespace
                  where n.nspname = 'public' and t.relname = 'event_types'
                    and c.contype = 'u' and pg_get_constraintdef(c.oid) ilike '%slug%'),
                '(ausente)'),
       case when exists (select 1 from pg_constraint c
                          join pg_class t on t.oid = c.conrelid
                          join pg_namespace n on n.oid = t.relnamespace
                         where n.nspname = 'public' and t.relname = 'event_types'
                           and c.contype = 'u' and pg_get_constraintdef(c.oid) ilike '%slug%')
            then 'PASS' else 'FAIL' end
-- ---------------------------------------------------------------------------
-- Extensão de events e backfill
-- ---------------------------------------------------------------------------
union all
select 'EVT-01', 'events', 'Colunas novas de events',
       'event_type_id, edition_year, status, description',
       coalesce((select string_agg(column_name, ', ' order by column_name)
                   from information_schema.columns
                  where table_schema = 'public' and table_name = 'events'
                    and column_name in ('event_type_id','edition_year','status','description')),
                '(nenhuma)'),
       case when (select count(*) from information_schema.columns
                   where table_schema = 'public' and table_name = 'events'
                     and column_name in ('event_type_id','edition_year','status','description')) = 4
            then 'PASS' else 'FAIL' end
union all
select 'EVT-02', 'events', 'CHECK de status da edição',
       'status in (planning, open, closed, archived)',
       coalesce((select pg_get_constraintdef(c.oid) from pg_constraint c
                  join pg_class t on t.oid = c.conrelid
                  join pg_namespace n on n.oid = t.relnamespace
                 where n.nspname = 'public' and t.relname = 'events'
                   and c.conname = 'events_status_check'), '(ausente)'),
       case when exists (select 1 from pg_constraint c
                          join pg_class t on t.oid = c.conrelid
                          join pg_namespace n on n.oid = t.relnamespace
                         where n.nspname = 'public' and t.relname = 'events'
                           and c.conname = 'events_status_check'
                           and pg_get_constraintdef(c.oid) ilike '%archived%')
            then 'PASS' else 'FAIL' end
union all
select 'EVT-03', 'events', 'CHECK de edition_year',
       'events_edition_year_check presente',
       coalesce((select pg_get_constraintdef(c.oid) from pg_constraint c
                  join pg_class t on t.oid = c.conrelid
                  join pg_namespace n on n.oid = t.relnamespace
                 where n.nspname = 'public' and t.relname = 'events'
                   and c.conname = 'events_edition_year_check'), '(ausente)'),
       case when exists (select 1 from pg_constraint c
                          join pg_class t on t.oid = c.conrelid
                          join pg_namespace n on n.oid = t.relnamespace
                         where n.nspname = 'public' and t.relname = 'events'
                           and c.conname = 'events_edition_year_check')
            then 'PASS' else 'FAIL' end
union all
select 'EVT-04', 'events', 'event_date aceita nulo (edição histórica sem data confirmada)',
       'is_nullable = YES',
       coalesce((select is_nullable from information_schema.columns
                  where table_schema = 'public' and table_name = 'events' and column_name = 'event_date'),
                '(ausente)'),
       case when coalesce((select is_nullable from information_schema.columns
                            where table_schema = 'public' and table_name = 'events'
                              and column_name = 'event_date'), 'NO') = 'YES'
            then 'PASS' else 'FAIL' end
union all
select 'EVT-05', 'events', 'Chave estrangeira events.event_type_id -> event_types',
       'FK presente',
       coalesce((select c.conname from pg_constraint c
                  join pg_class t on t.oid = c.conrelid
                  join pg_namespace n on n.oid = t.relnamespace
                 where n.nspname = 'public' and t.relname = 'events'
                   and c.contype = 'f' and c.confrelid = to_regclass('public.event_types')
                 limit 1), '(ausente)'),
       case when exists (select 1 from pg_constraint c
                          join pg_class t on t.oid = c.conrelid
                          join pg_namespace n on n.oid = t.relnamespace
                         where n.nspname = 'public' and t.relname = 'events'
                           and c.contype = 'f' and c.confrelid = to_regclass('public.event_types'))
            then 'PASS' else 'FAIL' end
union all
select 'EVT-06', 'events', 'Toda edição tem tipo de evento',
       '0 linhas com event_type_id nulo',
       coalesce((select count(*)::text from public.events where event_type_id is null), '0'),
       case when coalesce((select count(*) from public.events where event_type_id is null), 0) = 0
            then 'PASS' else 'FAIL' end
union all
select 'EVT-07', 'events', 'Toda edição tem edition_year',
       '0 linhas com edition_year nulo',
       coalesce((select count(*)::text from public.events where edition_year is null), '0'),
       case when coalesce((select count(*) from public.events where edition_year is null), 0) = 0
            then 'PASS' else 'FAIL' end
union all
select 'EVT-08', 'events', 'Status das edições dentro do domínio',
       'planning, open, closed, archived',
       coalesce((select string_agg(distinct status, ', ') from public.events), '(vazio)'),
       case when not exists (
              select 1 from public.events
               where status is null
                  or status not in ('planning', 'open', 'closed', 'archived'))
            then 'PASS' else 'FAIL' end
union all
select 'EVT-09', 'events', 'Natal 2026 vinculado ao tipo Natal e ano 2026',
       'slug=natal-2026, tipo=natal, edition_year=2026',
       coalesce((select e.slug || ' / ' || t.slug || ' / ' || e.edition_year::text
                   from public.events e
                   join public.event_types t on t.id = e.event_type_id
                  where e.slug = 'natal-2026'), '(ausente)'),
       case when exists (select 1 from public.events e
                          join public.event_types t on t.id = e.event_type_id
                         where e.slug = 'natal-2026' and t.slug = 'natal' and e.edition_year = 2026)
            then 'PASS' else 'FAIL' end
union all
select 'EVT-10', 'events', 'Réveillon 2026 vinculado ao tipo Réveillon e ano 2026',
       'slug=reveillon-2026, tipo=reveillon, edition_year=2026',
       coalesce((select e.slug || ' / ' || t.slug || ' / ' || e.edition_year::text
                   from public.events e
                   join public.event_types t on t.id = e.event_type_id
                  where e.slug = 'reveillon-2026'), '(ausente)'),
       case when exists (select 1 from public.events e
                          join public.event_types t on t.id = e.event_type_id
                         where e.slug = 'reveillon-2026' and t.slug = 'reveillon' and e.edition_year = 2026)
            then 'PASS' else 'FAIL' end
union all
select 'EVT-11', 'events', 'Índice events_event_type_idx',
       'índice presente',
       coalesce((select indexname from pg_indexes
                  where schemaname = 'public' and tablename = 'events'
                    and indexname = 'events_event_type_idx'), '(ausente)'),
       case when exists (select 1 from pg_indexes
                          where schemaname = 'public' and tablename = 'events'
                            and indexname = 'events_event_type_idx')
            then 'PASS' else 'FAIL' end
union all
select 'EVT-12', 'events', 'Índice events_edition_idx',
       'índice presente',
       coalesce((select indexname from pg_indexes
                  where schemaname = 'public' and tablename = 'events'
                    and indexname = 'events_edition_idx'), '(ausente)'),
       case when exists (select 1 from pg_indexes
                          where schemaname = 'public' and tablename = 'events'
                            and indexname = 'events_edition_idx')
            then 'PASS' else 'FAIL' end
-- ---------------------------------------------------------------------------
-- Edições históricas 2025
-- ---------------------------------------------------------------------------
union all
select 'HIS-01', 'edicoes', 'Edição Natal 2025 existe',
       'slug=natal-2025',
       coalesce((select slug from public.events where slug = 'natal-2025'), '(ausente)'),
       case when exists (select 1 from public.events where slug = 'natal-2025')
            then 'PASS' else 'FAIL' end
union all
select 'HIS-02', 'edicoes', 'Natal 2025 arquivada, ano 2025 e tipo Natal',
       'archived / edition_year=2025 / tipo=natal',
       coalesce((select e.status || ' / ' || e.edition_year::text || ' / ' || t.slug
                   from public.events e
                   join public.event_types t on t.id = e.event_type_id
                  where e.slug = 'natal-2025'), '(ausente)'),
       case when exists (select 1 from public.events e
                          join public.event_types t on t.id = e.event_type_id
                         where e.slug = 'natal-2025' and e.status = 'archived'
                           and e.edition_year = 2025 and t.slug = 'natal')
            then 'PASS' else 'FAIL' end
union all
select 'HIS-03', 'edicoes', 'Edição Réveillon 2025 existe',
       'slug=reveillon-2025',
       coalesce((select slug from public.events where slug = 'reveillon-2025'), '(ausente)'),
       case when exists (select 1 from public.events where slug = 'reveillon-2025')
            then 'PASS' else 'FAIL' end
union all
select 'HIS-04', 'edicoes', 'Réveillon 2025 arquivada, ano 2025 e tipo Réveillon',
       'archived / edition_year=2025 / tipo=reveillon',
       coalesce((select e.status || ' / ' || e.edition_year::text || ' / ' || t.slug
                   from public.events e
                   join public.event_types t on t.id = e.event_type_id
                  where e.slug = 'reveillon-2025'), '(ausente)'),
       case when exists (select 1 from public.events e
                          join public.event_types t on t.id = e.event_type_id
                         where e.slug = 'reveillon-2025' and e.status = 'archived'
                           and e.edition_year = 2025 and t.slug = 'reveillon')
            then 'PASS' else 'FAIL' end
union all
select 'HIS-05', 'edicoes', 'Reservas nas edições de 2025 (antes da importação)',
       'informativo: 0 enquanto não houver importação',
       coalesce((select count(*)::text
                   from public.reservations r
                   join public.events e on e.id = r.event_id
                  where e.slug in ('natal-2025', 'reveillon-2025')), '0'),
       'INFO'
union all
select 'HIS-06', 'edicoes', 'Data das edições de 2025 (pendente de confirmação)',
       'informativo: vazio até a gestão confirmar',
       coalesce((select string_agg(e.slug || '=' || coalesce(e.event_date::text, '(pendente)'), ', ')
                   from public.events e
                  where e.slug in ('natal-2025', 'reveillon-2025')), '(ausente)'),
       'INFO'
-- ---------------------------------------------------------------------------
-- reservation_legacy_financials
-- ---------------------------------------------------------------------------
union all
select 'LEG-01', 'legado', 'Tabela public.reservation_legacy_financials existe',
       'tabela presente',
       coalesce(to_regclass('public.reservation_legacy_financials')::text, '(ausente)'),
       case when to_regclass('public.reservation_legacy_financials') is not null
            then 'PASS' else 'FAIL' end
union all
select 'LEG-02', 'legado', 'Colunas de reservation_legacy_financials',
       'reservation_id, total_cents, paid_cents, due_cents, financial_status, source_file, source_sheet, source_row, note, created_at, updated_at',
       coalesce((select string_agg(column_name, ', ' order by column_name)
                   from information_schema.columns
                  where table_schema = 'public' and table_name = 'reservation_legacy_financials'
                    and column_name in ('reservation_id','total_cents','paid_cents','due_cents',
                                        'financial_status','source_file','source_sheet','source_row',
                                        'note','created_at','updated_at')),
                '(nenhuma)'),
       case when (select count(*) from information_schema.columns
                   where table_schema = 'public' and table_name = 'reservation_legacy_financials'
                     and column_name in ('reservation_id','total_cents','paid_cents','due_cents',
                                         'financial_status','source_file','source_sheet','source_row',
                                         'note','created_at','updated_at')) = 11
            then 'PASS' else 'FAIL' end
union all
select 'LEG-03', 'legado', 'Relação 1:1 com reservations (PK + FK cascade)',
       'reservation_id é PK e referencia reservations com ON DELETE CASCADE',
       coalesce((select string_agg(c.conname || ': ' || pg_get_constraintdef(c.oid), ' | ')
                   from pg_constraint c
                   join pg_class t on t.oid = c.conrelid
                   join pg_namespace n on n.oid = t.relnamespace
                  where n.nspname = 'public' and t.relname = 'reservation_legacy_financials'
                    and c.contype in ('p','f')), '(ausente)'),
       case when exists (select 1 from pg_constraint c
                          join pg_class t on t.oid = c.conrelid
                          join pg_namespace n on n.oid = t.relnamespace
                         where n.nspname = 'public' and t.relname = 'reservation_legacy_financials'
                           and c.contype = 'p')
             and exists (select 1 from pg_constraint c
                          join pg_class t on t.oid = c.conrelid
                          join pg_namespace n on n.oid = t.relnamespace
                         where n.nspname = 'public' and t.relname = 'reservation_legacy_financials'
                           and c.contype = 'f'
                           and c.confrelid = to_regclass('public.reservations')
                           and c.confdeltype = 'c')
            then 'PASS' else 'FAIL' end
union all
select 'LEG-04', 'legado', 'CHECK de financial_status',
       'complete, partial, unknown, review',
       coalesce((select pg_get_constraintdef(c.oid) from pg_constraint c
                  join pg_class t on t.oid = c.conrelid
                  join pg_namespace n on n.oid = t.relnamespace
                 where n.nspname = 'public' and t.relname = 'reservation_legacy_financials'
                   and c.contype = 'c' and pg_get_constraintdef(c.oid) ilike '%financial_status%'
                 limit 1), '(ausente)'),
       case when exists (select 1 from pg_constraint c
                          join pg_class t on t.oid = c.conrelid
                          join pg_namespace n on n.oid = t.relnamespace
                         where n.nspname = 'public' and t.relname = 'reservation_legacy_financials'
                           and c.contype = 'c'
                           and pg_get_constraintdef(c.oid) ilike '%financial_status%'
                           and pg_get_constraintdef(c.oid) ilike '%review%')
            then 'PASS' else 'FAIL' end
union all
select 'LEG-05', 'legado', 'Trigger de updated_at',
       'reservation_legacy_financials_set_updated_at ativo',
       coalesce((select t.tgname from pg_trigger t
                   join pg_class c on c.oid = t.tgrelid
                   join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relname = 'reservation_legacy_financials'
                    and t.tgname = 'reservation_legacy_financials_set_updated_at'),
                '(ausente)'),
       case when exists (select 1 from pg_trigger t
                          join pg_class c on c.oid = t.tgrelid
                          join pg_namespace n on n.oid = c.relnamespace
                         where n.nspname = 'public' and c.relname = 'reservation_legacy_financials'
                           and t.tgname = 'reservation_legacy_financials_set_updated_at'
                           and t.tgenabled <> 'D')
            then 'PASS' else 'FAIL' end
union all
select 'LEG-06', 'legado', 'Nenhum valor legado órfão',
       '0 linhas sem reserva correspondente',
       coalesce((select count(*)::text
                   from public.reservation_legacy_financials l
                   left join public.reservations r on r.id = l.reservation_id
                  where r.id is null), '0'),
       case when coalesce((select count(*) from public.reservation_legacy_financials l
                            left join public.reservations r on r.id = l.reservation_id
                           where r.id is null), 0) = 0
            then 'PASS' else 'FAIL' end
-- ---------------------------------------------------------------------------
-- event_metric_snapshots
-- ---------------------------------------------------------------------------
union all
select 'SNP-01', 'snapshots', 'Tabela public.event_metric_snapshots existe',
       'tabela presente',
       coalesce(to_regclass('public.event_metric_snapshots')::text, '(ausente)'),
       case when to_regclass('public.event_metric_snapshots') is not null
            then 'PASS' else 'FAIL' end
union all
select 'SNP-02', 'snapshots', 'Colunas de event_metric_snapshots',
       'id, event_id, snapshot_date, reservations_count, adults_count, children_count, courtesy_count, guests_count, sold_cents, received_cents, pending_cents, financial_quality, created_at',
       coalesce((select string_agg(column_name, ', ' order by column_name)
                   from information_schema.columns
                  where table_schema = 'public' and table_name = 'event_metric_snapshots'
                    and column_name in ('id','event_id','snapshot_date','reservations_count',
                                        'adults_count','children_count','courtesy_count','guests_count',
                                        'sold_cents','received_cents','pending_cents',
                                        'financial_quality','created_at')),
                '(nenhuma)'),
       case when (select count(*) from information_schema.columns
                   where table_schema = 'public' and table_name = 'event_metric_snapshots'
                     and column_name in ('id','event_id','snapshot_date','reservations_count',
                                         'adults_count','children_count','courtesy_count','guests_count',
                                         'sold_cents','received_cents','pending_cents',
                                         'financial_quality','created_at')) = 13
            then 'PASS' else 'FAIL' end
union all
select 'SNP-03', 'snapshots', 'Um snapshot por edição e dia',
       'constraint UNIQUE (event_id, snapshot_date)',
       coalesce((select pg_get_constraintdef(c.oid) from pg_constraint c
                  join pg_class t on t.oid = c.conrelid
                  join pg_namespace n on n.oid = t.relnamespace
                 where n.nspname = 'public' and t.relname = 'event_metric_snapshots'
                   and c.conname = 'event_metric_snapshots_event_day_unique'), '(ausente)'),
       case when exists (select 1 from pg_constraint c
                          join pg_class t on t.oid = c.conrelid
                          join pg_namespace n on n.oid = t.relnamespace
                         where n.nspname = 'public' and t.relname = 'event_metric_snapshots'
                           and c.conname = 'event_metric_snapshots_event_day_unique'
                           and c.contype = 'u')
            then 'PASS' else 'FAIL' end
union all
select 'SNP-04', 'snapshots', 'FK event_metric_snapshots.event_id -> events',
       'FK presente',
       coalesce((select c.conname from pg_constraint c
                  join pg_class t on t.oid = c.conrelid
                  join pg_namespace n on n.oid = t.relnamespace
                 where n.nspname = 'public' and t.relname = 'event_metric_snapshots'
                   and c.contype = 'f' and c.confrelid = to_regclass('public.events')
                 limit 1), '(ausente)'),
       case when exists (select 1 from pg_constraint c
                          join pg_class t on t.oid = c.conrelid
                          join pg_namespace n on n.oid = t.relnamespace
                         where n.nspname = 'public' and t.relname = 'event_metric_snapshots'
                           and c.contype = 'f' and c.confrelid = to_regclass('public.events'))
            then 'PASS' else 'FAIL' end
union all
select 'SNP-05', 'snapshots', 'CHECK de financial_quality',
       'complete, partial, unknown, review',
       coalesce((select pg_get_constraintdef(c.oid) from pg_constraint c
                  join pg_class t on t.oid = c.conrelid
                  join pg_namespace n on n.oid = t.relnamespace
                 where n.nspname = 'public' and t.relname = 'event_metric_snapshots'
                   and c.contype = 'c' and pg_get_constraintdef(c.oid) ilike '%financial_quality%'
                 limit 1), '(ausente)'),
       case when exists (select 1 from pg_constraint c
                          join pg_class t on t.oid = c.conrelid
                          join pg_namespace n on n.oid = t.relnamespace
                         where n.nspname = 'public' and t.relname = 'event_metric_snapshots'
                           and c.contype = 'c'
                           and pg_get_constraintdef(c.oid) ilike '%financial_quality%')
            then 'PASS' else 'FAIL' end
union all
select 'SNP-06', 'snapshots', 'Índice event_metric_snapshots_event_day_idx',
       'índice presente',
       coalesce((select indexname from pg_indexes
                  where schemaname = 'public' and tablename = 'event_metric_snapshots'
                    and indexname = 'event_metric_snapshots_event_day_idx'), '(ausente)'),
       case when exists (select 1 from pg_indexes
                          where schemaname = 'public' and tablename = 'event_metric_snapshots'
                            and indexname = 'event_metric_snapshots_event_day_idx')
            then 'PASS' else 'FAIL' end
union all
select 'SNP-07', 'snapshots', 'Snapshots duplicados por edição/dia',
       'informativo: 0 (constraint impede)',
       coalesce((select count(*)::text from (
                   select event_id, snapshot_date
                     from public.event_metric_snapshots
                    group by event_id, snapshot_date
                   having count(*) > 1) d), '0'),
       'INFO'
-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
union all
select 'RLS-A', 'rls', 'RLS habilitada em public.' || t.name,
       'relrowsecurity = true',
       coalesce((select c.relrowsecurity::text from pg_class c
                  join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' and c.relname = t.name), '(tabela ausente)'),
       case when coalesce((select c.relrowsecurity from pg_class c
                            join pg_namespace n on n.oid = c.relnamespace
                           where n.nspname = 'public' and c.relname = t.name), false)
            then 'PASS' else 'FAIL' end
from new_tables t
union all
select 'POL-A', 'policies', 'Políticas esperadas nas tabelas novas',
       'política presente, role=authenticated, cmd correto',
       coalesce(p.cmd || ' / ' || array_to_string(p.roles, ','), '(ausente)'),
       case when p.policyname is null then 'FAIL'
            when p.cmd <> e.cmd then 'FAIL'
            when not ('authenticated' = any(p.roles)) then 'FAIL'
            else 'PASS' end
from expected_policies e
left join pg_policies p
       on p.schemaname = 'public' and p.tablename = e.tablename and p.policyname = e.policyname
union all
select 'POL-B', 'policies', 'Nenhuma política de DELETE em event_metric_snapshots',
       '0 políticas DELETE/ALL',
       coalesce((select string_agg(policyname, ', ') from pg_policies
                  where schemaname = 'public' and tablename = 'event_metric_snapshots'
                    and cmd in ('DELETE', 'ALL')), '(nenhuma)'),
       case when not exists (select 1 from pg_policies
                              where schemaname = 'public' and tablename = 'event_metric_snapshots'
                                and cmd in ('DELETE', 'ALL'))
            then 'PASS' else 'FAIL' end
-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
union all
select 'GRT-01', 'grants', 'anon sem privilégios nas tabelas novas',
       '0 privilégios',
       coalesce((select string_agg(g.table_name || ':' || g.privilege_type, ', ')
                   from information_schema.role_table_grants g
                  where g.table_schema = 'public'
                    and g.table_name in ('event_types','reservation_legacy_financials','event_metric_snapshots')
                    and g.grantee = 'anon'), '(nenhum)'),
       case when not exists (select 1 from information_schema.role_table_grants g
                              where g.table_schema = 'public'
                                and g.table_name in ('event_types','reservation_legacy_financials','event_metric_snapshots')
                                and g.grantee = 'anon')
            then 'PASS' else 'FAIL' end
union all
select 'GRT-02', 'grants', 'authenticated lê e escreve event_types',
       'SELECT, INSERT, UPDATE, DELETE',
       'select=' || has_table_privilege('authenticated', 'public.event_types', 'SELECT')::text
         || ', insert=' || has_table_privilege('authenticated', 'public.event_types', 'INSERT')::text
         || ', update=' || has_table_privilege('authenticated', 'public.event_types', 'UPDATE')::text
         || ', delete=' || has_table_privilege('authenticated', 'public.event_types', 'DELETE')::text,
       case when has_table_privilege('authenticated', 'public.event_types', 'SELECT')
             and has_table_privilege('authenticated', 'public.event_types', 'INSERT')
             and has_table_privilege('authenticated', 'public.event_types', 'UPDATE')
             and has_table_privilege('authenticated', 'public.event_types', 'DELETE')
            then 'PASS' else 'FAIL' end
union all
select 'GRT-03', 'grants', 'authenticated somente lê reservation_legacy_financials',
       'SELECT; INSERT, UPDATE, DELETE negados',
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
select 'GRT-04', 'grants', 'authenticated somente lê snapshots',
       'SELECT; INSERT, UPDATE, DELETE negados',
       'select=' || has_table_privilege('authenticated', 'public.event_metric_snapshots', 'SELECT')::text
         || ', insert=' || has_table_privilege('authenticated', 'public.event_metric_snapshots', 'INSERT')::text
         || ', update=' || has_table_privilege('authenticated', 'public.event_metric_snapshots', 'UPDATE')::text
         || ', delete=' || has_table_privilege('authenticated', 'public.event_metric_snapshots', 'DELETE')::text,
       case when has_table_privilege('authenticated', 'public.event_metric_snapshots', 'SELECT')
             and not has_table_privilege('authenticated', 'public.event_metric_snapshots', 'INSERT')
             and not has_table_privilege('authenticated', 'public.event_metric_snapshots', 'UPDATE')
             and not has_table_privilege('authenticated', 'public.event_metric_snapshots', 'DELETE')
            then 'PASS' else 'FAIL' end
-- ---------------------------------------------------------------------------
-- Base existente intacta
-- ---------------------------------------------------------------------------
union all
select 'DAT-01', 'dados', 'Nenhuma reserva perdeu a edição',
       '0 reservas sem evento correspondente',
       coalesce((select count(*)::text
                   from public.reservations r
                   left join public.events e on e.id = r.event_id
                  where e.id is null), '0'),
       case when coalesce((select count(*) from public.reservations r
                            left join public.events e on e.id = r.event_id
                           where e.id is null), 0) = 0
            then 'PASS' else 'FAIL' end
union all
select 'DAT-02', 'dados', 'Quantidade de edições', 'informativo: 2 atuais + 2 históricas = 4',
       coalesce((select count(*)::text from public.events), '0'),
       'INFO'
union all
select 'DAT-03', 'dados', 'Quantidade de reservas (comparar com a linha de base)',
       'informativo: não pode diminuir',
       coalesce((select count(*)::text from public.reservations), '0'),
       'INFO'
union all
select 'DAT-04', 'dados', 'Quantidade de pagamentos (comparar com a linha de base)',
       'informativo: não pode diminuir',
       coalesce((select count(*)::text from public.payments), '0'),
       'INFO'
union all
select 'DAT-05', 'dados', 'Snapshots existentes',
       'informativo: 0 logo após a migration',
       coalesce((select count(*)::text from public.event_metric_snapshots), '0'),
       'INFO'
) checks
order by case checks.status when 'FAIL' then 0 when 'INFO' then 2 else 1 end,
         checks.area, checks.id;
