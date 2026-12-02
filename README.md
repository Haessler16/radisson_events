# Radisson Eventos — Natal 2026 e Réveillon 2027

Aplicação interna do Radisson Hotel Curitiba para gestão de reservas das duas celebrações.
Interface em português brasileiro, acesso operacional compartilhado e valores monetários em
centavos inteiros.

## Stack

- Next.js 15 (App Router), React 19, TypeScript
- Tailwind CSS + Framer Motion + lucide-react
- Zod para validação no servidor
- XLSX para leitura das planilhas no navegador
- Supabase (Postgres + REST) para persistência compartilhada
- Deploy previsto na Vercel

## Executar localmente

```bash
npm install
cp .env.example .env.local
npm run dev
```

Acesse `http://localhost:3000`.

Sem variáveis do Supabase, a aplicação inicia em **modo demonstração local**:

- Os dados são persistidos em `.data/radisson.json` no servidor (não no navegador);
- Seis reservas históricas de exemplo são carregadas na primeira execução;
- O rodapé da barra lateral mostra “Demonstração local”;
- Esse modo serve para revisão e treinamento. **Não use em produção.**

Para zerar a demonstração, apague `.data/radisson.json` e recarregue a página.

## Variáveis de ambiente

| Variável | Obrigatória | Uso |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Produção | URL do projeto Supabase (pode ser pública) |
| `SUPABASE_SERVICE_ROLE_KEY` | Produção | Chave de servidor. **Nunca** use prefixo `NEXT_PUBLIC_` |
| `APP_ACCESS_PIN` | Produção | PIN compartilhado da recepção. Sem ele, o app fica aberto |
| `APP_SESSION_SECRET` | Recomendada | Segredo para assinar o cookie de sessão (mín. 32 caracteres) |
| `SUPABASE_URL` | Opcional | Alternativa a `NEXT_PUBLIC_SUPABASE_URL` no servidor |
| `DATA_FILE` | Opcional | Caminho alternativo para o JSON do modo demonstração |

A aplicação usa Supabase automaticamente quando `SUPABASE_URL` (ou
`NEXT_PUBLIC_SUPABASE_URL`) **e** `SUPABASE_SERVICE_ROLE_KEY` estão definidos. Caso contrário,
usa o armazenamento JSON local.

> A chave `service_role` ignora RLS. Ela é usada somente em rotas de API do servidor Next.js.
> Ela nunca é enviada ao navegador. Não existe `NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY`.

## Configurar Supabase

1. Crie um projeto no Supabase.
2. Abra **SQL Editor** e execute o conteúdo de
   [`supabase/migrations/0001_init.sql`](supabase/migrations/0001_init.sql).
   Isso cria tabelas, índices, triggers, políticas RLS, eventos, funcionários e a central de
   informações inicial.
3. Em **Project Settings → API**, copie:
   - `Project URL` → `NEXT_PUBLIC_SUPABASE_URL`
   - `service_role` (em “Project API keys”) → `SUPABASE_SERVICE_ROLE_KEY`
4. Defina `APP_ACCESS_PIN` e `APP_SESSION_SECRET`.
5. Reinicie o servidor local (`npm run dev`) ou faça novo deploy.

Não há dados de reservas no SQL inicial. As reservas reais entram pela tela **Importar planilha**
ou pelo cadastro manual.

### RLS

- RLS está habilitado em todas as tabelas.
- O papel `anon` não possui políticas: acesso direto com a chave anônima é negado.
- Existem políticas para `authenticated`, prevendo um eventual login operacional via Supabase
  Auth. Hoje o app não usa Supabase Auth; o servidor usa a service role.
- `audit_logs` não permite `update`/`delete` para `authenticated`.
- Telefones são mascarados nos logs de auditoria.

## Deploy na Vercel

1. Envie o repositório para o GitHub/GitLab.
2. Importe o projeto na Vercel (framework detectado: Next.js).
3. Configure as variáveis de ambiente de produção:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `APP_ACCESS_PIN`
   - `APP_SESSION_SECRET`
4. Faça o deploy. A aplicação ficará disponível em HTTPS; o cookie de sessão é `HttpOnly`,
   `SameSite=Lax` e `Secure` em produção.
5. Rode a migration no Supabase de produção **antes** de usar a aplicação.

Comandos úteis:

```bash
npm run typecheck
npm test
npm run build
```

## Regras comerciais aplicadas

| Evento | Adulto | Criança 7–12 | Criança 0–6 |
|---|---:|---:|---:|
| Natal 2026 | R$ 896,50 | R$ 448,25 | Cortesia |
| Réveillon 2027 | R$ 1.089,00 | R$ 544,50 | Cortesia |

- Todos os valores são inteiros em centavos (`89650`, `44825`, etc.).
- Crianças de 13 anos ou mais devem ser cadastradas como adultas.
- Reservas novas têm o total calculado no servidor a partir da tabela do evento.
- O desconto de 15% é aplicado **somente à diária** do pacote com hospedagem; **não** altera o
  valor da ceia.
- Taxas adicionais não foram implementadas porque não há regra inequívoca nos materiais.

### Status

O status é derivado, não um campo livre:

