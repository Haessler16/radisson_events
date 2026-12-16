# Relatório de importação e registros para revisão manual

Atualizado em: 08/12/2026
Escopo: migração das planilhas de Natal 2026 e Réveillon 2027.

## 1. Status da importação

A importação real foi executada em **02/12/2026** e reexecutada em 07 e 08/12/2026 para
conferência de idempotência.

| Data | Arquivo | Linhas na planilha | Importadas | Ignoradas (duplicadas) | Em revisão | Erros |
|---|---|---:|---:|---:|---:|---:|
| 02/12/2026 | `RESERVAS NATAL 2026.xlsx` | 9 | 7 | 2 | 2 | 0 |
| 02/12/2026 | `RESERVAS REVEILLON 2026.xlsx` | 14 | 7 | 7 | 3 | 0 |
| 07/12/2026 | `RESERVAS NATAL 2026.xlsx` | 12 | 2 | 10 | 1 | 0 |
| 07–08/12/2026 | `RESERVAS REVEILLON 2026.xlsx` (6 execuções) | 15 | 0 | 15 | 0 | 0 |
| 08/12/2026 | `RESERVAS NATAL 2026.xlsx` (2 execuções) | 12 | 0 | 12 | 0 | 0 |

Resultado final: **16 reservas históricas**, sendo **9 do Natal** e **7 do Réveillon**. As
reexecuções não criaram duplicatas — a proteção por duplicidade e por chave de idempotência
funcionou como esperado.

Observações:

- “Em revisão” é um subconjunto das linhas importadas que recebeu alguma sinalização
  (`data_quality_flags`). A linha é importada normalmente e fica marcada para conferência.
- O arquivo do Réveillon tinha 14 linhas em 02/12 e 15 linhas a partir de 07/12 (uma linha foi
  acrescentada à planilha entre as execuções).
- As 2 linhas do Natal importadas em 07/12 correspondem a **Rosa Aparecida Pereira** e
  **Maria Luiza Carriao**.

## 2. Totais consolidados (preservados)

| Evento | Reservas | Total | Pago | Saldo |
|---|---:|---:|---:|---:|
| Natal | 9 | R$ 30.564,29 | R$ 14.280,87 | R$ 16.283,42 |
| Réveillon | 7 | R$ 15.790,50 | R$ 9.801,00 | R$ 5.989,50 |
| **Total** | **16** | **R$ 46.354,79** | **R$ 24.081,87** | **R$ 22.272,92** |

Nenhum valor importado foi recalculado com a tabela comercial nova. A tabela nova
(adulto Natal R$ 896,50 / criança R$ 448,25; adulto Réveillon R$ 1.089,00 / criança R$ 544,50)
é usada apenas em reservas manuais ou em recálculo explícito, com motivo e auditoria.

## 3. Registros que precisam de revisão

### 3.1 Sinalizações automáticas

| Evento | Hóspede | Total | Pago | Saldo | Responsável | Pendência |
|---|---|---:|---:|---:|---|---|
| Natal | Ana Paula Braga | R$ 1.628,00 | R$ 1.628,00 | R$ 0,00 | Bruna | Total histórico difere da tabela atual (informativo) |
| Natal | Lucimara Gimenes | R$ 4.078,80 | R$ 0,00 | R$ 4.078,80 | Amanda | Pagamento vazio; total histórico difere; hospedada, RSV 1091604886 |
| Natal | Jose´Maria Anson | R$ 4.034,25 | R$ 0,00 | R$ 4.034,25 | (vazio) | Pagamento vazio; responsável vazio; total histórico difere; nome com acento quebrado |
| Natal | Fabio M. Malagó | R$ 2.343,12 | R$ 1.171,56 | R$ 1.171,56 | Leandro | Pagamento parcial; total histórico difere |
| Natal | Maria Vanessa de Souza | R$ 2.343,12 | R$ 1.171,56 | R$ 1.171,56 | Leandro | Pagamento parcial; total histórico difere |
| Natal | Maria Luiza Carriao | R$ 2.689,50 | R$ 2.689,50 | R$ 0,00 | (vazio) | Funcionário não vinculado |
| Réveillon | Bella Vaie | R$ 1.089,00 | R$ 1.089,00 | R$ 0,00 | Bruna | Saldo informado divergente do cálculo (já quitada no sistema) |
| Réveillon | Sarah Sztulman | R$ 1.089,00 | R$ 1.089,00 | R$ 0,00 | Bruna | Saldo informado divergente do cálculo (já quitada no sistema) |
| Réveillon | José Maria Anson | R$ 4.900,50 | R$ 0,00 | R$ 4.900,50 | José Maria | Pagamento vazio; saldo em texto; múltiplos códigos (1091516464 e 1091516480) |
| Réveillon | Reinaldo Bento Lima | R$ 2.178,00 | R$ 1.089,00 | R$ 1.089,00 | Leandro | Pagamento parcial |

Contagem de sinalizações:

| Sinalização | Ocorrências |
|---|---:|
| `historical_price_differs_from_current` | 5 |
| `pagamento_vazio` | 3 |
| `saldo_divergente` | 2 |
| `funcionario_vazio` | 1 |
| `funcionario_nao_vinculado` | 1 |
| `saldo_texto` | 1 |
| `multiplos_codigos_reserva` | 1 |

### 3.2 Pendências por observação (sem sinalização automática)

Estas linhas estão com saldo em aberto e a observação original indica cobrança pendente, mas a
planilha não gerou flag automática. Recomenda-se conferir a origem do valor da coluna de pagamento:

| Evento | Hóspede | Total | Pago | Saldo | Responsável | Observação |
|---|---|---:|---:|---:|---|---|
| Natal | Claudia | R$ 4.034,25 | R$ 0,00 | R$ 4.034,25 | Bruna | “Aguardando responder forma de pgto para solicitar link” |
| Natal | Rosa Aparecida Pereira | R$ 1.793,00 | R$ 0,00 | R$ 1.793,00 | Bruna | “Aguardando pgto via link (Cliens)” |

### 3.3 Pontos de atenção adicionais

- **Possível duplicidade/erro de digitação:** existe um “Jose´Maria Anson” no Natal (sem telefone e
  sem responsável) e um “José Maria Anson” no Réveillon (com telefone e responsável). São eventos
  diferentes, então podem ser a mesma pessoa nas duas datas; confirmar antes de mesclar.
- **Valor elevado:** ISMAR SCHMIDIT está com total de R$ 7.620,25, integralmente pago. Confirmar a
  composição (adultos/crianças) da linha original.
- **Sem pendência financeira:** ISMAR SCHMIDIT, DAVID PELISSARI, MARCELO AVELINO e Antonio Hamada
  estão quitados e sem flags.

## 4. O que a importação preserva

- `total_cents`, valor pago e saldo original de cada linha.
- Origem: `is_historical = true`, `source = 'import'`, nome do arquivo e linha de origem.
- Texto original da coluna de observações.
- Saldo informado em `legacy_due_cents` quando divergir do cálculo.
- Um lançamento em `payments` com origem `imported` para cada linha com valor pago.
- Sinalizações em `data_quality_flags` para revisão posterior.

## 5. Validações aplicadas na pré-visualização

| Situação | Classificação | Ação padrão |
|---|---|---|
| Nome, valores e convidados consistentes | Pronto | Selecionada |
| Pagamento vazio | Revisar | Selecionada, sem lançamento automático |
| Pagamento em texto (“aguardando pgto”) | Revisar | Selecionada, sem lançamento automático |
| Saldo informado diferente de total − pago | Revisar | Mantém saldo original para conferência |
| Linha de lista de espera | Revisar | Importada como lista de espera; não entra no ranking por padrão |
| Funcionário desconhecido | Informativo | Registro fica sem vínculo para conferência |
| Numeração de reserva repetida | Duplicado | Não selecionada |
| Mesmo nome + evento + valor em outra origem | Duplicado | Não selecionada |
| Mesma origem já importada, sem mudanças | Sem alterações | Não selecionada |
| Mesma origem já importada, com mudanças operacionais | Atualizar | Selecionada; total, saldo e pagamentos preservados |
| Mesma origem com total, saldo ou pago divergente | Revisar (conflito financeiro) | Não selecionada; nenhum campo é alterado |
| Total em branco ou não numérico | Erro | Bloqueada |
| Sem convidados | Erro | Bloqueada |
| Total zero com adultos/crianças pagantes | Erro | Bloqueada |

O servidor repete a validação e a checagem de duplicidade, mesmo que o cliente tenha sido
manipulado. A importação registra um lote em `import_batches` com totais, revisões e duplicidades.

## 6. Pendências comerciais que impedem automações adicionais

1. Os preços incluem taxas? Existe taxa adicional por pessoa?
2. O valor de criança de 7–12 anos é sempre exatamente 50% do adulto?
3. Qual é a regra oficial para classificar linhas incompletas e textos livres de pagamento?
4. O desconto de 15% de hospedagem pode afetar o valor registrado da ceia? Os materiais dizem que
   o desconto é sobre a diária; o sistema não aplica à ceia.

Enquanto essas respostas não existirem, o sistema não inventa taxas nem altera valores
historicamente registrados.

## 7. Como reproduzir os testes da importação

```bash
npm test
```

Os testes em `tests/import.test.ts` criam planilhas XLSX em memória com valores em formato
brasileiro, pagamento em texto, pagamento vazio, duplicidade, total em branco e linha sem
convidados.

Os testes em `tests/store.test.ts` confirmam que uma importação histórica preserva o total antigo,
cria o lançamento de pagamento importado e reimporta a mesma origem sem duplicar pagamentos,
atualizando apenas os campos operacionais. A identidade de origem e as regras de atualização
também são cobertas por `tests/import-updates.test.ts`.

Os testes em `tests/real-sheets.test.ts` validam as planilhas reais e são executados quando os
arquivos `RESERVAS NATAL 2026.xlsx` e `RESERVAS REVEILLON 2026.xlsx` estão na raiz do projeto.
Sem os arquivos, esses dois testes são marcados como ignorados.
