# Radisson Eventos

Aplicação interna para gestão de reservas dos eventos de fim de ano do Radisson Hotel Curitiba.
Interface em português brasileiro, com acesso restrito à equipe operacional.

## Stack

- Next.js 15 (App Router), React 19 e TypeScript
- Tailwind CSS, Framer Motion e lucide-react
- Zod para validação no servidor
- Supabase (Postgres, Auth e RLS) para persistência compartilhada
- Leitura de planilhas XLSX no navegador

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

| Variável | Uso |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | URL do projeto Supabase |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Chave pública usada no login |
| `SUPABASE_SERVICE_ROLE_KEY` | Chave de servidor, usada apenas em operações administrativas |
| `AUTH_EMAIL_DOMAIN` | Domínio interno para login por usuário (opcional) |
| `APP_SESSION_SECRET` | **Obrigatório em produção**: assina o token CSRF. Gere com `openssl rand -base64 48` |
| `APP_ALLOWED_ORIGINS` | **Obrigatório em produção**: origens oficiais exatas para operações mutáveis |
| `NEXT_PUBLIC_APP_URL` | URL canônica do app (complementa a allowlist) |
| `APP_ACCESS_PIN` | Acesso por PIN **somente em desenvolvimento**; ignorado em produção |

A `SUPABASE_SERVICE_ROLE_KEY` ignora as políticas de acesso do banco. Ela deve existir somente no
servidor, nunca com prefixo `NEXT_PUBLIC_` e nunca no navegador.

### Banco de dados

Execute as migrations em `supabase/migrations/` no SQL Editor do Supabase, na ordem numérica, e
crie o usuário operacional em **Authentication → Users**. As migrations são necessárias antes de
usar a importação de planilhas.

## Funcionalidades

- Painel com indicadores dos eventos e das reservas.
- Cadastro, edição, cancelamento e lista de espera de reservas.
- Registro e exclusão de pagamentos, com histórico auditável.
- Importação de planilhas com pré-visualização, detecção de duplicidades e relatório.
- Sincronização automática das planilhas de Natal e Réveillon a partir da pasta local do OneDrive
  (Chrome/Edge, verificada ao abrir o painel e ao voltar para a aba, com hash SHA-256 e
  preservação de reservas existentes).
- Cadastro de funcionários responsáveis.
- Central de informações e trilha de auditoria.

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
- RLS por operação e papéis (`admin`/`operator`); auditoria append-only com usuário
autenticado (`actor_user_id`), funcionário operacional e `request_id`.
- CSP com nonce, HSTS, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy` e
`Permissions-Policy`.
- Importação com limites de arquivo/linhas/abas, sem avaliação de fórmulas, atômica e
idempotente; exportação neutraliza CSV Formula Injection.
- Validação Zod estrita e limites de corpo no servidor; erros não expõem detalhes internos.
- Chaves e credenciais ficam fora do repositório (`NEXT_PUBLIC_*` para segredos bloqueia o boot).

Detalhes e checklist: [`SECURITY_DEPLOYMENT_GUIDE.md`](SECURITY_DEPLOYMENT_GUIDE.md).
Auditoria e riscos residuais: [`SECURITY_AUDIT.md`](SECURITY_AUDIT.md).

### Banco de dados e migrations

Aplique `supabase/migrations/0001`, `0002`, `0003` e `0004` na ordem. A `0003` cria papéis, a
matriz de RLS, a auditoria append-only e o rate limiter; contas já existentes são promovidas a
`admin` para preservar a operação. A `0004` permite atualizar reservas já importadas quando o
mesmo arquivo/aba é reenviado, preservando totais, saldo legado e pagamentos.

## Documentação

Detalhes do processo de importação: [`docs/RELATORIO_IMPORTACAO.md`](docs/RELATORIO_IMPORTACAO.md).
Sincronização automática (configuração, limitações e checklist no Windows/OneDrive):
[`docs/SINCRONIZACAO_EXCEL.md`](docs/SINCRONIZACAO_EXCEL.md).

### Variáveis de ambiente

É a fonte de verdade quando `.env.example` não pôde ser editado: [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md).

### Verificação da migration 0003 em staging

Passo a passo para aplicar e confirmar a migration de segurança antes de produção: [`docs/STAGING_MIGRATION_0003.md`](docs/STAGING_MIGRATION_0003.md).

Os scripts de verificação (somente-leitura e comportamental) ficam em:
- [`supabase/verify/0003_security_verification.sql`](supabase/verify/0003_security_verification.sql) — consulta única; roda no SQL Editor ou via psql, sem alterar nada.
- [`supabase/verify/0003_security_behavioral.sql`](supabase/verify/0003_security_behavioral.sql) — teste transactivo com ROLLBACK; roda via psql em staging.
