# SECURITY_API_HARDENING.md — Radisson Eventos

Camada HTTP/API: CSRF, rate limiting, validação de corpo, autorização por operação,
tratamento de erros, headers e observabilidade.

---

## 1. CSRF em duas camadas

**Problema.** Nenhuma rota verificava origem; cookies de sessão eram enviados em requisições
disparadas por qualquer site (CSRF clássico), e as Server Actions dependiam apenas da checagem
padrão do Next.

**Mudança.**

1. **Origem exata (allowlist).** `lib/security/csrf.ts#assertTrustedOrigin`:
   - aplica-se a `POST/PUT/PATCH/DELETE`;
   - `Origin` precisa estar em `APP_ALLOWED_ORIGINS` / `NEXT_PUBLIC_APP_URL` / `APP_URL` /
     `VERCEL_PROJECT_PRODUCTION_URL` / `VERCEL_URL`;
   - sem wildcards e sem subdomínios implícitos;
   - `localhost`/`127.0.0.1`/`::1` **somente** fora de produção;
   - nunca deriva a origem de `Host`/`X-Forwarded-*` (evita DNS rebinding);
   - `Sec-Fetch-Site` diferente de `same-origin`/`none` é recusado;
   - produção sem `Origin` → **403** (falha fechada).
2. **Token vinculado à sessão (double submit).**
   - `csrfTokenForSession(sessionId)` = HMAC-SHA-256(segredo, `csrf:v1:<sessionId>`);
   - cookie `radisson_csrf` (legível, `SameSite=Lax`, `Secure` em produção) + header
     `x-csrf-token`; os dois precisam coincidir e corresponder ao HMAC recomputado;
   - comparação em tempo constante;
   - `GET /api/session` emite o token para a sessão atual; `DELETE /api/session` o remove.
3. **Middleware.** Bloqueia mutações de API com origem inválida antes de qualquer handler
   (`middleware.ts`), exceto `/api/csp-report` (telemetria, sem alteração de dados).
4. **Server Action `signIn`.** Valida `Origin` contra a mesma allowlist em produção.

**Verificação.** Testes de origem (evil, subdomínio, sem Origin, `Sec-Fetch-Site` cross-site,
localhost em produção e em desenvolvimento) e de token (ausente, de outra sessão, divergente
entre cookie/header). Em runtime: `POST /api/info` com `Origin: https://evil.example.com`
retornou **403**.

**Arquivos.** `lib/security/csrf.ts`, `lib/security/config.ts`, `lib/security/cookies.ts`,
`lib/api.ts`, `middleware.ts`, `app/api/session/route.ts`, `app/login/actions.ts`,
`lib/client-api.ts`.

---

## 2. Rate limiting distribuído (H4)

**Problema.** Nenhum limite em login, PIN, sessão ou mutações.

**Mudança.**

- `supabase/migrations/0003`: tabela `rate_limit_counters` + função atômica
  `consume_rate_limit(bucket, key_hash, limit, window_seconds)` (`SECURITY DEFINER`,
  `search_path` fixo, parâmetros validados, limpeza oportunista).
- `lib/security/rate-limit.ts`: usa o RPC (compatível com serverless/múltiplas instâncias);
  chaves são HMAC/SHA-256 de IP ou conta (nunca IP em claro); backoff vem de `reset_at`
  (`Retry-After`).
- **Falha fechada** para endpoints de autenticação (`strict: true`): sem o contador
  distribuído em produção → `503`, nunca tentativas ilimitadas. Nas demais rotas há fallback
  em memória com log de degradação (disponibilidade).
- Regras aplicadas:

| Endpoint | Limite | Janela | Escopo |
|---|---|---|---|
| Server Action `signIn` | 20 (IP) e 10 (conta) | 10 min | estrito |
| `POST /api/session` (PIN) | 5 | 10 min | IP, estrito |
| `GET /api/session` | 300 | 1 min | IP |
| `POST /api/reservations` | 60 | 1 min | usuário |
| `PATCH` reserva/estado | 120 | 1 min | usuário |
| `POST` pagamento | 60 | 1 min | usuário |
| `DELETE` pagamento | 30 | 1 min | usuário |
| `POST/PATCH` funcionários, `PUT /api/info` | 30 | 1 min | usuário |
| `POST /api/import` | 10 | 1 h | usuário |
| `GET /api/state` | 600 | 1 min | usuário |
| `POST /api/csp-report` | 60 | 1 min | IP |

