# SECURITY_TEST_REPORT.md — Radisson Eventos

**Data:** 2026-12-02
**Ambiente:** macOS, Node v24.22.2, Next.js 15.5.29 (dev/build local), projeto Supabase
configurado via `.env` (nenhuma credencial de teste foi usada).

---

## 1. Comandos executados e resultados

| Comando | Resultado |
|---|---|
| `npx tsc --noEmit` | **0 erros** (exit 0) |
| `npm test` (`node --test tests/*.test.ts`) | **35 testes, 33 passando, 0 falhando, 2 pulados** (fixtures `.xlsx` reais ausentes, skip esperado) |
| `npm run build` | **Sucesso** — 22 rotas, middleware 99.2 kB |
| `pnpm audit --prod` | **5 high, 2 moderate, 0 critical** (ver `SECURITY_AUDIT.md` §3) |
| Runtime `curl` (dev server :3100) | Headers, nonce, 401, 403 e CSP report conferidos (abaixo) |
| Navegador (preview) | `/login` renderizou e hidratou; 20/21 scripts com nonce; nenhuma violação de CSP |

### Testes automatizados de segurança (`tests/security.test.ts`)

| Teste | Cobre | Status |
|---|---|---|
| segredo de sessão: entropia/previsibilidade | H1 | ✅ |
| configuração: `NEXT_PUBLIC_*` com segredo é bloqueante | Fase 9 | ✅ |
| allowlist de origem (evil, subdomínio, sem Origin, `Sec-Fetch-Site`, GET) | H2 | ✅ |
| localhost apenas em desenvolvimento | H2 | ✅ |
| CSRF: token de sessão, double submit, token de outra sessão | H2 | ✅ |
| corpo: Content-Type, limite, caracteres de controle | M1/M3 | ✅ |
| validação estrita: campo extra, controle, tamanho, XSS como texto, valores, datas, import | M3 | ✅ |
| atribuição: headers não definem identidade/label; id inválido | H3 | ✅ |
| rate limiting: limite por janela e por identificador | H4 | ✅ |
| CSP/headers: diretivas restritivas, nonce, dev vs prod | M5 | ✅ |
| exportação: formula injection e nome de arquivo | M4 | ✅ |
| importação: arquivo vazio, limite de abas | H5 | ✅ |
| atribuição no store: funcionário inexistente/inativo, label do banco, auditoria | H3/H8 | ✅ |
| importação idempotente no store | H5 | ✅ |

Testes de regressão existentes (`store.test.ts`, `import.test.ts`, `finance.test.ts`) continuam
passando, incluindo criação/edição/cancelamento de reserva, pagamentos, preços e importação
histórica.

---

## 2. Verificações em runtime

Servidor: `PORT=3100 npm run dev` (NODE_ENV=development).

| Verificação | Resultado observado |
|---|---|
| `GET /login` | `200`, HTML com formulário "Acesso da equipe" |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `X-Frame-Options` | `DENY` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=()` |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self' 'nonce-…' 'strict-dynamic'; …; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` |
| Nonce | presente em **20 de 21** `<script>` (o restante é o polyfill `noModule` do dev overlay) |
| `GET /api/session` | `200` `{"required":true,"authenticated":false,"store":"supabase","method":"supabase"}` |
| `GET /api/state` sem sessão | `401` `{"error":"Sessão expirada ou não autenticada.","requestId":"…"}` com `Cache-Control: no-store` e `x-request-id` |
| `POST /api/info` com `Origin: https://evil.example.com` | `403` `{"error":"Origem da requisição não autorizada."}` (bloqueado no middleware) |
| `POST /api/csp-report` (sem Origin) | `204` (telemetria aceita, sem Origin) |
| Console do navegador | Nenhuma violação de CSP; fontes e scripts carregados `200` |

### Observação: aviso de hidratação do nonce (dev only)

O React 19 não serializa o atributo `nonce` para o cliente durante a hidratação (medida de
segurança do próprio React). Isso gera um aviso de *hydration mismatch* **apenas em
desenvolvimento** para o `<script>` de tema. Não há impacto funcional nem de segurança: o
script já foi executado a partir do HTML do servidor com o nonce válido, e o aviso não aparece
em builds de produção. `suppressHydrationWarning` foi aplicado ao elemento.

---

## 3. O que **não** foi testado (limitações)

1. **Login real no Supabase** (senha válida), callback, refresh de sessão e logout com conta
   real: não havia credenciais de teste e o pedido proíbe alterar credenciais de produção.
   Testado apenas o caminho não autenticado (401, redirecionamento, `/api/session`).
2. **RLS aplicado em banco real**: a migration `0003` foi revisada estaticamente e não foi
   aplicada (nenhuma migration foi executada, conforme a regra de não fazer mudanças sem
   autorização). O roteiro com dois usuários está em `SECURITY_DEPLOYMENT_GUIDE.md` §5.
3. **Rate limiter distribuído**: a função `consume_rate_limit` depende da migration `0003`;
   nos testes locais o fallback em memória foi exercitado. O caminho Postgres não foi
   executado.
4. **Importação real das planilhas**: 2 testes pulados por ausência das fixtures
   (`RESERVAS NATAL 2026.xlsx`, `RESERVAS REVEILLON 2026.xlsx`). O parser, os limites e a
   idempotência foram testados com planilhas sintéticas.
5. **HSTS** não é emitido em desenvolvimento (por design). A presença em produção foi testada
   por unidade (`staticSecurityHeaders(true)`), não em um domínio HTTPS real.
6. **Navegação autenticada sob CSP** (dashboard, reservas, importar com Framer Motion): a
   ausência de login impediu percorrer essas telas. O middleware aplica a mesma política a
   todas as rotas e o build inclui os mesmos chunks; recomenda-se uma passagem em staging
   observando `/api/csp-report`.

---

## 4. Roteiro manual recomendado antes de produção

1. Aplicar `0003` em staging e executar a matriz de RLS (dois usuários: admin/operator).
2. Login/logout reais; conferir `actor_user_id` e `request_id` em `audit_logs`.
3. Testar CSRF a partir de outra origem (deve 403) e sem `x-csrf-token` (deve 403).
4. Duplo clique em “Confirmar importação” → uma única importação (`replayed` na segunda).
5. Exportar relatório com um hóspede chamado `=1+1` → célula exportada com `'=1+1`.
6. Verificar `CSP_MODE=report-only` por 24 h em staging antes de enforce, se desejado.
