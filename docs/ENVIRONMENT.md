# Environment variables — Radisson Eventos

Fonte de verdade para as variáveis de ambiente. Como o arquivo `.env.example` não pôde ser
editado pelas ferramentas deste ambiente (arquivos `.env*` são protegidos contra escrita/leitura),
use esta tabela como referência para copiar os nomes nos gerenciadores de segredos (Vercel,
Supabase, `.env.local` local).

> Nunca versione valores reais. Valores de exemplo aparecem apenas para ilustrar o formato, nunca
> para copiar.
## Variáveis obrigatórias em produção

| Variável | Ambiente | Uso | Segredo? | Como gerar / validar |
|---|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | produção, preview, dev | URL do projeto Supabase (`https://<project>.supabase.co`) | não | copia do dashboard Supabase. Em produção deve começar com `https://`. Sem ela o app entra em modo de demonstração local. |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | produção, preview, dev | chave anon/publishable para Autenticação; nunca `service_role` | não | copia do dashboard Supabase. Se a chave carrega papel `service_role`, o arranque para em produção. |
| `APP_SESSION_SECRET` | produção | assina tokens de sessão e CSRF (cookies + header `x-csrf-token`) | **sim** | `openssl rand -base64 48`. Mínimo 32 caracteres, não previsível. Em produção sem segredo forte o app não inicia. |
| `APP_ALLOWED_ORIGINS` | produção | allowlist exata de origens para operações mutáveis (sem wildcard, sem barra final) | não (mas mantenha em gerenciador de segredos) | ex: `https://radisson.internal,https://staging.radisson.example`. Complementa a origem do app. |

## Variáveis recomendadas / complementares

| Variável | Ambiente | Uso | Segredo? | Observação |
|---|---|---|---|---|
| `NEXT_PUBLIC_APP_URL` | produção, preview | URL canônica do app; usada na allowlist e nos relatórios CSP | não | sugere ao middleware como origem legítima. Um único site deve ter uma origem principal. |
| `APP_URL` | servidor (opcional) | alternativa a `NEXT_PUBLIC_APP_URL` | não | aceita o mesmo tratamento. Se ambas estão vazias, a allowlist depende das variáveis de ambiente da plataforma (ex: Vercel). |
| `AUTH_EMAIL_DOMAIN` | servidor | domínio interno usado para login por usuário e no relatório de auditoria | não | padrão `radisson.local` se não definida. Ajustar no painel do projeto. |
| `APP_RATE_LIMIT_SALT` | servidor | sal extra para pseudonimizar IPs e contas no rate limiter | recomenda-se segredo | sem ele o hasher deriva de `APP_SESSION_SECRET`; com ele o hash é independente. |
| `CSP_MODE` | servidor | `report-only` para observar violações antes de bloquear; qualquer outro valor = enforce | não | usar `report-only` temporariamente quando o deploy sofre uma violação legítima. Mudar de volta para enforce assim que corrigida. |
| `CSP_REPORT_URI` | servidor | destino dos relatórios de violação CSP | não | padrão `/api/csp-report` em produção; pode substituir por um endpoint externo. |
| `DATA_FILE` | dev, teste | caminho do JSON de demonstração local (modo de demonstração) | não | usado nos testes e no dev sem Supabase configurado. Não usar em produção. |
| `APP_ACCESS_PIN` | dev, demonstrativo | código de acesso de curta duração para demonstrações; **ignorado em produção** | não em produção (na verdade, deve estar ausente em produção) | em desenvolvimento é útil para teste rápido; em produção o app avisa no log de que ignora o PIN. Não usá-lo em produção. |
| `SUPABASE_SERVICE_ROLE_KEY` | servidor (admin) | chave de serviço usada **somente no servidor** pela Admin API do Supabase Auth na administração de usuários (criar conta já confirmada, banir/desbanir, definir senha após confirmar a senha atual), pela compensação de criação, pela captura agendada de snapshots (`getSystemStore`) e pelo script `npm run import:historico`. Nunca no navegador nem em requisições comuns de usuário. | **sim** | obtenha no dashboard (Project Settings → API → `service_role`). Sem ela, administração de usuários e troca de senha respondem 503, o cron de snapshots responde 503 e o script de importação recusa credencial de usuário. Nunca use prefixo `NEXT_PUBLIC_`. |
| `MCP_RESOURCE_URL` | produção, preview, dev | URL canônica do endpoint MCP (deve incluir `/api/mcp`; ex.: `https://<dominio-real>/api/mcp`) | não | obrigatória para habilitar OAuth MCP. Em produção exige `https://`. Use a URL canônica real do projeto na Vercel (não invente domínio). Sem ela, `/.well-known/oauth-protected-resource` responde 503 e tokens OAuth com `client_id` são recusados (401). Tokens de sessão comuns continuam funcionando. |
| `CRON_SECRET` | servidor + agendador | segredo que autoriza `GET/POST /api/analytics/snapshot/cron` via `Authorization: Bearer <segredo>` | **sim** | `openssl rand -base64 48`. Configure o mesmo valor no app e no agendador (Vercel Cron envia o header automaticamente a partir dessa variável). Sem ele o endpoint responde 503. |

