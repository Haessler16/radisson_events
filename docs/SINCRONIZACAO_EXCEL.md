# Sincronização automática das planilhas (Natal e Réveillon)

> Implementação no navegador, sem Microsoft Graph, sem serviço do Windows e sem
> agente local. A leitura acontece na máquina da recepção, via File System Access
> API, sobre a biblioteca do SharePoint sincronizada pelo OneDrive.

## 1. Auditoria da arquitetura encontrada

Antes da implementação, o fluxo de importação existente era:

| Peça | Arquivo | Observação |
|---|---|---|
| Parser de Excel | `lib/import/parse.ts` (`parseImportSheet`) | Detecta cabeçalho, mapeia colunas, sinaliza linhas em `ok`/`review`/`duplicate`/`error`, preserva `paidCents = null` quando vazio e mantém `totalCents` original. |
| Índice de duplicidade | `buildExistingImportIndex` (mesmo arquivo) | Códigos de reserva e nome+evento+valor. |
| Commit atômico | `lib/store/types.ts` (`commitImport`) → `SupabaseStore.commitImport` / `JsonStore.commitImport` | Supabase usa a função `import_reservations_batch` (migration `0002`, endurecida na `0003`): reservas, pagamentos, lote e auditoria na mesma transação, com idempotência por chave. |
| Rota existente | `app/api/import/route.ts` | `POST /api/import`, autenticada, CSRF/Origem, rate limit `import:commit` 10/h, body JSON de até 2 MB. |
| UI manual | `app/(painel)/importar/page.tsx` | Upload → pré-visualização → confirmação. Não foi alterada. |
| Histórico | `import_batches` + `audit_logs` | Leitura autenticada; escrita exclusivamente pela função `SECURITY DEFINER`. |

Consequências relevantes:

- O servidor **já** garante importação atômica por arquivo e idempotência
  (`p_idempotency_key`), então a sincronização não precisou de um importador novo.
- O acesso ao Supabase continua exclusivamente no servidor (RLS com o token da
  sessão). Nenhuma chamada ao Supabase foi adicionada ao navegador.
- A rota manual valida o corpo com `importCommitSchema`; o caminho automático
  reutiliza o mesmo schema.
- Não havia suporte a hash de arquivo nem a "não sobrescrever reservas já
  existentes" no parser: o parser considera duplicidade por código/nome+valor,
  o que não cobre edição de linha já importada. Isso foi tratado na camada de
  sincronização (seção 3), sem tocar no parser.

## 2. O que foi implementado

### Navegador

| Arquivo | Papel |
|---|---|
| `lib/import/sync.ts` | Constantes das pastas/arquivos, validação de nome e assinatura XLSX, SHA-256, chave de idempotência determinística e `planSyncImport` (preservação de reservas existentes). |
| `lib/sync/fs.ts` | File System Access API: `showDirectoryPicker`, validação da estrutura, `queryPermission`/`requestPermission`, estabilidade do arquivo, mensagens amigáveis. |
| `lib/sync/db.ts` | IndexedDB (`radisson-planilhas`): handle da pasta, metadados e estado por arquivo. |
| `lib/sync/engine.ts` | Leitura → estabilidade → SHA-256 → curto-circuito por hash → `POST /api/import/sync` → registro do resultado. |
| `components/sync/sync-provider.tsx` | Estado, gatilhos de abertura/visibilidade/foco/conexão, controle de concorrência e registro do resultado. |
| `app/(painel)/sincronizacao/page.tsx` | Tela de configuração, estado, botões e datas de verificação. |

O `SyncProvider` é montado em `app/(painel)/layout.tsx`, então a verificação
automática acontece em qualquer página do painel (não só na tela de
sincronização).

### Servidor

| Arquivo | Papel |
|---|---|
| `app/api/import/sync/route.ts` | `POST /api/import/sync`: autenticação, CSRF/Origem, rate limit `import:sync` 20/h, limite de **4 MB por envio** (abaixo do teto de ~4,5 MB da hospedagem), assinatura XLSX, SHA-256 calculado no servidor, coerência arquivo ↔ evento, parsing com `parseImportSheet`, decisão com `planSyncImport` e gravação com `store.commitImport`. |
| `lib/security/request.ts` | `readBytesWithLimit` (corpo binário com limite). |
| `lib/domain/types.ts` | `ImportCommitInput.sync` (hash + tamanho do arquivo). |
| `lib/supabase/store.ts`, `lib/store/json-store.ts` | Registro complementar de auditoria `importacao_sincronizada` com o hash do arquivo, apenas quando `sync` está presente. |
| `components/shell.tsx`, `app/(painel)/auditoria/page.tsx` | Item de menu e rótulo da ação de auditoria. |

