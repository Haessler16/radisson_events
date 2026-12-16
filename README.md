# Radisson Eventos

Aplicação interna para gestão de reservas dos eventos de fim de ano do Radisson Hotel Curitiba.
Interface em português brasileiro, com acesso restrito à equipe operacional.

## Stack

- Next.js 15 (App Router), React 19 e TypeScript
- Tailwind CSS, Framer Motion e lucide-react
- Zod para validação no servidor
- Supabase (Postgres, Auth e RLS) para persistência compartilhada
- Leitura de planilhas XLSX no navegador

## Estrutura do projeto

```text
.
├── app/
│   ├── (painel)/          # páginas autenticadas (dashboard, reservas, mesas, eventos, análise, ...)
│   ├── api/               # route handlers (reservas, mesas, importação, MCP, sessão, ...)
│   └── login/
├── components/            # componentes de UI e domínio
├── lib/
│   ├── application/       # casos de uso, DTOs, serviços e repositórios de leitura
│   ├── domain/            # regras puras (preços, métricas, status, mesas)
│   ├── import/            # parsing e sincronização de planilhas
│   ├── mcp/               # servidor MCP somente leitura
│   ├── security/          # autenticação, CSRF, rate limit, headers, permissões
│   ├── store/             # modo demonstração (JSON)
│   ├── supabase/          # cliente, REST, repositórios e mappers
│   └── validation.ts
├── supabase/
│   ├── migrations/        # SQL versionado (0001 a 0014)
│   └── verify/            # scripts de verificação somente leitura
├── tests/                 # testes com node:test
├── docs/                  # documentação operacional, segurança e planejamento
└── scripts/               # utilitários (importação histórica)
```

## Executar localmente

```bash
npm install
cp .env.example .env.local
npm run dev
```

Acesse `http://localhost:3000`.

Sem as variáveis do Supabase, a aplicação inicia em **modo demonstração local**, com dados de
exemplo salvos no servidor. Esse modo serve para revisão e treinamento e **não deve ser usado em
produção**.

## Configuração

As variáveis são configuradas em `.env.local` (desenvolvimento) ou no painel do provedor de
deploy. Nunca versione arquivos com valores reais.

