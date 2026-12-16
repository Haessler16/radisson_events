# Verificação da migration 0003 em staging

Este documento descreve como aplicar `supabase/0003_security_hardening.sql` em um staging Supabase
e confirmar com os scripts de verificação antes de levar a produção.

> Risco: a migration é aditiva (tabelas/colunas/índices/políticas/funções triggers). Não apaga
> dados históricos nem altera preços ou valores já gravados. Contudo, qualquer operação de banco
> em staging deve ter snapshot/backup disponível e ser revisada pela equipe que administra o projeto.

## Pré-requisitos

- Projeto Supabase de **staging** (não produção). Conecte-se às suas configurações de staging
  antes de qualquer passo.
- Acesso à psql ou ao SQL Editor do Supabase, autenticado como admin do projeto (ou com a
  variável de conexão que possui privilégios de superuser/role adequado para aplicar a migration).
- Backup recente do staging (restore testado) antes da aplicação.
- `0001_init.sql` e `0002_historical_import_support.sql` já aplicados no staging.
- Pelo menos uma conta de operador real no supabase (Authentication → Users) para os testes
  comportamentais; o script de verificação comportamental usa um uuid de prova por padrão, mas
  recomenda testar com a conta real de staging.

## 1. Preparação do staging

1. Verifique o estado atual das tabelas e políticas antes de aplicar:

   Abra o SQL Editor do Supabase e rode:

   ```sql
   -- Lista rápida de políticas atuais por tabela (antes da migration)
   select schemaname, tablename, policyname, cmd
   from pg_policies
   where schemaname = 'public'
   order by tablename, policyname;
   ```

2. Confira que `0001` e `0002` estão aplicados:

   ```sql
   -- Tabelas esperadas da 0001
   select tablename from pg_tables where schemaname = 'public'
     and tablename in (
       'events','employees','reservations','reservation_guests','payments',
       'info_blocks','audit_logs','import_batches','app_settings')
   order by tablename;

   -- Colunas da 0002 (se existirem na sua história)
   select column_name from information_schema.columns
   where table_schema = 'public' and table_name = 'reservations'
     and column_name in ('source','source_file','source_sheet','source_row',
                         'data_quality_flags','is_historical','legacy_due_cents');
   ```

3. Se estiver usando `supabase` CLI localmente, confirme que o staging está configurado:

   ```bash
   # Exemplo (ajuste conforme seu projeto)
   supabase link --project-ref <ref-do-staging>
   supabase db status
   ```

   Se preferir fazer o deploy pelo SQL Editor, pule o link.

## 2. Aplicação da migration

Escolha **uma** das opções abaixo. Os efeitos são os mesmos.

### Opção A — SQL Editor do Supabase

1. Abra SQL Editor.
2. Cole o conteúdo de `supabase/0003_security_hardening.sql`.
3. Executar (Run).
4. Se houver erro, o Supabase reverte a transação (o script usa `begin; ... commit;`).
   Pode ocorrer se, por exemplo, uma política já existir com nome diferente ou uma função já
   estiver presente com assinatura diferente. Revise a mensagem e, se necessário, adapte os
   `drop policy if exists` / `drop function if exists` do script antes de reexecutar.
5. Confirme no final que o resulta `SUCCESS` (ou o equivalente `COMMIT`).

### Opção B — CLI supabase (se o projeto estiver linkado)

```bash
# Exemplo (ajuste conforme seu ambiente)
supabase migration up 0003_security_hardening
# ou, se preferir empurrar a migração para o projeto e aplicar via db push:
supabase db push
```

Após a execução, verifique no dashboard Supabase que as novas tabelas e políticas aparecem.

### Opção C — psql direto no banco de staging

```bash
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f \
  supabase/0003_security_hardening.sql
```

Use apenas se souber o que está fazendo e tiver conexão segura com o banco staging (prefira
supabase link/CLI ou SQL Editor quando possível; evite scripts diretos em produção).

### O que a migration cria/altera (resumo)

Por uma leitura rápida, a `0003` é aditiva: cria papéis, substitui as políticas globais por uma
matriz por tabelas/operações, torna a auditoria append-only, protege campos de reservas e
pagamentos em UPDATE, e reimplementa a importação e o rate limiter com funções `SECURITY DEFINER`.
Não apaga dados históricos nem altera valores financeiros já gravados. Os detalhes completos estão
no script: [`supabase/migrations/0003_security_hardening.sql`](../../supabase/migrations/0003_security_hardening.sql).

