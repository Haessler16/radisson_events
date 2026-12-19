# SECURITY_DEPLOYMENT_GUIDE.md — Radisson Eventos

Variáveis de ambiente, configuração de Supabase/Vercel, ordem de deploy, verificação,
rollback, resposta a incidentes e checklist de produção.

---

## 1. Variáveis de ambiente

> O arquivo `.env.example` não pôde ser editado pelas ferramentas deste ambiente (arquivos
> `.env*` são protegidos contra escrita/leitura). Use a tabela abaixo como fonte de verdade e
> copie os nomes para o seu gerenciador de segredos.

| Variável | Obrigatória | Onde | Descrição |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | **Sim (produção)** | pública | URL do projeto Supabase; deve ser `https://` em produção |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | **Sim (produção)** | pública | chave publishable/anon (nunca `service_role`) |
| `APP_SESSION_SECRET` | **Sim (produção)** | segredo | ≥ 32 caracteres aleatórios; assina tokens CSRF/PIN. Gere com `openssl rand -base64 48` |
| `APP_ALLOWED_ORIGINS` | **Sim (produção)** | segredo (não sensível) | allowlist exata de origens, separadas por vírgula; sem wildcards, sem barra final |
| `NEXT_PUBLIC_APP_URL` | recomendada | pública | URL canônica; complementa a allowlist |
| `APP_URL` | opcional | servidor | alternativa a `NEXT_PUBLIC_APP_URL` |
| `AUTH_EMAIL_DOMAIN` | opcional | servidor | domínio interno para login por usuário (padrão `radisson.local`) |
| `APP_RATE_LIMIT_SALT` | opcional | segredo | sal extra para pseudonimizar IPs/contas |
| `CSP_MODE` | opcional | servidor | `report-only` para observar violações antes de bloquear |
| `CSP_REPORT_URI` | opcional | servidor | destino dos relatórios (padrão `/api/csp-report` em produção) |
| `SUPABASE_SERVICE_ROLE_KEY` | recomendada (servidor) | segredo | usada apenas no servidor pela Admin API (administração de usuários, banir/desbanir, troca de senha), compensação de criação, snapshots agendados e script de importação histórica. Nunca no navegador nem com `NEXT_PUBLIC_`; sem ela, operações administrativas respondem 503 |
| `APP_ACCESS_PIN` | **não em produção** | — | ignorada quando `NODE_ENV=production`; se presente em produção, o arranque avisa |
| `APP_SESSION_SECRET` (dev) | só com PIN | — | em dev, ausente → segredo aleatório por processo |
| `DATA_FILE` | opcional (dev) | — | caminho do JSON de demonstração |

**Regras**
- Nada de segredos em `NEXT_PUBLIC_*` (o arranque bloqueia).
- Credenciais distintas por ambiente (dev/staging/produção).
- Nunca versionar `.env*`; manter rotação documentada.
- Se `SUPABASE_SERVICE_ROLE_KEY` já esteve em um arquivo versionado, **rotacione-a agora** no
  painel do Supabase e revise o histórico do Git.

---

## 2. Configuração do Supabase

1. **Usuários**: uma conta por pessoa (Authentication → Users). Conta compartilhada impede
   atribuição individual confiável.
2. **Migrations**, na ordem: `0001_init.sql` → `0002_historical_import_support.sql` →
   `0003_security_hardening.sql`. Aplicar primeiro em staging e rodar o roteiro da seção 5.
3. **Papéis**: `0003` cria `public.user_roles` e promove **todas as contas existentes** a
   `admin` (preserva a operação). Contas novas entram como `operator`.
   Conceder admin:
   ```sql
   insert into public.user_roles (user_id, role)
   values ('<uuid-do-usuario>', 'admin')
   on conflict (user_id) do update set role = 'admin';
   ```
   Rebaixar para operator: `update public.user_roles set role='operator' where user_id='<uuid>';`
4. **Auth settings**: exigir confirmação de e-mail; senha mínima ≥ 12; ativar rate limits do
   próprio Supabase Auth (Authentication → Rate Limits) como segunda camada.
5. **Chaves**: usar a publishable/anon no app/navegador. A `service_role` fica restrita ao
   servidor (`lib/supabase/admin.ts`, `lib/api/user-admin.ts`, cron de snapshots e script de
   importação) para Admin API e tarefas de sistema; nunca é exposta ao navegador nem usada como
   fallback de consultas de usuário/MCP. Sem ela, administração de usuários e troca de senha
   respondem 503.