Nenhuma migration nova é necessária: o lote continua em `import_batches`, a
auditoria em `audit_logs` e a idempotência usa `import_batches.idempotency_key`
(índice único criado na `0003`).

## 3. Fluxo de uma verificação

1. **Gatilhos:** abertura do painel, retorno de visibilidade/foco, volta da
   conexão e o botão **Sincronizar agora**. Não existe timer: com a aba parada
   nada é lido, porque o navegador estrangula timers em segundo plano e não
   garante cadência. Gatilhos automáticos são limitados a uma leitura a cada
   20 s. Nunca com a sincronização desativada, nunca em paralelo (`runningRef`)
   e nunca com o navegador fechado.
2. **Permissão:** `queryPermission({ mode: 'read' })`. Se `prompt`/`denied`, a
   verificação para e a tela pede **Autorizar acesso**. `requestPermission` só é
   chamado no clique do botão, nunca automaticamente.
3. **Estrutura:** localiza `00 - CEIAS_2026/2026/1 - CEIA NATAL/...` e
   `00 - CEIAS_2026/2026/2 - CEIA REVEILLON/...`. Nomes de pasta/arquivo são
   comparados sem acento e sem caixa; a pasta pai também é aceita.
4. **Estabilidade:** lê tamanho + `lastModified` até duas leituras consecutivas
   iguais (4 tentativas, 700 ms). Arquivo vazio é tratado como placeholder do
   OneDrive e não é lido.
5. **Validação de conteúdo:** extensão `.xlsx` **e** assinatura ZIP (`PK\x03\x04`).
6. **Hash:** SHA-256 do arquivo. Se for igual ao da última versão processada,
   **nada é transmitido** — e uma pendência de revisão continua visível até a
   planilha ser corrigida (o estado não é apagado por "sem alterações").
7. **Servidor:** recalcula o hash, confere com o informado (409 em divergência),
   analisa a planilha com o parser existente e monta o plano.
8. **Plano:** linhas com erro bloqueante → o arquivo **inteiro** vai para
   revisão, nada é gravado. O **número de reserva** é a identidade: linha com
   código já existente no evento é **preservada**, mesmo que nome ou valor
   difiram. Sem código, o nome só identifica quando o valor também coincide; um
   mesmo nome com valor diferente não é importado nem descartado — a linha fica
   em **revisão visível** para conferência. O restante é enviado.
9. **Commit:** `commitImport` com chave de idempotência derivada de
   evento+arquivo+hash (`uuidFromDigest`). Reenvio da mesma versão retorna
   `replayed` sem duplicar nada.
10. **Registro:** `import_batches` + `audit_logs` (transação) e, adicionalmente,
    `importacao_sincronizada` com hash e tamanho. No navegador ficam apenas o
    estado por arquivo e as datas de verificação; o histórico de lotes é
    consultado no servidor (`/importar` e `/auditoria`).

### Falhas

Não há backoff nem nova tentativa agendada: a falha fica registrada nas
mensagens da tela e no indicador do menu até a próxima verificação, que
acontece ao reabrir o painel, ao voltar para a aba ou pela ação manual
(**Sincronizar agora** / **Reintentar**). É intencional: com o navegador aberto
o erro aparece na hora, e sem ele nenhum agendador rodaria. O histórico de
lotes continua disponível no servidor, em `/importar` e `/auditoria`.

## 4. Proteção de informação

- `paidCents` permanece `null` quando a planilha não informa pagamento (regra do
  parser); a linha vai para revisão.
- Nenhum pagamento, preço histórico ou valor é sobrescrito: reservas já
  existentes no evento são ignoradas pelo plano de sincronização. A identidade
  vem do número de reserva; nome igual com valor diferente fica em revisão em
  vez de ser tratado como a mesma reserva.
- Nenhuma reserva é excluída por desaparecer da planilha.
- Funcionários não são inventados; nomes fora do cadastro ficam sem vínculo.
- Códigos de reserva duplicados/ambíguos são reportados pelo parser e ignorados
  no commit.