## 3. Verificação somente-leitura (recomendado imediatamente após a aplicação)

O arquivo `supabase/verify/0003_security_verification.sql` é apenas SELECT — pode rodar no SQL
Editor ou via psql sem risco de alterar nada.

### Rodar no SQL Editor do Supabase

1. Abra SQL Editor.
2. Cole `supabase/verify/0003_security_verification.sql`.
3. Executar.
4. Leia a coluna `status`. Esperado: todos `PASS`, sem `FAIL`.

### Rodar via psql

```bash
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f supabase/verify/0003_security_verification.sql
```

### O que interpretar

- `PASS` — a garantia está aplicada.
- `FAIL` — a migration não está completa ou algo divergiu. **Não libere o app em staging com FAIL.**
- `INFO` — informação operacional (ex: contas sem papel, total de admins). Não bloqueia.

Se alguma linha der `FAIL`, compare com a migration original para entender se é divergência de
história do banco ou ausência de um passo. Revise os nomes das políticas e triggers no SQL Editor
antes de reexecutar.

### Linhas importantes do verificador

- `ROL-01 .. ROL-09`: papel do sistema, RLS em `user_roles`, política de leitura própria,
  `is_admin()` segura, ausência de privilégios de escrita por cliente, SQL `CHECK` de valores.
- `RLS-*`: RLS ativa em cada tabela protegida.
- `POL-*`: existência de cada política esperada; ausência de políticas globais de 0001; ausência
  de políticas inesperadas.
- `AUD-*`: triggers de bloqueio de auditoria, ausência de UPDATE/DELETE para authenticated, política
  de INSERT amarrada ao `auth.uid()`.
- `FIN-*`: triggers de pagamentos/reservas, ausência de UPDATE em payments, ausência de DELETE em
  reservations, validação de preços no trigger de reservas.
- `FUN-*`: `consume_rate_limit` segura e acessível ao anônimo (necessário para login pré-auth),
  tabela de contadores fechada.
- `IMP-*`: função de importação SECURITY DEFINER com busca_path fixo e o número correto de
  argumentos, acesso por authenticated e não por anon, coluna `idempotency_key` e índice único
  parcial, ausência de escrita direta em `import_batches`.

## 4. Teste comportamental (opcional, mas recomendado em staging)

O arquivo `supabase/verify/0003_security_behavioral.sql` testa comportamentos reais dentro de uma
transação que é revertida no final. **Execute em staging, nunca em produção.**

```bash
psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f supabase/verify/0003_security_behavioral.sql
```

O script cria tabelas temporárias de resultado e contexto, injeta duas reservas de prova (histórica
e manual), simula operator/admin/anon, verifica que as operações proibidas falham com os códigos
esperados e, no final, emite `proof_results` e faz `ROLLBACK`. A saída é uma tabela com `PASS`,
`FAIL` ou `SKIP`. Se houver `FAIL`, a proteção não está atuando como esperado.

### Sobre a simulação de sessões

O script simula authenticated/anonymous com `set local role` + `set_config('request.jwt.claims', ...)`.
Isso é a forma correta de simular sessões dentro do próprio banco quando se quer checar o
comportamento das políticas RLS e dos triggers em staging. No modelo Supabase, `auth.uid()` é
resolvido a partir de `request.jwt.claims`, então injetar a claim com `set_config` funciona para
essa validação dentro do banco — mas ela não reproduz o login real pelo Supabase Auth, nem
respeita CSP/origem do app. Por isso o script serve para validar o banco, e não para substituir os
testes reais com admin e operator logados (item 5).

## 5. Verificação pós-aplicação no app (staging)

Após subir o app em staging com a migration aplicada, faça a verificação do roteiro do
`SECURITY_DEPLOYMENT_GUIDE.md` §5:

1. Headers: confirme CSP com nonce, HSTS, nosniff, frame-ancestors none etc. no `/login`.
2. Autenticação/CSRF: POST cross-origin → 403; POST sem token → 403; `/api/state` sem sessão → 401.
3. Autorização/RLS com dois usuários reais (admin e operator):
   - operator não altera total de reserva histórica e não cria eventos.
   - admin consegue as operações de admin (exceto editar auditoria).
   - anon não lê tabelas com a chave pública.