## Variáveis definidas automaticamente / de plataforma

Estas não são configuradas manualmente; ajudam a detectar ambientes.

| Variável | Padrão de plataforma | Uso no app | Observação |
|---|---|---|---|
| `NODE_ENV` | `development` (Vite/Next local), `production` (build) | define se o PIN é ignorado e se o rate limiter falha fechado em produção | o arranque usa `NODE_ENV === 'production'` para desabilitar o PIN e ativar validações bloqueantes |
| `NEXT_RUNTIME` | definido pelo build de Render / Edge runtime | diferente de `nodejs` = execução Edge; o módulo de segurança não pode usar `node:crypto` | configuração lida pelo `instrumentation.ts` e `middleware.ts` |
| `VERCEL_PROJECT_PRODUCTION_URL` | ambiente Vercel (produção) | origem oficial de produção adicionada à allowlist | se o app mora no Vercel, essa variável predefinida complementa a allowlist |
| `VERCEL_URL` | ambiente Vercel (preview) | origem de preview adicionada à allowlist | em preview adicione explicitamente essa origem à `APP_ALLOWED_ORIGINS` quando testar mutações |
## Como gerar os valores

```bash
# Segredo de sessão (obrigatório em produção, recomenda-se em staging)
openssl rand -base64 48
# => string de ~64 caracteres

# Confirmar que a chave Supabase é publishable e não service_role
# (ver manualmente no painel: Authentication → API keys → chave anon/publishable)
# O arranque já rejeita automaticamente chaves publicadas com role service_role.
```

## Regras de segurança para variáveis

- Nenhum segredo pode ter o prefixo `NEXT_PUBLIC_`. Se foi versionado com esse prefixo,
  **rotacione imediatamente** e remova o histórico comprometido.
- `APP_SESSION_SECRET` deve ser diferente por ambiente (dev ≠ staging ≠ produção). Não reutilizar.
- `APP_ALLOWED_ORIGINS` mudou em staging: inclua a origem de staging (frequentemente um subdomínio
  ou domínio de revisão da Vercel) e, se usar o mesmo projeto Supabase de staging, a URL lá.
- `APP_ACCESS_PIN` deve estar ausente do ambiente de produção; se presente, o arranque emite um
  aviso, mas não é bloqueante — remova o valor do ambiente de produção como parte do deploy.
- `SUPABASE_SERVICE_ROLE_KEY` é usada apenas no servidor: administração de usuários e troca da
  própria senha (Admin API do Supabase Auth em `lib/supabase/admin.ts` / `lib/api/user-admin.ts`),
  compensação quando o registro no banco falha, captura agendada de snapshots (`getSystemStore`) e
  script de importação histórica. Ela nunca é enviada ao navegador, nunca tem prefixo
  `NEXT_PUBLIC_` e nunca atende consultas comuns de usuário nem o MCP (que usam sempre o access
  token do usuário e RLS). O pipeline de API continua usando o token do usuário para RPCs e
  leituras; a chave de serviço só é usada nas operações administrativas explícitas. Mantenha-a
  apenas no gerenciador de segredos do deploy (Vercel/CI), jamais em `.env` versionado.
- `CRON_SECRET` deve ser diferente por ambiente e nunca ter prefixo `NEXT_PUBLIC_`. O agendador
  envia o header `Authorization: Bearer <segredo>`; a comparação é em tempo constante.

## Onde o código lê cada variável

| Variável | Arquivo principal | Efeito |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | `lib/supabase/env.ts`, `lib/supabase/rest.ts`, `lib/security/headers.ts`, `components/app-provider.tsx` | conexão Supabase no servidor e no cliente; sem elas, modo de demonstração local |
| `SUPABASE_SERVICE_ROLE_KEY` | `lib/supabase/rest.ts`, `lib/supabase/admin.ts`, `lib/api/user-admin.ts`, `lib/store/index.ts` (`getSystemStore`), `scripts/import-historico.ts` | Admin API para administração de usuários, banimento/desbanimento e troca de senha; compensação de criação; captura agendada de snapshots e importação histórica; nunca no navegador nem exposta ao cliente |
| `MCP_RESOURCE_URL` | `lib/mcp/oauth.ts`, `lib/mcp/auth.ts` | resource canônico do MCP: metadados RFC 9728 e exigência de `aud` para tokens OAuth; sem valor válido, falha fechada |
| `CRON_SECRET` | `app/api/analytics/snapshot/cron/route.ts` | autoriza a captura diária de snapshots via `Authorization: Bearer` |
| `APP_SESSION_SECRET` | `lib/security/config.ts` | assinatura de sessão e CSRF; sem segredo forte o arranque falha em produção |
| `APP_ACCESS_PIN` | `lib/auth.ts`, `lib/security/config.ts` | habilita acesso por PIN apenas quando `NODE_ENV !== 'production'` |
| `APP_ALLOWED_ORIGINS`, `NEXT_PUBLIC_APP_URL`, `APP_URL`, `VERCEL_PROJECT_PRODUCTION_URL`, `VERCEL_URL` | `lib/security/config.ts` | composição da allowlist de origens para mutações |
| `APP_RATE_LIMIT_SALT` | `lib/security/request.ts` | sal extra do hasher de rate limit (pseudônimo de IP/contas) |
| `CSP_MODE`, `CSP_REPORT_URI` | `middleware.ts`, `lib/security/headers.ts` | modo CSP (enforce/report-only) e endpoint de relatório |
| `DATA_FILE` | `lib/store/json-store.ts` | caminho do arquivo JSON de demonstração local; não usado em produção |
| `AUTH_EMAIL_DOMAIN` | `app/login/actions.ts` | domínio usado para converter login por usuário em e-mail de autenticação Supabase |
| `NODE_ENV`, `NEXT_RUNTIME` | `instrumentation.ts`, `middleware.ts`, componentes e `lib/security/config.ts` | comportamento de runtime e ativação das validações bloqueantes |

