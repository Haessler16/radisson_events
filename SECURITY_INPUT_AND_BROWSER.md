# SECURITY_INPUT_AND_BROWSER.md — Radisson Eventos

Proteção de conteúdo (XSS/HTML/JS injection), CSP, SSRF/URLs e segurança da importação Excel.

---

## 1. Auditoria de sinks de injeção

Busca global por `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `insertAdjacentHTML`,
`eval`, `new Function`, `document.write`, `setTimeout(string)`, Markdown/HTML dinâmico,
`href`/`src` vindos de dados e `window.open`.

**Resultado:**

| Local | Uso | Situação |
|---|---|---|
| `app/layout.tsx` | único `dangerouslySetInnerHTML`, com string **constante** (tema claro/escuro) | Mantido, agora com `nonce` e conteúdo não interpolado |
| Demais componentes | JSX com texto | React escapa automaticamente |
| `app/(painel)/informacoes/page.tsx` | conteúdo em `<textarea value=…>` e cópia via `navigator.clipboard` | Sem interpretação de HTML |
| `app/(painel)/auditoria/page.tsx` | estados em `<pre>{JSON.stringify(...)}</pre>` | Texto |
| `app/(painel)/importar/page.tsx` | download CSV via `Blob` | Neutralizado contra formula injection |
| `components/shell.tsx` | `href` de uma constante interna (`NAV`) | Não vem do usuário |
| Nenhum | `eval`, `new Function`, `innerHTML`, `document.write` | Não existem |
| Nenhum | URL fornecida pelo usuário usada em `href/src/navegação` | Não existem |

**Decisão:** não foi adicionado sanitizador de HTML nem dependência nova. A aplicação não
aceita HTML rico; texto de hóspedes, funcionários, observações e blocos informativos é
renderizado como texto. Se algum dia for necessário HTML enriquecido, usar sanitizador
mantido (ex.: DOMPurify no cliente **e** validação no servidor) antes de introduzir sinks.

**Verificação.** Teste `validação…` confirma que `<script>alert(1)</script>` e
`<img src=x onerror=alert(1)>` são aceitos como **texto** (string), não como marcação; nenhum
sink os interpreta. Testes de CSP garantem bloqueio de scripts sem nonce.

---

## 2. Content Security Policy

**Antes:** nenhuma CSP; qualquer script inline ou externo poderia executar.

**Implementação (`middleware.ts` + `lib/security/headers.ts`).**

- Nonce criptográfico por requisição (`crypto.getRandomValues`, 16 bytes → base64).
- Header de resposta `Content-Security-Policy` e header de request com o nonce (Next aplica o
  nonce aos próprios scripts; o script de tema recebe `nonce` explicitamente).
- Diretivas:
  - `default-src 'self'`
  - `script-src 'self' 'nonce-…' 'strict-dynamic'` (+ `'unsafe-eval'` **apenas** em dev, por
    causa do HMR)
  - `style-src 'self' 'unsafe-inline'` (Framer Motion/Tailwind aplicam estilos inline;
    documentado — scripts continuam sem inline)
  - `img-src 'self' data: blob:`, `font-src 'self' data:`
  - `connect-src 'self' https://<projeto>.supabase.co wss://<projeto>.supabase.co`
  - `media-src 'self'`, `worker-src 'self' blob:`, `manifest-src 'self'`
  - `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`,
    `frame-ancestors 'none'`
  - `upgrade-insecure-requests` (produção)
  - `report-uri /api/csp-report` (padrão em produção)
- `CSP_MODE=report-only` permite observar violações antes de bloquear; o padrão é **enforce**.
- Nenhuma origem externa arbitrária é permitida em `script-src`/`connect-src`.

**Verificação em runtime (dev server):**

```
content-security-policy: default-src 'self'; script-src 'self' 'nonce-…' 'strict-dynamic'
'unsafe-eval'; …; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
```

Todos os `<script>` renderizados (incluindo os do Next e o de tema) carregavam o mesmo nonce.
`POST /api/csp-report` aceita relatórios e responde `204`.

**Não verificado:** fluxo autenticado completo (login real e navegação por todas as páginas)
dentro de um navegador com console aberto, por falta de credenciais de teste. Ver
`SECURITY_TEST_REPORT.md`.

**Nota sobre nonce + `headers()`:** o layout raiz passou a ler `x-nonce`, o que torna a
renderização dinâmica (já era o caso das rotas do painel). O build de produção continua
funcionando.

---

## 3. Headers HTTP e segurança do navegador