4. Importação: repetir confirmação do mesmo lote retorna `replayed: true`; lote com muitas linhas
   ou arquivo grande é recusado.
5. Logout: limpa sessão e CSRF, próximas requisições → 401.

Se staging tiver conta real de admin e de operator, use-as em vez de apenas os testes do script
comportamental; isso valida a via real de login e RLS, não apenas a simulação via `set_config`.

## 6. Ajustes típicos no staging

- Se toda conta existente no staging é admin (porque a migration promove), crie uma conta de
  operator para os testes ou rebaixe uma conta specifica com:

  ```sql
  update public.user_roles set role = 'operator' where user_id = '<uuid>';
  ```

- Se quiser que o app local dev use staging Supabase para testes de login, aponte
  `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` do staging no `.env.local`
  e remova de volta ao dev quando não estiver usando.

- Se `APP_SESSION_SECRET` não estiver definido em staging, o app entra em modo onde o segredo
  é aleatório por processo (dev); isso é adequado para dev, mas staging de teste de produção
  deve usar um `APP_SESSION_SECRET` dedicado (como produção) e `APP_ALLOWED_ORIGINS` com a origem
  de staging.

## 5. Verificação pós-aplicação no app (staging)

Após subir o app em staging com a migration aplicada, faça a verificação do roteiro do
`SECURITY_DEPLOYMENT_GUIDE.md` §5:

1. Headers: confirme CSP com nonce, HSTS, nosniff, frame-ancestors none etc. no `/login`.
2. Autenticação/CSRF: POST cross-origin → 403; POST sem token → 403; `/api/state` sem sessão → 401.
3. Autorização/RLS com dois usuários reais (admin e operator):
   - operator não altera total de reserva histórica e não cria eventos.
   - admin consegue as operações de admin (exceto editar auditoria).
   - anon não lê tabelas com a chave pública.
4. Importação: repetir confirmação do mesmo lote retorna `replayed: true`; lote com muitas linhas
   ou arquivo grande é recusado.
5. Logout: limpa sessão e CSRF, próximas requisições → 401.

Se staging tiver conta real de admin e de operator, use-as em vez de apenas os testes do script
comportamental; isso valida a via real de login e RLS, não apenas a simulação via `set_config`.

## 6. Ajustes típicos no staging

- Se toda conta existente no staging é admin (porque a migration promove), crie uma conta de
  operator para os testes ou rebaixe uma conta específica com:

  ```sql
  update public.user_roles set role = 'operator' where user_id = '<uuid>';
  ```

- Se quiser que o app local dev use staging Supabase para testes de login, aponte
  `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` de staging no `.env.local`
  e remova de volta ao dev quando não estiver usando.

- Se `APP_SESSION_SECRET` não estiver definido em staging, o app entra em modo onde o segredo
  é aleatório por processo (dev); isso é adequado para dev, mas staging de teste de produção
  deve usar um `APP_SESSION_SECRET` dedicado (como produção) e `APP_ALLOWED_ORIGINS` com a origem
  de staging.

## 7. Checklist rápido (guardar antes de liberar staging)

- [ ] Migration 0003 aplicada no staging (primeiro em staging, nunca em produção sem staging).
- [ ] Script `0003_security_verification.sql` rodou com todos `PASS`.
- [ ] (Opcional) Script `0003_security_behavioral.sql` rodou sem `FAIL`.
- [ ] App de staging subiu com `APP_SESSION_SECRET` e `APP_ALLOWED_ORIGINS` de staging.
- [ ] Login e CSRF testados com conta real de staging (admin e operator).
- [ ] Auditoria consegue no app com `actor_user_id` e `request_id` (verificar via painel de auditoria).
- [ ] Rate limiter não desconecta login (confirmar que `consume_rate_limit` está executando).
- [ ] `APP_ACCESS_PIN` não presente em staging de produção.
- [ ] Nenhum `FAIL` no verificador; caso contrário, investigar e corrigir antes de liberar.

Se após este check o staging estiver verde, a base está pronta para a mesma sequência de
aplicação em produção (migration aditiva seguida de verificação).

## Rollback

Por ser aditiva, a reversão mais segura é exatamente reverter o app para a versão anterior e, se
realmente necessário, remover os objetos novos conforme o guia de rollback do
`SECURITY_DEPLOYMENT_GUIDE.md`. Mesmo ao remover triggers, **não apague dados históricos nem
valores financeiros**.