A fonte de verdade das variáveis de ambiente é
[`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md). O arquivo `.env.example` lista os nomes básicos.

A `SUPABASE_SERVICE_ROLE_KEY` ignora as políticas de acesso do banco. Ela deve existir somente no
servidor, nunca com prefixo `NEXT_PUBLIC_` e nunca no navegador.

## Banco de dados

Execute as migrations em `supabase/migrations/` no SQL Editor do Supabase, na ordem numérica, e
crie o usuário operacional em **Authentication → Users**. As migrations são necessárias antes de
usar a importação de planilhas e o módulo de mesas.

As migrations `0013_roles_and_permissions.sql` e `0014_event_tables_and_assignments.sql` introduzem
os papéis owner/admin/eventos/operator e as tabelas de mesas. Aplique-as primeiro em staging e
siga os guias em [`docs/deployment/`](docs/deployment/).

## Funcionalidades

- Painel com indicadores dos eventos e das reservas.
- Cadastro, edição, cancelamento e lista de espera de reservas.
- Registro e exclusão de pagamentos, com histórico auditável.
- Importação de planilhas com pré-visualização, detecção de duplicidades e relatório.
- Sincronização automática das planilhas de Natal e Réveillon a partir da pasta local do OneDrive.
- Cadastro de funcionários responsáveis.
- Central de informações e trilha de auditoria.
- Gestão de eventos, tipos de evento e edições, incluindo edições históricas.
- Análise de métricas por edição e comparação entre edições.
- Módulo de mesas (mapa, atribuição, check-in e status de ocupação).
- Servidor MCP somente leitura com sete ferramentas.

## Scripts

```bash
npm run dev        # ambiente local
npm run typecheck  # verificação de tipos
npm test           # testes automatizados
npm run build      # build de produção
```

## Segurança

Supabase Auth é o **único** mecanismo de login em produção. O PIN existe apenas em
desenvolvimento e nunca acessa o banco com service role.

- Sessão em cookies `HttpOnly`/`Secure`/`SameSite`; token CSRF vinculado à sessão.
- Validação de `Origin` por allowlist exata + token CSRF em toda operação mutável.
- Rate limiting distribuído (Postgres) no login e nas operações sensíveis.
- RLS por operação e papéis (`owner`/`admin`/`eventos`/`operator`); auditoria append-only.
- CSP com nonce, HSTS, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy` e
  `Permissions-Policy`.
- Importação com limites de arquivo/linhas/abas, sem avaliação de fórmulas, atômica e
  idempotente; exportação neutraliza CSV Formula Injection.
- Validação Zod estrita e limites de corpo no servidor; erros não expõem detalhes internos.

Detalhes e checklist: [`docs/security/SECURITY_DEPLOYMENT_GUIDE.md`](docs/security/SECURITY_DEPLOYMENT_GUIDE.md).
Auditoria e riscos residuais: [`docs/security/SECURITY_AUDIT.md`](docs/security/SECURITY_AUDIT.md).

## Documentação

### Importação e sincronização

- [`docs/import/RELATORIO_IMPORTACAO.md`](docs/import/RELATORIO_IMPORTACAO.md) — relatório da importação histórica.
- [`docs/import/SINCRONIZACAO_EXCEL.md`](docs/import/SINCRONIZACAO_EXCEL.md) — sincronização automática das planilhas.
- [`docs/import/AUDITORIA_PLANILHAS.md`](docs/import/AUDITORIA_PLANILHAS.md) — auditoria das planilhas de origem.

### Segurança

- [`docs/security/SECURITY_DEPLOYMENT_GUIDE.md`](docs/security/SECURITY_DEPLOYMENT_GUIDE.md) — deploy e checklist.
- [`docs/security/SECURITY_AUDIT.md`](docs/security/SECURITY_AUDIT.md) — auditoria de segurança.
- [`docs/security/SECURITY_CRITICAL_FIXES.md`](docs/security/SECURITY_CRITICAL_FIXES.md) — correções críticas.
- [`docs/security/SECURITY_API_HARDENING.md`](docs/security/SECURITY_API_HARDENING.md) — camada HTTP e API.
- [`docs/security/SECURITY_INPUT_AND_BROWSER.md`](docs/security/SECURITY_INPUT_AND_BROWSER.md) — CSP, XSS, SSRF e importação.
- [`docs/security/SECURITY_TEST_REPORT.md`](docs/security/SECURITY_TEST_REPORT.md) — relatório de testes de segurança.

### Implantação e migrations

- [`docs/deployment/STAGING_MIGRATION_0003.md`](docs/deployment/STAGING_MIGRATION_0003.md) — verificação da migration 0003.
- [`docs/deployment/STAGING_MIGRATION_0005.md`](docs/deployment/STAGING_MIGRATION_0005.md) — aplicação da migration 0005.

### MCP

- [`docs/mcp/FICHA_00_MCP_AUDIT.md`](docs/mcp/FICHA_00_MCP_AUDIT.md) — auditoria de arquitetura MCP.
- [`docs/mcp/FICHA_01_MCP_IMPLEMENTATION.md`](docs/mcp/FICHA_01_MCP_IMPLEMENTATION.md) — implementação da camada de leitura.

### Planejamento

- [`docs/planning/FICHAS_02_06_AUDIT_AND_PLAN.md`](docs/planning/FICHAS_02_06_AUDIT_AND_PLAN.md) — auditoria e plano das fichas 02 a 06.
- [`docs/planning/FICHA_02_ROLES_AND_PERMISSIONS.md`](docs/planning/FICHA_02_ROLES_AND_PERMISSIONS.md) — sistema de roles e permissões.

### Variáveis de ambiente

- [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md) — fonte de verdade das variáveis de ambiente.
