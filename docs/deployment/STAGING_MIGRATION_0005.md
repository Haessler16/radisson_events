# Aplicação e verificação da migration 0005 em staging

Este documento descreve como aplicar `supabase/migrations/0005_event_types_editions_and_analytics.sql`
em um projeto Supabase de **staging**, confirmar o resultado com o script somente-leitura e só
depois repetir o processo em produção.

A `0005` cria tipos de evento e edições, as duas edições históricas de 2025, a tabela de valores
legados e a tabela de snapshots de métricas. Também adiciona RLS, políticas, índices e grants.

A sequência completa é `0005` → `0006` → `0007`:
- `0006` substitui o RPC de importação para não fabricar `payments` a partir do Excel;
- `0007` adiciona `reservations.source_raw`, valida o status da edição no servidor, exige a flag
  histórica explícita, compara o valor pago de forma null-safe e torna `event_metric_snapshots` e
  `reservation_legacy_financials` somente-leitura para `authenticated` (captura por service_role).

> Risco: a migration é **aditiva** (não apaga tabelas nem valores), com uma exceção de schema:
> `events.event_date` passa a aceitar nulo, porque as edições de 2025 ainda não têm data confirmada.
> Mesmo assim, faça backup/snapshot do staging antes de aplicar.

## Pré-requisitos

- Projeto Supabase de **staging** (nunca produção neste passo).
- Acesso ao SQL Editor ou `psql` com um papel que possa alterar schema e políticas.
- Backup recente do staging, com restore testado.
- Migrations `0001` a `0004` já aplicadas no staging.
- A `0005` deve ser aplicada **antes** da `0006`, e esta antes da `0007`.
- Janela sem importações em andamento (a migration trava a tabela `events` por instantes).
- `SUPABASE_SERVICE_ROLE_KEY` configurada no servidor do app para a captura agendada de snapshots.
- `CRON_SECRET` configurado no app e no agendador (`/api/analytics/snapshot/cron`).

## 1. Linha de base antes da migration

Rode no SQL Editor e guarde o resultado:

```sql
select 'events' as tabela, count(*) as total from public.events
union all select 'reservations', count(*) from public.reservations
union all select 'payments', count(*) from public.payments
union all select 'import_batches', count(*) from public.import_batches
union all select 'audit_logs', count(*) from public.audit_logs;
```

Confirme também que as migrations anteriores estão aplicadas:

```sql
select id, name from supabase_migrations.schema_migrations order by id;
```

Esperado: `0001`, `0002`, `0003` e `0004` presentes, sem `0005`/`0006`.

## 2. Aplicar a 0005 no staging

Escolha **uma** opção.

### Opção A — SQL Editor

1. Abra o SQL Editor do projeto de staging.
2. Cole o conteúdo de `supabase/migrations/0005_event_types_editions_and_analytics.sql`.
3. Execute. O script usa `begin; ... commit;`, então um erro desfaz tudo.
4. Confirme a mensagem de sucesso.

### Opção B — psql

```bash
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f supabase/migrations/0005_event_types_editions_and_analytics.sql
```

### Opção C — CLI do Supabase

```bash
supabase link --project-ref <ref-do-staging>
supabase db push
```

Atenção: `supabase db push` aplica **todas** as migrations pendentes. Se a `0006` já existir no
branch, ela também será aplicada. Para aplicar só a `0005`, use a opção A ou B.

### Depois da 0005: aplicar 0006 e 0007

A importação histórica só deixa de criar pagamentos fictícios com a `0006`. A `0007` fecha as
lacunas de status, proveniência e RLS. Aplique as duas na ordem:

```bash
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f supabase/migrations/0006_legacy_financials_import.sql
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f supabase/migrations/0007_historical_import_guards_and_source_raw.sql
```

A `0007` remove as políticas de escrita em `event_metric_snapshots` e em
`reservation_legacy_financials`. A captura de snapshots passa a usar
`capture_event_metric_snapshots`, executável apenas por `service_role`.

## 3. Verificação somente-leitura

Os arquivos `supabase/verify/0005_event_types_editions_and_analytics_verify.sql` e
`supabase/verify/0007_historical_import_guards_and_source_raw_verify.sql` contêm apenas
`SELECT`. Rode ambos imediatamente após a aplicação (o `0005` já reflete o estado final pós-0007).