6. **Backups**: habilitar PITR/backups diários. A auditoria é append-only; não há rotina de
   expurgo automático (ver §8).

### Matriz de permissões resultante (resumo)

A partir das migrations `0017`/`0018`, `owner` é fixo com todas as permissões; `admin`,
`eventos` e `operator` partem dos padrões da aplicação (por exemplo, `eventos` inclui mesas e
não inclui Analytics; `operator` não inclui mesas/Analytics) e podem ser ajustados pelo owner na
matriz (`role_permissions`), com invariantes protegidas no banco/UI: `users.manage_owner` é
exclusiva do owner, `users.manage` é permanente para admin e proibida para eventos/operator, e
permissões de edição exigem a respectiva visualização. `anon`: nada. `audit_logs`: somente INSERT
(com o próprio `auth.uid()`) e SELECT; UPDATE/DELETE/TRUNCATE bloqueados por trigger.

---

## 3. Configuração da Vercel

1. **Environment Variables** (Production/Preview separados):
   `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `APP_SESSION_SECRET`,
   `APP_ALLOWED_ORIGINS=https://<domínio-oficial>`, `NEXT_PUBLIC_APP_URL=https://<domínio>`.
   Em Preview, use um projeto Supabase de staging e uma origem de preview explícita.
2. **Domínios**: HTTPS obrigatório; sem HTTP. Confirme que **todos** os subdomínios usam HTTPS
   antes de manter `includeSubDomains` no HSTS. Não ativar `preload` sem auditoria de
   subdomínios.
3. **Build/Start**: `npm run build` / `npm run start`. O arranque valida a configuração; em
   produção, configuração insegura **impede o boot** (`instrumentation.ts`).
4. **Logs**: `scope: security` em JSON. Configure alertas para `authz.denied`,
   `csrf.rejected`, `rate_limit.blocked`, `rate_limit.backend_unavailable`,
   `csp.violation`, `auth.login_failed`.
5. **Sem CORS aberto**: não adicionar `Access-Control-Allow-Origin: *`.

---

## 4. Ordem de deploy (sem downtime relevante)

1. Rotacionar segredos expostos (se houver suspeita) e gerar `APP_SESSION_SECRET`.
2. Aplicar `0003` no Supabase de **staging**; rodar o roteiro de RLS (§5).
3. Deploy em Preview; validar login, CRUD de reserva, pagamento, importação, auditoria.
4. Aplicar `0003` em produção (é aditiva; não apaga dados).
5. Deploy em produção com as variáveis acima. Verificar `/login` (headers + nonce).
6. Monitorar 24 h: erros 403 inesperados, `rate_limit.backend_unavailable`, `csp.violation`.
7. Se CSP gerar violações legítimas: `CSP_MODE=report-only` temporariamente, corrigir a
   diretiva específica, voltar a enforce. **Não** adicionar `unsafe-inline` a scripts.

---

## 5. Verificação pós-deploy (roteiro)

**Headers**
```bash
curl -sD - -o /dev/null https://<domínio>/login | grep -Ei 'content-security|x-frame|nosniff|referrer|permissions|strict-transport'
```
Esperado: CSP com nonce, `frame-ancestors 'none'`, `object-src 'none'`, HSTS, `nosniff`.

**Autenticação/CSRF**
- POST cross-origin → 403.
- POST same-origin sem `x-csrf-token` → 403.
- `/api/state` sem sessão → 401.
- Login com senha errada → mensagem genérica; 20+ tentativas → 429/503 controlado.

**Autorização/RLS (com dois usuários: admin e operator)**
1. operator tenta `PATCH /rest/v1/events` direto → negado.
2. operator tenta `DELETE` em `reservations` → negado (sem política).
3. operator tenta `UPDATE audit_logs` → negado (trigger/REVOKE).
4. operator tenta alterar `total_cents` de reserva manual para valor arbitrário → negado
   (trigger).
5. operator tenta `UPDATE payments.amount_cents` → negado.
6. admin consegue as operações acima (exceto UPDATE/DELETE de auditoria, sempre negado).
7. `anon` com a chave pública não lê nenhuma tabela.

**Importação**
- Repetir a confirmação do mesmo lote → `replayed: true`, sem duplicar linhas.
- Planilha com 4 abas / arquivo > 8 MB → recusado com mensagem clara.
- Célula `=1+1` no relatório CSV exportado → prefixada com `'`.

