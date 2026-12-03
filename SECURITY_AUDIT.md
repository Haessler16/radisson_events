# SECURITY_AUDIT.md — Radisson Eventos

**Data:** 2026-12-02
**Escopo:** aplicação Next.js 15 (App Router), rotas `/api/*`, Server Actions, middleware,
migrations Supabase (`0001`, `0002`), store JSON de demonstração, importação XLSX/CSV,
exportação CSV, dependências.
**Método:** leitura integral dos arquivos de autenticação, autorização, rotas, stores,
migrations e componentes de importação; busca global por sinks de injeção, `fetch`,
`NEXT_PUBLIC`, service role, headers de ator e políticas RLS; `pnpm audit --prod`;
execução de typecheck, testes e build; verificação em runtime (dev server) dos headers e
do bloqueio de origem cruzada.

---

## 1. Arquitetura encontrada

| Camada | Implementação |
|---|---|
| UI | Next.js App Router + React 19, Tailwind, Framer Motion, Recharts |
| Estado | `AppProvider` (Context API) + polling de `/api/state` |
| API | Route Handlers em `app/api/**` (state, session, reservations, payments, employees, info, import) |
| Autenticação | Supabase Auth via `@supabase/ssr` (login em Server Action) **e** fallback por PIN com cookie HMAC `radisson_session` |
| Autorização | Apenas RLS no banco; nenhum papel de aplicação |
| Persistência | `SupabaseStore` (REST/PostgREST com JWT do usuário) e `JsonStore` (modo demo local) |
| Importação | Parsing XLSX **no navegador**; confirmação via RPC `import_reservations_batch` |
| Auditoria | `audit_logs` (INSERT/SELECT pelo cliente autenticado) |

Rotas mutáveis inventariadas: `POST /api/reservations`, `PATCH /api/reservations/[id]`,
`PATCH /api/reservations/[id]/state`, `POST|DELETE /api/reservations/[id]/payments`,
`POST /api/employees`, `PATCH /api/employees/[id]`, `PUT /api/info`, `POST /api/import`,
`POST|DELETE /api/session`, Server Action `signIn`.

---

## 2. Inventário de vulnerabilidades

Severidade: CRITICAL / HIGH / MEDIUM / LOW / INFORMATIONAL.
Status: **Corrigido** nesta entrega ou **Pendente** (com mitigação).

### CRITICAL

| # | Achado | Evidência | Risco | Status |
|---|---|---|---|---|
| C1 | Autenticação alternativa por PIN podia operar com `SUPABASE_SERVICE_ROLE_KEY`, ignorando RLS | `lib/store/index.ts` (`getServiceRoleConfig()` quando `APP_ACCESS_PIN`), `app/api/session/route.ts` | Qualquer portador do PIN (compartilhado, frequentemente vazado) obtinha acesso total ao banco, inclusive dados de todos os hóspedes e pagamentos | Corrigido |
| C2 | Políticas RLS globais `FOR ALL TO authenticated USING (true) WITH CHECK (true)` em 8 tabelas | `supabase/migrations/0001_init.sql` (bloco `do $$`) | Qualquer usuário autenticado podia ler/alterar/apagar reservas, pagamentos, eventos, funcionários, informações e configurações | Corrigido (migration `0003`) |
| C3 | Ausência de qualquer autorização por operação: "estar autenticado" era suficiente | todas as rotas | Conta de operador podia alterar preços/cadastros e apagar pagamentos | Corrigido (matriz de papéis + RLS + triggers) |

### HIGH

| # | Achado | Evidência | Risco | Status |
|---|---|---|---|---|
| H1 | Segredo de sessão previsível: `radisson-session-${APP_ACCESS_PIN ?? 'demo'}` | `lib/auth.ts` `sessionSecret()` | Forja de cookie de sessão de 12 h (PIN curto e conhecido) | Corrigido |
| H2 | Nenhuma proteção CSRF (sem validação de Origin, sem token) | `lib/api.ts`, `middleware.ts` | Um site externo podia disparar `POST/PATCH/PUT/DELETE` com o cookie do operador | Corrigido |
| H3 | Identidade/atribuição definida pelo cliente (`x-actor-id`, `x-actor-label`, `localStorage`) | `lib/api.ts` `actorFromRequest()`, `components/app-provider.tsx`, `lib/client-api.ts` | Suplantação de funcionário na auditoria e em `created_by_employee_id` | Corrigido |
| H4 | Sem rate limiting em login/PIN/API | `app/login/actions.ts`, `app/api/session/route.ts`, rotas | Força bruta de senha/PIN e abuso de endpoints | Corrigido (Postgres + falha fechada no login) |
| H5 | Importação sem idempotência real e sem limites de arquivo/linhas/abas | `lib/import/parse.ts`, `app/(painel)/importar/page.tsx`, RPC `0002` | Lote duplicado por duplo clique/retry; planilhas gigantes/malformadas travando o navegador | Corrigido |
| H6 | RPC de importação `SECURITY INVOKER` com ator vindo de header (`p_actor_label`) e EXECUTE amplo | `0002_historical_import_support.sql` | Atribuição falsificável; dependência de RLS permissiva para escrever | Corrigido (definer + `search_path` + `auth.uid()` + REVOKE) |
| H7 | Cookie de sessão PIN sem `Secure` fora de HTTPS detectado e `SameSite=Lax` | `lib/auth.ts` | Envio do cookie em conexões HTTP | Corrigido (Strict + Secure em produção; PIN desabilitado em produção) |
| H8 | Auditoria sem usuário autenticado e com label do cliente | `lib/store/audit.ts`, mappers | Impossível provar quem executou uma operação | Corrigido (`actor_user_id`, `request_id`, append-only) |

