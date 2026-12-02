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
| `APP_ACCESS_PIN` / `APP_SESSION_SECRET` | Acesso legado por PIN (opcional) |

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

- Login com Supabase Auth e sessão em cookies.
- RLS habilitado no banco; o cliente usa apenas a chave pública.
- Validação de dados no servidor em todas as rotas de escrita.
- Auditoria das principais operações.
- Aplicação marcada como `noindex`, sem links públicos.
- Chaves e credenciais ficam fora do repositório.

## Documentação

Detalhes do processo de importação: [`docs/RELATORIO_IMPORTACAO.md`](docs/RELATORIO_IMPORTACAO.md).
