# SECURITY_CRITICAL_FIXES.md — Radisson Eventos

Correções de autenticação, autorização, segredos e RLS. Cada item descreve **problema**,
**por que era perigoso**, **mudança**, **verificação** e **arquivos tocados**.

---

## 1. Fallback por PIN não acessa mais o banco com service role (C1)

**Problema.** `getStore()` usava `getServiceRoleConfig()` sempre que `APP_ACCESS_PIN` existia
e não havia sessão Supabase. O cookie `radisson_session` era HMAC com segredo derivado do PIN.

**Risco.** O PIN era um segredo compartilhado de recepção. Quem o obtivesse (rotatividade de
equipe, print, conversa) recebia a chave que **ignora RLS**, com leitura e escrita em todas as
reservas, hóspedes e pagamentos — sem qualquer rastro individual.

**Mudança.**
- `lib/security/config.ts`: `pinAuthEnabled()` retorna `false` sempre que
  `NODE_ENV === 'production'`. Não há flag para reativar.
- `lib/store/index.ts`: removido qualquer fallback para service role. Sem sessão Supabase →
  `401`. Em produção sem Supabase → `503` (nunca JSON demo).
- `lib/auth.ts`: `isAuthenticated()` falha fechado em produção; tokens de PIN são recusados
  quando o PIN está desabilitado.
- `app/api/session/route.ts`: `POST` responde `404` quando o PIN não está habilitado.
- `lib/supabase/rest.ts`: `getServiceRoleConfig()` permanece apenas como utilidade
  administrativa; nenhuma rota a importa.

**Verificação.** `tests/security.test.ts` (configuração/segredo); leitura de código confirma
que `getServiceRoleConfig` não é referenciado por store/rotas; `npx tsc --noEmit` e build.

**Arquivos.** `lib/security/config.ts`, `lib/store/index.ts`, `lib/auth.ts`,
`app/api/session/route.ts`, `lib/supabase/rest.ts`.

---

## 2. Segredo de sessão sem fallback previsível (H1)

**Problema.** `sessionSecret()` = `APP_SESSION_SECRET || radisson-session-${PIN ?? 'demo'}`.

**Risco.** Com o PIN conhecido (ou ausente → `demo`), era possível assinar um cookie de 12 h e
entrar sem senha.

**Mudança.**
- `getSessionSecret()` exige ≥ 32 caracteres, rejeita padrões previsíveis
  (`radisson`, `demo`, `password`, dígitos puros) e baixa diversidade de caracteres.
- Falha fechada: sem segredo, o mecanismo de token lança erro (nunca assina com fallback).
- `getSigningSecret()` é o único ponto de acesso; em desenvolvimento sem segredo usa um valor
  **aleatório por processo** (nunca previsível, nunca válido em produção).
- Produção: `assertSecurityConfig()` no arranque (`instrumentation.ts`) **bloqueia o boot**
  sem `APP_SESSION_SECRET` válido. Nenhum valor é registrado em log.

**Verificação.** Testes `segredo de sessão…` (curto, previsível, repetido, válido).

**Arquivos.** `lib/security/config.ts`, `lib/auth.ts`, `lib/security/csrf.ts`,
`instrumentation.ts`.

**Rotação.** Trocar `APP_SESSION_SECRET` invalida tokens CSRF/PIN em circulação (sessões
Supabase continuam válidas; para revogá-las, ver guia de deploy).

---

## 3. Identidade vem da sessão; header só sugere atribuição (H3)

**Problema.** `actorFromRequest()` montava `Actor` com `x-actor-id` **e** `x-actor-label`, e o
store gravava esse label na auditoria e `created_by_employee_id`.

**Risco.** Qualquer pessoa com acesso podia atribuir reservas a outro funcionário e poluir a
trilha de auditoria. O `localStorage radisson.actor` permitia trocar a identidade pelo console.

**Mudança.**
- `lib/api.ts`: `resolveActor(request, identity)` — `userId`/`sessionId` vêm de
  `getRequestIdentity()`; `x-actor-id` é aceito **somente** se for UUID; `x-actor-label` é
  ignorado; `label` inicia vazio.
- `SupabaseStore.actorContext()` / `JsonStore.resolveActor()`: o funcionário precisa existir e
  estar **ativo**; o label é lido do cadastro. Funcionário inexistente/inativo → `422`.
- `createReservation`/`updateReservation` validam que o responsável da reserva está ativo.
- Referências históricas a funcionários inativos continuam preservadas em `reservations.
  employee_id` (importação e consultas não são afetadas).
- Auditoria separa `actor_user_id` (sessão) de `actor_employee_id`/`actor_label` (operação).
- `lib/client-api.ts`: o navegador não envia mais `x-actor-label`.

**Limitação documentada.** Com uma conta compartilhada, `actor_user_id` é sempre o mesmo.
Não existe atribuição individual confiável — recomenda-se **uma conta Supabase por pessoa**.

**Verificação.** Testes `atribuição: headers…` e `atribuição no store…` (id forjado,
label falso, funcionário inativo).