### MEDIUM

| # | Achado | Evidência | Risco | Status |
|---|---|---|---|---|
| M1 | `readJson()` sem validação de `Content-Type` nem limite de corpo | `lib/api.ts` | DoS por payloads enormes; JSON ambíguo em operações sensíveis | Corrigido |
| M2 | Erros de PostgREST/Supabase retornados ao cliente (`message/details/hint`) | `lib/supabase/rest.ts` | Vazamento de nomes de políticas/colunas e estrutura interna | Corrigido |
| M3 | Schemas Zod sem `.strict()`; sem limite de caracteres de controle | `lib/validation.ts` | Mass assignment de campos não previstos | Corrigido |
| M4 | Formula Injection no relatório CSV de importação | `app/(painel)/importar/page.tsx` `downloadCsv` | Célula iniciada por `=`, `+`, `-`, `@` executada no Excel/Sheets do operador | Corrigido |
| M5 | Sem headers de segurança nem CSP | `next.config.ts`, `middleware.ts` | Clickjacking, MIME sniffing, ausência de defesa em profundidade contra XSS | Corrigido |
| M6 | Pagamentos mutáveis via `UPDATE` sem trilha de valor | RLS permissiva | Alteração silenciosa de valores financeiros | Corrigido (trigger de imutabilidade) |
| M7 | `audit_logs` com UPDATE/DELETE concedidos a `authenticated` | `0001_init.sql` | Destruição de provas | Corrigido (append-only + REVOKE + trigger) |
| M8 | `X-Powered-By` exposto | Next default | Fingerprint desnecessário | Corrigido |

### LOW / INFORMATIONAL

| # | Achado | Status |
|---|---|---|
| L1 | Modo demo aberto quando nada estava configurado | Restrito a `NODE_ENV !== 'production'`; produção sem Supabase falha com 503 |
| L2 | Política RLS de `app_settings` genérica | Somente admin |
| L3 | Ausência de `export` de dados pessoais protegida por papel | Exportação atual é local (CSV do relatório de importação); neutralizada |
| I1 | **SSRF:** nenhuma rota aceita URL para o servidor buscar. O único `fetch` server-side usa a URL configurada do Supabase (`lib/supabase/rest.ts`). | Sem superfície; não foi adicionada funcionalidade |
| I2 | **XSS:** único `dangerouslySetInnerHTML` é uma constante de tema em `app/layout.tsx`, agora com nonce. Conteúdo de hóspedes/notas/informações é renderizado por React como texto (inclusive em `<textarea>`/`<pre>`). | Sem alteração de comportamento |
| I3 | **SQL Injection:** acesso via PostgREST com filtros montados a partir de UUIDs validados; RPC com parâmetros tipados (`jsonb`, `uuid`, `integer`). Não há concatenação de SQL com entrada de usuário. | OK |
| I4 | Service role ainda declarada em `.env.example`/README como variável de servidor | Mantida apenas para tarefas administrativas fora da aplicação; nenhum caminho de código a utiliza em requisições de usuário |

---

## 3. Dependências (`pnpm audit --prod`)

Resultado em 2026-12-02: **5 high, 2 moderate, 0 critical**.

| Pacote | Severidade | Faixa vulnerável | Correção | Decisão |
|---|---|---|---|---|
| `xlsx` | high (GHSA-4r6h-8v6p-xvw6, GHSA-5pgg-2g8v-p4x9) | `<0.20.2` | Não publicada no npm (SheetJS migrou para distribuição própria) | **Pendente** com mitigação: parsing só no navegador, limites de 8 MB / 5.000 linhas / 3 abas, `cellFormula:false`, nenhuma macro executada, e o servidor revalida **todas** as linhas com Zod estrito |
| `zod` | high (GHSA-mrhx-c7xc-m3w5) | `<4.6.6` | `>=4.6.6` (major 4, incompatível) | **Pendente** com mitigação: limite de corpo (64 KiB/2 MiB) e coleções com máximo explícito (2.000 linhas, 60 blocos, 30 flags) |
| `postcss` (via `next`) | moderate/high | `<8.5.23` | `>=8.5.23` | **Pendente**: dependência transitiva de build; não processa entrada de usuário em runtime. Atualizar junto com o próximo upgrade do Next |

Não houve atualização massiva de dependências (regra explícita do pedido). Recomenda-se
planejar: (1) migrar `xlsx` para a distribuição oficial SheetJS ≥0.20.2, (2) avaliar Zod 4
em uma mudança dedicada com regressão completa, (3) bump do Next/postcss.

---

## 4. Conclusão da auditoria

Os riscos que permitiam comprometimento total do banco (C1–C3) e falsificação de identidade
(H1–H3) foram eliminados na arquitetura: a identidade vem da sessão, a autorização vive no
banco (RLS + papéis + triggers), o PIN não existe em produção e a service role não participa
de requisições de usuário.

Riscos residuais estão listados na seção 3 e em `SECURITY_DEPLOYMENT_GUIDE.md`
(dependências, rate limiter exposto a `anon`, conta compartilhada sem atribuição individual
confiável, atomicidade de `createReservation` no caminho Supabase).