**Sessão**
- Logout limpa `radisson_session` e `radisson_csrf`; requisições seguintes → 401.

---

## 6. Rollback

A migration `0003` é **aditiva** (tabelas/colunas/índices/políticas/funções). Rollback de
código é imediato (redeploy da versão anterior na Vercel). Rollback de banco, se necessário:

```sql
begin;
-- 1. Restaurar a função de importação anterior (0002) — copiar do arquivo 0002.
-- 2. Remover políticas novas e recriar as de 0001 (somente se realmente necessário):
--    drop policy ...; create policy authenticated_access_<tabela> ... using (true) ...
-- 3. Desabilitar os triggers de proteção:
drop trigger if exists audit_logs_no_update on public.audit_logs;
drop trigger if exists audit_logs_no_truncate on public.audit_logs;
drop trigger if exists payments_no_financial_change on public.payments;
drop trigger if exists reservations_protect_columns on public.reservations;
-- 4. Colunas/tabelas podem permanecer (não afetam a versão anterior do app):
--    actor_user_id, request_id, idempotency_key, user_roles, rate_limit_counters
commit;
```

**Não** apagar dados históricos nem valores financeiros no rollback. Recriar políticas globais
`using (true)` reintroduz o risco C2 — fazer apenas como medida temporária e com janela
controlada.

---

## 7. Revogação de sessões e rotação de credenciais

| Item | Procedimento |
|---|---|
| `APP_SESSION_SECRET` | Trocar a variável e redeploy → invalida tokens CSRF/PIN em circulação. Usuários só precisam recarregar (novo token é emitido em `/api/session`). |
| Sessões Supabase | Authentication → Users → “Sign out user” (ou revogar refresh tokens). Alterar a senha também invalida refresh tokens antigos. |
| Chave publishable | Rotacionar no Supabase e atualizar `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. |
| `service_role` | Rotacionar no Supabase e remover do ambiente da aplicação se não for usada. |
| Senhas de operadores | Redefinir no painel; exigir ≥ 12 caracteres e conta individual. |

---

## 8. Resposta a incidentes

1. **Conter**: revogar sessões Supabase, rotacionar `APP_SESSION_SECRET` e, se houver suspeita
   de vazamento da service role, rotacioná-la imediatamente.
2. **Preservar evidências**: exportar `audit_logs` (somente leitura; nunca editar). A tabela é
   append-only. Guardar `request_id` dos eventos afetados.
3. **Investigar**: correlacionar `audit_logs.actor_user_id`/`request_id` com logs
   `scope: security` da Vercel.
4. **Corrigir** a causa e só então restaurar o serviço.
5. **Comunicar** conforme LGPD (avaliar risco/dano relevante e prazos com o jurídico).

**Retenção/LGPD**: a aplicação minimiza dados (telefone mascarado na auditoria, sem dados
pessoais em URLs) e não executa expurgo automático. Definir com o jurídico o prazo de retenção
de reservas e auditoria antes de implementar qualquer exclusão — o pedido proíbe eliminação
automática de dados históricos sem requisitos legais definidos.

---

## 9. Checklist de produção

- [ ] `0003_security_hardening.sql` aplicada em produção (e em staging antes).
- [ ] `NEXT_PUBLIC_SUPABASE_URL`/`PUBLISHABLE_KEY` válidas, sem `service_role` pública.
- [ ] `APP_SESSION_SECRET` forte (≥ 32 caracteres) e exclusivo de produção.
- [ ] `APP_ALLOWED_ORIGINS` com a origem oficial exata (sem wildcard).
- [ ] `APP_ACCESS_PIN` ausente do ambiente de produção.
- [ ] Contas individuais criadas; papéis revisados (`user_roles`).
- [ ] Build passa (`npm run build`) e o arranque não emite achados bloqueantes.
- [ ] Headers e CSP conferidos no domínio real; nenhuma violação crítica em `/api/csp-report`.
- [ ] Login, logout, reserva, pagamento, importação e auditoria testados em produção.
- [ ] Logout/rotação de segredo documentados para a equipe.
- [ ] Backups habilitados e restauração testada.
- [ ] Alertas de segurança configurados.
- [ ] Dependências residuais (`xlsx`, `zod`, `postcss`) com plano de atualização aprovado.