### SQL Editor

1. Abra o SQL Editor.
2. Cole o conteúdo do script de verificação.
3. Execute e leia a coluna `status`.

### psql

```bash
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f supabase/verify/0005_event_types_editions_and_analytics_verify.sql
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f supabase/verify/0007_historical_import_guards_and_source_raw_verify.sql
```

### Como interpretar

- `PASS` — a garantia está aplicada.
- `FAIL` — a migration está incompleta ou o banco divergiu. **Não libere o staging.**
- `INFO` — dado operacional (contagens, datas pendentes). Não bloqueia.

O resultado é ordenado com os `FAIL` no topo. O esperado é **zero `FAIL`**.

### O que o script confere

- `TYP-*`: tabela `event_types`, colunas, seeds `natal` e `réveillon`, unicidade de `slug`.
- `EVT-*`: colunas novas de `events`, checks de `status` e `edition_year`, `event_date` nulo,
  FK para `event_types`, backfill de Natal 2026 e Réveillon 2027, índices.
- `HIS-*`: edições `natal-2025` e `reveillon-2025` arquivadas, ano e tipo corretos, sem reservas
  e sem data inventada.
- `LEG-*`: `reservation_legacy_financials` com PK/FK cascade, check de qualidade, trigger e
  ausência de linhas órfãs.
- `SNP-*`: `event_metric_snapshots` com unique por evento/dia, FK, check de qualidade e índice.
- `RLS-*` e `POL-*`: RLS ativa; após a `0007`, snapshots e legado financeiro têm somente política
  de `SELECT` para `authenticated`.
- `GRT-*`: `anon` sem acesso; `authenticated` lê snapshots/legado mas não escreve; service_role
  executa a captura.
- `DAT-*`: nenhuma reserva perdeu a edição; contagens para comparar com a linha de base.
- Verificação `0007`: coluna `source_raw`, RPC de 11 argumentos, guarda de status histórico,
  comparação null-safe, RPC de captura e ausência de escrita direta do cliente.

## 4. Teste do app no staging

1. Suba o app apontando para o Supabase de staging.
2. Abra `/analise`. Devem aparecer os tipos Natal e Réveillon e duas edições por tipo:
   2025 (arquivada) e 2026/2027 (atual). A edição de 2025 mostra zeros até a importação.
3. Importe as planilhas históricas para as edições arquivadas. A forma mais repetível é:

   ```bash
   # simulação (não grava)
   npm run import:historico
   # grava no Supabase de staging (exige SUPABASE_SERVICE_ROLE_KEY)
   npm run import:historico -- --apply
   ```

   Resultado esperado: 27 reservas em Natal 2025 e 36 em Réveillon 2025; nenhuma linha em
   `payments`; uma linha em `reservation_legacy_financials` por reserva; `source_raw` preenchido;
   duas linhas `Ricardo Spekla` preservadas.
4. Confira no banco:

```sql
select count(*) as pagamentos_do_lote
from public.payments p
join public.reservations r on r.id = p.reservation_id
join public.events e on e.id = r.event_id
where e.slug = 'natal-2025';

select financial_status, count(*)
from public.reservation_legacy_financials l
join public.reservations r on r.id = l.reservation_id
join public.events e on e.id = r.event_id
where e.slug = 'natal-2025'
group by financial_status;
```

O primeiro resultado deve ser `0`. O segundo deve listar `complete`, `partial`, `review` ou
`unknown`, conforme a planilha.

5. Registre um snapshot do dia pelo agendador (`POST /api/analytics/snapshot/cron`, header
   `Authorization: Bearer $CRON_SECRET`) e confirme a linha em `event_metric_snapshots`. Rodar
   duas vezes no mesmo dia não pode duplicar. O endpoint manual autenticado
   (`POST /api/analytics/snapshot`) também usa o papel de sistema no servidor.

### Diagnóstico: "tabela opcional ausente" no console

Se `event_types`, `reservation_legacy_financials` ou `event_metric_snapshots` não existirem, o
servidor registra **uma** mensagem concisa por tabela:

```
[supabase] tabela opcional ausente: event_metric_snapshots. Aplique as migrations 0005–0007...
```

Nesse estado o app continua funcionando, mas `/analise` fica sem tipos/histórico e os snapshots
não são gravados. Isso significa que as migrations `0005`–`0007` ainda não foram aplicadas no
projeto Supabase em uso — não é erro de código. Falhas de rede/DNS (ex.: `ENOTFOUND`) agora
retornam **503** com mensagem de conexão, em vez de 500 interno.

## 5. Promoção para produção

Só faça isto com o staging verde (zero `FAIL`) e o app testado.

1. Avise a operação e bloqueie importações durante a janela.
2. Confirme backup/PITR de produção e o restore testado.
3. Rode a linha de base do passo 1 em produção.
4. Aplique `0005`, `0006` e `0007`, nessa ordem. Use SQL Editor ou `psql`, com
   `ON_ERROR_STOP=1`.
5. Rode os scripts de verificação `0005` e `0007`. Exija zero `FAIL`.
6. Publique a versão do app que lê as tabelas novas (os stores toleram tabela ausente, mas
   `/analise` fica vazia sem elas).
7. Faça o teste do passo 4 em produção, sem importar dados reais de teste.
8. Monitore erros de API e a fila de importação nas primeiras horas.

## 6. Rollback

A forma mais segura de reverter é voltar o app para a versão anterior e **manter o schema**, que é
aditivo. Não remova dados históricos já importados.

Se for realmente necessário remover a `0005`:

1. Antes, reverta a `0007` removendo a coluna `reservations.source_raw`, a função
   `capture_event_metric_snapshots` e restaurando as políticas/grants da `0005` se necessário.
2. Reverta a `0006` reaplicando a definição da função da `0004`
   (`supabase/migrations/0004_import_source_updates.sql`), para não deixar o RPC apontando para
   uma tabela removida.
3. Exporte `reservation_legacy_financials` e `event_metric_snapshots` se houver linhas.
4. Só então rode, **em staging primeiro**:

```sql
begin;

drop function if exists public.capture_event_metric_snapshots(date, jsonb);
alter table public.reservations drop column if exists source_raw;

drop table if exists public.event_metric_snapshots;
drop table if exists public.reservation_legacy_financials;

-- Remove as edições históricas apenas se não houver reservas ligadas a elas.
delete from public.events e
where e.slug in ('natal-2025', 'reveillon-2025')
  and not exists (select 1 from public.reservations r where r.event_id = e.id);

alter table public.events drop constraint if exists events_status_check;
alter table public.events drop constraint if exists events_edition_year_check;
drop index if exists public.events_event_type_idx;
drop index if exists public.events_edition_idx;

alter table public.events
  drop column if exists event_type_id,
  drop column if exists edition_year,
  drop column if exists status,
  drop column if exists description;

-- Só funciona se nenhuma edição com data nula restar.
alter table public.events alter column event_date set not null;

drop table if exists public.event_types;

commit;
```

Se alguma edição histórica ainda tiver reservas, o `delete` a preserva e o `set not null` falha.
Nesse caso, mantenha o schema e reverta apenas o app.

## 7. Checklist antes de liberar

- [ ] Backup do staging confirmado e restore testado.
- [ ] Linha de base de `events`, `reservations` e `payments` guardada.
- [ ] `0005`, `0006` e `0007` aplicadas em staging, nessa ordem.
- [ ] Scripts de verificação `0005` e `0007` rodaram com zero `FAIL`.
- [ ] `events` aumentou em 2 linhas; `reservations` e `payments` não diminuíram.
- [ ] `/analise` mostra as edições de 2025 e 2026/2027.
- [ ] Importação histórica não criou pagamento, gravou valores legados e `source_raw`.
- [ ] `authenticated` não consegue inserir/atualizar snapshots nem legado financeiro.
- [ ] `CRON_SECRET` e `SUPABASE_SERVICE_ROLE_KEY` configurados no ambiente.
- [ ] Snapshot do dia é idempotente.
- [ ] Data das edições de 2025 confirmada pela gestão, ou mantida pendente de propósito.
- [ ] Convenção comercial de ano do Réveillon confirmada antes de cadastrar datas.