- `Cancelado` (cancelamento explícito) tem precedência;
- `Lista de espera` tem precedência sobre o cálculo financeiro;
- `Pago` quando recebido ≥ total (crédito é exibido quando há excesso);
- `Pagamento parcial` quando há algum pagamento menor que o total;
- `Aguardando pagamento` quando não há pagamento e o total é maior que zero;
- Somente cortesia (total zero com convidados) é `Pago`; zero convidados fica pendente de revisão.

Ajustes administrativos de status são permitidos, exigem motivo de pelo menos 5 caracteres e são
registrados na auditoria. Cancelamento e lista de espera também exigem motivo.

## Histórico financeiro

- `payments` é um livro de lançamentos; não existe campo “valor pago” editável na reserva.
- O total recebido é a soma dos lançamentos.
- Importações geram um lançamento de origem `imported` para cada linha com valor pago.
- Exclusão de lançamento é confirmada e auditada.
- Pagamentos maiores que o total são aceitos e mostrados como crédito, sem impedir a operação.

## Migração das planilhas

A tela **Importar planilha** faz a leitura da primeira aba no navegador e mostra:

- mapeamento automático de colunas, com ajuste manual;
- pré-visualização linha a linha;
- detecção de duplicidade contra o banco e dentro do arquivo;
- classificação em `Pronto`, `Revisar`, `Duplicado` e `Erro`;
- seleção individual ou em massa;
- relatório de importação em CSV;
- histórico de lotes importados.

Comportamento importante:

- O evento é detectado pelo nome do arquivo (`reveillon`/`réveillon` → Réveillon; demais → Natal),
  com possibilidade de correção.
- Colunas esperadas: C nome, D crianças 0–6, E crianças 7–12, F adultos, G hospedagem, H total,
  I pago, J a cobrar, K observações/reserva, L contato, M reserva feita por.
- Totais, pagos e saldos originais são preservados. Registros importados são marcados como
  históricos e guardam arquivo, aba e linha de origem.
- Campo de pagamento vazio ou texto como “aguardando pgto” **não** vira zero silenciosamente:
  fica sem lançamento e é sinalizado para revisão.
- Total em branco, sem convidados ou com pagantes e total zero bloqueiam a linha.
- Saldo informado divergente do calculado gera aviso e mantém o valor original em
  `legacy_due_cents`.
- O servidor revalida tudo com Zod e repete a checagem de duplicidade antes de gravar.

Detalhes e pendências: [`docs/RELATORIO_IMPORTACAO.md`](docs/RELATORIO_IMPORTACAO.md).

## Sincronização entre computadores

- A interface consulta `/api/state` ao abrir, ao voltar o foco para a aba e a cada 12 segundos.
- Toda mutação invalida e recarrega o estado.
- Não há WebSocket: a revalidação periódica é consistente para o volume operacional e evita
  complexidade de canais em tempo real. Se necessário, o próximo passo é Supabase Realtime.

## Estrutura do projeto

```text
app/
  (painel)/            dashboard, reservas, importar, funcionários, informações, auditoria
  api/                 rotas de leitura, sessão, reservas, pagamentos, importação, informações
components/            shell, provider, componentes de UI e de reservas
lib/
  domain/              tipos, preços, status derivado, resumo de pagamentos
  import/              leitura e validação das planilhas
  store/               interface, store JSON e dados iniciais
  supabase/            cliente REST e mapeamento do schema
  auth.ts              PIN e cookie de sessão assinado
  validation.ts        schemas Zod do servidor
supabase/migrations/   schema SQL + RLS + seed de referência
tests/                 testes de cálculo, importação e fluxo do store
docs/                  relatório de importação e pendências
```

## Testes

```bash
npm test
```

Cobrem: zero convidados, somente cortesia, meia entrada, mudança de evento, pagamento parcial,
pagamento maior que o total, cancelamento, lista de espera, ajuste de status, registros
históricos, leitura de valores em reais, duplicidade na importação e o fluxo completo do store
JSON (criação, pagamentos, evento, cancelamento e importação).

## Segurança e privacidade

- PIN compartilhado com cookie `HttpOnly` assinado por HMAC; sessão de 12 horas.
- Validação Zod em todas as rotas de escrita.
- Nenhuma chave de serviço no cliente.
- Auditoria de criação, edição, pagamentos, cancelamentos, ajustes de status, importação,
  funcionários e central de informações.
- Telefones mascarados nos logs; a reserva em si permanece protegida por RLS e pelo PIN.
- `robots: noindex` e interface sem links públicos.
- Recomendações para produção: PIN forte, segredo de sessão longo, Vercel Authentication ou
  outro SSO na frente do app, backups do Supabase e política de retenção de dados pessoais.

## Perguntas comerciais em aberto

Estas decisões **não** foram inventadas:

1. Os preços informados incluem taxas ou há taxa adicional por pessoa?
2. O valor de criança de 7–12 anos é sempre exatamente 50% do adulto?
3. Como classificar linhas incompletas da planilha e textos livres de pagamento?
4. O desconto de 15% de hospedagem altera algum valor da ceia? (Materiais indicam que é somente
   sobre a diária; o sistema não aplica à ceia.)