Em `next.config.ts` (todas as rotas) e no middleware:

| Header | Valor |
|---|---|
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `X-Frame-Options` | `DENY` (compatibilidade; `frame-ancestors 'none'` é a regra principal) |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=()` |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Cross-Origin-Resource-Policy` | `same-origin` |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` **somente em produção** |
| `X-Powered-By` | removido (`poweredByHeader: false`) |

HSTS `preload` **não** foi ativado (exige verificar todos os subdomínios). `includeSubDomains`
deve ser confirmado com a operação de TI: se existir subdomínio apenas HTTP, remover o
parâmetro antes do deploy (ver guia).

Recursos: nenhum script/fonte externo; `connect-src` limitado ao próprio app + projeto
Supabase. SRI não se aplica (não há CDNs).

---

## 4. SSRF

Auditoria de `fetch`, `http(s).request`, `axios`, `new URL`, webhooks, importação por URL e
redirecionamentos:

- `lib/supabase/rest.ts`: `fetch` para `${SUPABASE_URL}/rest/v1/...` — destino **fixo de
  configuração**, nunca do usuário.
- `lib/client-api.ts`: `fetch` no navegador para rotas relativas do próprio app.
- `lib/supabase/*`: SDK Supabase para a URL configurada.
- Nenhuma rota aceita URL, webhook, avatar remoto ou importação por link.
- Nenhum redirecionamento iniciado pelo servidor.

**Conclusão:** não existe superfície SSRF. Nenhuma funcionalidade de busca externa foi criada.
Se no futuro for necessária, implementar allowlist de hosts, HTTPS obrigatório, bloqueio de
loopback/privados/link-local/IPv6 local/metadata (`169.254.169.254`), revalidação de DNS após
resolver e a cada redirect, limites de tempo/tamanho e validação de `Content-Type`.

---

## 5. Importações Excel/CSV

**Antes:** apenas extensão era verificada; sem limite de tamanho/linhas/abas; sem
idempotência; exportação CSV vulnerável a formula injection.

**Mudança.**

1. **Arquivo (cliente, `app/(painel)/importar/page.tsx`):**
   - extensão `.xlsx/.xls/.csv`;
   - MIME como sinal complementar (lista permitida);
   - arquivo vazio recusado; tamanho máximo **8 MB**;
   - mensagens de erro claras, sem stack.
2. **Parsing (`lib/import/parse.ts`):**
   - buffer vazio/tamanho excessivo recusado;
   - `XLSX.read` com `cellFormula: false` (fórmulas **nunca** são avaliadas),
     `cellHTML: false`, `cellNF: false`, `bookVBA: false`, `sheetRows` limitado;
   - máximo **3 abas** e **5.000 linhas**;
   - planilha malformada gera erro tratado no componente.
3. **Servidor:** toda linha é revalidada por Zod estrito (tipos, tamanhos, faixas,
   `≥ 1` convidado, valores monetários em centavos) antes de qualquer escrita; corpo limitado a
   2 MiB; máximo 2.000 linhas.
4. **Integridade/atomicidade/idempotência:**
   - uma única transação (`import_reservations_batch`) grava reservas, pagamentos, lote e
     auditoria — falha reverte tudo;
   - `idempotencyKey` único por lote + dedupe por origem (arquivo/aba/linha), código de reserva
     e nome+evento+valor;
   - lote registra usuário autenticado, funcionário ativo, arquivo, data, contagens, erros e
     resultado;
   - funcionário desconhecido **não** é inventado: linha fica sem vínculo e sinalizada;
   - valores desconhecidos não viram zero; totais históricos são preservados.
5. **Formula Injection:** `escapeCsvCell` prefixa `'` em células iniciadas por `=`, `+`, `-`,
   `@`, `\t`, `\r`; nome do arquivo baixado é sanitizado (`safeDownloadFileName`).
6. **Macros:** não há execução de macros/VBA; `bookVBA: false`.

**Verificação.** Testes de limites (arquivo vazio, 4 abas), neutralização de fórmulas,
idempotência no store, validação de linhas; testes existentes de parsing e importação
continuam passando (33 passando, 2 fixtures opcionais ausentes).

---

## 6. Dados pessoais na interface

- Nenhum dado de hóspede em URL (rotas usam IDs internos quando necessário).
- `localStorage` guarda apenas preferência de tema e o **id** do funcionário selecionado
  (atribuição visual; o servidor valida e não confia).
- Telefones são mascarados na auditoria (`sanitizeForAudit`).
- Snapshots exigem sessão autenticada; não há página pública.