### Administração de usuários, permissões e troca de senha

As migrations `0017_user_administration.sql` e `0018_role_permissions.sql` (aplicar nesta ordem,
depois de `0001`–`0016`, primeiro em staging) habilitam:

- tela `/usuarios` e rotas `/api/users*` exclusivas de owner/admin (matriz de papéis editável
  somente pelo owner; owner fixo);
- criação de usuários já confirmada no Supabase Auth (`email_confirm: true`, sem e-mail de
  convite), com senha temporária e troca obrigatória no primeiro acesso (`/alterar-senha`);
- RPCs `SECURITY DEFINER` que revalidam no banco sessão ativa (`is_active_user`), papel,
  permissões dinâmicas (`has_app_permission`) e auditoria em `audit_logs`;
- `SUPABASE_SERVICE_ROLE_KEY` usada pelo servidor apenas para criar/banir/desbanir/remover a
  conta no Auth e atualizar senha depois de conferir a senha atual. Se a chave faltar, essas
  operações respondem 503; o restante do app continua usando a chave publishable e o token do
  usuário.

Nunca exponha a chave de serviço ao navegador nem a use como fallback para consultas de usuário
ou MCP. Todas as rotas de API e o MCP continuam autorizando com o token do usuário e RLS no
banco.

### Captura agendada de snapshots

O arquivo `vercel.json` registra um cron diário (`0 9 * * *`) para
`/api/analytics/snapshot/cron`. O endpoint:

- recebe `GET` (Vercel Cron) ou `POST` (agendador externo);
- exige `Authorization: Bearer $CRON_SECRET` (comparação em tempo constante);
- calcula todos os indicadores no servidor a partir de reservas, pagamentos e valores legados;
- grava via `capture_event_metric_snapshots`, executável apenas por `service_role` (migration 0007).

Fora da Vercel, agende o mesmo endpoint com `curl -H "Authorization: Bearer $CRON_SECRET"`.
O endpoint manual `POST /api/analytics/snapshot` continua disponível para um usuário autenticado,
mas também usa o papel de sistema no servidor para gravar.

## Inspeção do arranque (dev e produção)

O arquivo `instrumentation.ts` executa `assertSecurityConfig()` no boot. Em produção, qualquer
problema bloqueante trava o servidor (falha segura); em desenvolvimento apenas avisa.
Os achados revelados são:

- `public_secret_prefix` / `service_role_public` / `publishable_is_service_role` → críticos (bloqueiam em produção se violado).
- `supabase_missing` → crítico em produção (faltam as chaves do Supabase).
- `pin_ignored_in_production` → aviso (se `APP_ACCESS_PIN` presente em produção).
- `session_secret_missing` → crítico em produção (sem `APP_SESSION_SECRET`).
- `origins_missing` → crítico em produção (sem `APP_ALLOWED_ORIGINS`/`NEXT_PUBLIC_APP_URL`).
- `supabase_not_https` → crítico em produção.
- `service_role_present` → aviso de manutenção.

Exemplo de execução local para validar o arranque:

```bash
# Produz o build (que para se houver achado bloqueante em produção simulado)
npm run build
# Ou validação isolada de tipos/arranque
npx tsc --noEmit
```

## Legado de `.env.example`

Como `.env.example` não pôde ser editado neste ambiente, a tabela acima é a fonte de verdade.
Crie ou atualize `.env.local` para desenvolvimento copiando os nomes e preenchendo os valores
locais (Supabase dev, segredo de demonstração, sem PIN em produção).

Para ambientes manejados externamente (Vercel, Supabase Edge, CI), copie apenas os nomes das
variáveis da tabela e cole os valores reais no gerenciador de segredos. Nunca versione os valores.