- Origem, aba e linha (`source_file`, `source_sheet`, `source_row`) continuam
  gravadas pelo commit existente.
- Sem importação parcial: erro bloqueante em qualquer linha impede o lote.
- IndexedDB guarda somente o handle da pasta e metadados — **nenhum token ou
  credencial**.

## 5. Configuração na recepção (Windows + OneDrive)

1. Use **Chrome ou Edge** atualizado, com a aplicação em `https://` (produção)
   ou `http://localhost` (desenvolvimento). Em HTTP por IP de rede o navegador
   bloqueia a API.
2. Abra **Sincronização** no menu.
3. Clique em **Configurar pasta** e selecione
   `...\OneDrive - <organização>\...\00 - CEIAS_2026`.
4. Confira se as duas planilhas aparecem como "Sincronizada"/"Sem alterações".
5. Se após reiniciar o navegador aparecer "Aguardando autorização", clique em
   **Autorizar acesso** (o navegador não mantém a permissão entre sessões).
6. A verificação acontece ao abrir o painel e ao voltar para a aba; com a aba
   parada nada é lido. Para conferir na hora, use **Sincronizar agora**.

### Solução de problemas

| Sintoma | Causa provável | Ação |
|---|---|---|
| "Este navegador não oferece a File System Access API" | Firefox/Safari ou HTTP sem TLS | Usar Chrome/Edge em HTTPS ou localhost |
| "Planilha não encontrada" | pasta/arquivo renomeado | Configurar pasta novamente |
| "Arquivo indisponível localmente" | placeholder do OneDrive | Abrir a planilha no Excel e aguardar o download |
| "Revisão necessária" | linhas inválidas na planilha | Corrigir no Excel; a próxima alteração gera novo hash |
| Permissão revogada | usuário/política do navegador | Autorizar acesso ou configurar a pasta |

## 6. Limitações conhecidas

- A sincronização **adiciona** reservas; não atualiza reservas já importadas
  (proteção de pagamentos e preços históricos). Correções de linhas existentes
  devem ser feitas pela edição manual da reserva.
- Não remove reservas que saíram da planilha (requisito de segurança).
- Depende de uma aba da aplicação aberta e de foco/visibilidade: não há serviço
  em segundo plano, agendador no servidor nem verificação por relógio.
- O evento é resolvido pelo nome do arquivo (Natal/Réveillon). Renomear a
  planilha exige atualizar `SYNC_TARGETS` em `lib/import/sync.ts`.
- O envio só ocorre em mudança real de conteúdo (hash). Alterações que não
  mudam o arquivo (por exemplo, apenas o OneDrive re-sincronizando) não geram
  lote novo.
- O corpo aceito pela hospedagem é de ~4,5 MB; por isso o teto da
  sincronização é de **4 MB** (mesma constante no navegador e no servidor).
  Acima disso nada é transmitido e a tela mostra o tamanho e o limite. Para
  planilhas maiores, use a importação manual: o navegador lê o arquivo e envia
  apenas as linhas já validadas, sem o binário.
- Se o arquivo for editado enquanto a verificação roda, a estabilidade pode
  falhar e a leitura é repetida na próxima execução.

## 7. Verificação manual (checklist no Windows com OneDrive)

- [ ] Selecionar a pasta `00 - CEIAS_2026` em Chrome/Edge.
- [ ] Detectar as duas planilhas na tela de sincronização.
- [ ] Alterar uma célula no Excel, salvar e clicar **Sincronizar agora**: novo
      lote em `import_batches` e total importado coerente.
- [ ] Clicar novamente sem alterar o arquivo: "Sem alterações", nenhum envio.
- [ ] Fechar e reabrir o navegador: pasta recuperada; permissão pedida via
      **Autorizar acesso** quando necessário.
- [ ] Alterar uma célula, salvar, trocar de aba e voltar: a verificação roda ao
      recuperar o foco, sem precisar do botão.
- [ ] Confirmar que reservas não duplicaram e que pagamentos/preços continuam
      iguais após duas sincronizações.
- [ ] Confirmar que a importação manual (`/importar`) continua funcionando.
- [ ] Inserir uma linha inválida (total em branco): sincronização para em
      revisão, sem importar nada.
- [ ] Excluir uma linha da planilha: nenhuma reserva é removida do sistema.