**Arquivos.** `lib/api.ts`, `lib/client-api.ts`, `lib/supabase/store.ts`,
`lib/store/json-store.ts`, `lib/store/audit.ts`, `lib/domain/types.ts`,
`lib/supabase/mappers.ts`, `app/api/**`.

---

## 4. RLS: matriz de permissões por operação (C2, C3, M6, M7)

**Problema.** `0001_init.sql` criava `FOR ALL TO authenticated USING (true) WITH CHECK (true)`
em `events`, `employees`, `reservations`, `reservation_guests`, `payments`, `info_blocks`,
`import_batches`, `app_settings`.

**Risco.** Autenticação ≠ autorização. Um operador (ou um token roubado) podia alterar preços,
apagar pagamentos, editar funcionários e reescrever/deletar auditoria via PostgREST direto,
sem passar pela UI.

**Mudança (migration `0003_security_hardening.sql`).**

| Tabela | SELECT | INSERT | UPDATE | DELETE |
|---|---|---|---|---|
| `events` | authenticated | admin | admin | admin |
| `employees` | authenticated | admin | admin | admin |
| `reservations` | authenticated | authenticated (responsável ativo) | authenticated + trigger de colunas | **negado** (cancelamento lógico) |
| `reservation_guests` | authenticated (reserva existente) | idem | idem | idem |
| `payments` | authenticated | authenticated (reserva não cancelada) | **negado** (trigger de imutabilidade) | authenticated (reserva existente) |
| `info_blocks` | authenticated | admin | admin | admin |
| `audit_logs` | authenticated | próprio `auth.uid()` | **negado** | **negado** (+ trigger e TRUNCATE bloqueado) |
| `import_batches` | authenticated | somente RPC `SECURITY DEFINER` | negado | negado |
| `app_settings` | admin | admin | admin | admin |

- Papéis mínimos: `user_roles(user_id, role in ('admin','operator'))`, função
  `public.is_admin()` `SECURITY DEFINER` com `search_path` fixo e `EXECUTE` apenas para
  `authenticated`. Contas existentes são migradas como `admin` (preserva a operação atual);
  contas novas entram como `operator`.
- `reservations_protect_columns` bloqueia alteração de `created_by_employee_id`,
  `created_at`, `source*`, `is_historical` e valores históricos por não-admin; o total precisa
  corresponder a `adult_price × adultos + child_price × crianças` do evento.
- `payments` não pode ter valor/método/reserva alterados (apenas novo lançamento).
- `anon` sem privilégios em todas as tabelas; `REVOKE` explícito de escrita onde a política
  não a concede.

**Verificação.** `npx tsc --noEmit`; revisão SQL; testes de store para atribuição;
`SECURITY_TEST_REPORT.md` descreve o roteiro manual de RLS (necessita projeto Supabase de
staging — não executado aqui).

**Arquivos.** `supabase/migrations/0003_security_hardening.sql`.

---

## 5. RPC de importação endurecida (H6)

**Problema.** `import_reservations_batch` era `SECURITY INVOKER`, recebia `p_actor_label` do
cliente e dependia das políticas permissivas.

**Risco.** Atribuição falsificável, escrita indevida se RLS fosse ampla, e exposição a
`PUBLIC` por padrão do Postgres.

**Mudança.**
- `SECURITY DEFINER` + `SET search_path = public, pg_temp`.
- Identidade derivada de `auth.uid()` (parâmetro de usuário ignorado).
- Validação de `p_event_id`, nome de arquivo, tipo/tamanho do array (≤ 2.000), contadores.
- Funcionário ator precisa existir e estar **ativo**; referências históricas a inativos são
  mantidas na linha.
- `REVOKE ALL FROM PUBLIC` e `GRANT EXECUTE` apenas para `authenticated`/`service_role`.
- Idempotência por `idempotency_key` (índice único parcial) e por origem
  (evento + arquivo + aba + linha) na mesma transação.

**Verificação.** Teste de idempotência no store local; build; revisão SQL.

**Arquivos.** `supabase/migrations/0003_security_hardening.sql`, `lib/supabase/store.ts`,
`lib/validation.ts`, `lib/domain/types.ts`, `app/(painel)/importar/page.tsx`.

---

## 6. Arranque seguro

`instrumentation.ts` chama `assertSecurityConfig()` no runtime Node. Em produção, bloqueiam o
boot: ausência de Supabase, `NEXT_PUBLIC_*` com nome de segredo, chave publishable com
`role=service_role`, allowlist de origem ausente, Supabase sem HTTPS e ausência de
`APP_SESSION_SECRET`. Em desenvolvimento apenas avisa.

**Arquivos.** `instrumentation.ts`, `lib/security/config.ts`.

---

## 7. O que **não** mudou

- Nenhum preço de evento, valor histórico ou comportamento financeiro foi alterado.
- Nenhuma migration destrutiva; `0003` apenas adiciona colunas/tabelas, substitui políticas e
  recria a função de importação.
- Nenhuma dependência foi atualizada ou adicionada.
- Design e fluxo visual permanecem iguais.