- Login devolve sempre a mesma mensagem ("Usuário ou senha inválidos"), sem revelar existência
  de conta; falhas geram `securityLog('auth.login_failed', { account: <hash> })`.

**Verificação.** Teste `rate limiting: janela e limite são aplicados`; revisão da função SQL.
O limite distribuído depende da migration 0003 (ver guia de deploy).

**Arquivos.** `lib/security/rate-limit.ts`, `lib/security/request.ts`,
`supabase/migrations/0003_security_hardening.sql`, rotas e `app/login/actions.ts`.

---

## 3. Validação e limites de corpo (M1, M3)

- `lib/api.ts#readJson` → `assertJsonContentType` (`application/json` ou `+json`, senão 415),
  `readBodyWithLimit` (Content-Length **e** tamanho real; 413 acima do limite), `JSON.parse`
  seguro, objeto raiz obrigatório e Zod.
- Limites: 64 KiB por padrão; 2 MiB em `/api/import`; 16 KiB em `/api/csp-report`.
- Schemas `.strict()` (campos desconhecidos recusados): reservas, estado, pagamento,
  funcionário, blocos de informação, importação e PIN.
- Textos: `trim`, tamanho máximo e rejeição de caracteres de controle
  (`\u0000-\u001F`, `\u007F`) em nomes, contatos, códigos, observações e conteúdo.
- Números: inteiros, faixas explícitas (`amountCents > 0`, ≤ R$ 1.000.000,00;
  convidados 0–200; posição 1–100).
- Datas: `YYYY-MM-DD` **e** data real (rejeita `2026-13-45`).
- IDs de rota: UUID validado antes do store.
- Limites de coleção: 2.000 linhas/importação, 60 blocos de informação, 30 flags, 200 erros.
- Importação exige `idempotencyKey` UUID.

**Verificação.** Testes `corpo da requisição…` e `validação…` (campo extra, caracteres de
controle, texto longo, valor negativo, data inválida, status arbitrário, payload XSS como
texto, importação sem chave).

---

## 4. Autorização por operação

`handleRoute(request, options, handler)` centraliza: origem → sessão → CSRF → rate limit →
validação → handler. Não existe rota que confie em "o botão só aparece para quem pode".
Cada operação ainda verifica estado e relações no store:

- reserva: evento existe; responsável existe e está ativo; `≥ 1` convidado; override de status
  exige motivo;
- pagamento: reserva existe, não está cancelada, valor > 0;
- exclusão de pagamento: pagamento pertence à reserva informada;
- funcionário: nome único, ativo/inativo;
- informação: posições e conteúdo válidos;
- importação: evento existe, funcionário por linha resolvido ou nulo, duplicidades por origem,
  código de reserva e nome+valor.

O RLS (migration 0003) repete a autorização no banco — defesa em profundidade.

---

## 5. Erros seguros (M2)

- `AppError` só expõe `details` quando `publicDetails` (validação).
- Erros de PostgREST deixam de retornar `message/details/hint`; o cliente recebe
  "Operação não permitida pelos controles de acesso." (401/403) ou "Falha ao acessar o banco de
  dados."; o status é registrado no servidor sem corpo sensível.
- 500 devolve mensagem genérica + `requestId`; stack trace nunca vai ao navegador.
- Toda resposta de API inclui `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` e
  `x-request-id` (correlação segura).

---

## 6. Headers e CSP

Ver `SECURITY_INPUT_AND_BROWSER.md` (seção 3).

---

## 7. Observabilidade

`lib/security/logging.ts` emite JSON estruturado (`scope: security`) para:
`auth.login_failed`, `auth.login_succeeded`, `auth.origin_rejected`, `auth.audit_failed`,
`authz.denied`, `csrf.rejected`, `request.rejected`, `rate_limit.blocked`,
`rate_limit.degraded`, `rate_limit.backend_unavailable`, `csp.violation`.

Redação automática de chaves sensíveis (`password`, `pin`, `token`, `secret`, `cookie`,
`authorization`, `apikey`), truncamento de strings e IPs apenas como hash. Nenhum corpo de
requisição, cookie ou credencial é registrado.

Alertas recomendados: picos de `authz.denied`/`csrf.rejected`, `rate_limit.backend_unavailable`
(indica migration ausente), volume de `csp.violation`.
