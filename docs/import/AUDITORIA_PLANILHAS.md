# Auditoria das planilhas — Radisson Eventos 2026

## Resultado da leitura dos arquivos

Arquivos recebidos:
- `RESERVAS NATAL 2026(1).xlsx`
- `RESERVAS REVEILLON 2026(1).xlsx`
- `RESERVAS REVEILLON 2026.xlsx`

Os dois arquivos de Réveillon possuem conteúdo binário idêntico (mesmo SHA-256). Portanto, devem ser tratados como uma única fonte, nunca como duas importações.

Cada pasta de trabalho contém apenas a aba `Plan1`.

## Contagem reconciliada

| Evento | Reservas com nome | Adultos | Crianças 7–12 | Cortesias 0–6 | Total de convidados | Soma dos totais da planilha |
|---|---:|---:|---:|---:|---:|---:|
| Natal 2026 | 7 | 26 | 5 | 3 | 34 | R$ 26.081,79 |
| Réveillon 2026 | 7 | 14 | 1 | 1 | 16 | R$ 15.790,50 |
| **Total** | **14** | **40** | **6** | **4** | **50** | **R$ 41.872,29** |

A contagem de reservas considera somente linhas com nome de hóspede e dados de reserva. Não considera títulos, marcadores ou observações de cancelamento.

## Linhas que não podem virar reservas

- Natal: a linha `Lista de espera` é um cabeçalho/identificador de seção, não uma reserva.
- Réveillon: a linha que informa que uma reserva foi cancelada é um registro informativo de cancelamento, não uma nova reserva.
- O importador deve validar nome, quantidade de pessoas e conteúdo mínimo da linha; não basta encontrar qualquer texto na coluna de nome.

## Divergência de preço — bloqueio de validação

A planilha de Natal usa valores unitários implícitos de:
- Adulto: R$ 937,25
- Criança 7–12: R$ 468,62 (arredondamento de metade de R$ 937,25)

Porém, a migration inicial do Supabase define Natal com:
- Adulto: R$ 896,50
- Criança 7–12: R$ 448,25

Réveillon está alinhado entre planilha e migration:
- Adulto: R$ 1.089,00
- Criança 7–12: R$ 544,50

**Não alterar os totais históricos das reservas para forçar compatibilidade com o preço atual do evento.** Preservar `total_cents` exatamente conforme a planilha e marcar as reservas de Natal com flag de divergência de preço para revisão. Antes de alterar o preço padrão de Natal em `events`, confirmar com a gestão se R$ 937,25 é preço correto da planilha ou se há outro componente incluído.

## Qualidade dos pagamentos

- Há campos `VALOR PAGO` vazios: vazio significa desconhecido/não informado, não pagamento de R$ 0,00.
- Há texto `aguardando pgto` no campo de saldo; isso é status/observação, não valor monetário.
- Existem linhas em que `VALOR PAGO` e `Valor a ser cobrado` não parecem reconciliar com `TOTAL`. Exemplo: alguns registros de Réveillon têm pagamento igual ao total e saldo informado igual ao total.
- Importar pagamentos somente quando `VALOR PAGO` for um número positivo. Não criar pagamento para campo vazio ou texto.
- Preservar o saldo informado da planilha em `legacy_due_cents` somente quando for numérico e não negativo. Quando for texto, nulo ou contraditório, deixar `legacy_due_cents` nulo e adicionar `data_quality_flags`.
- Não inferir método nem data de pagamento a partir do texto livre.

## Funcionários

A planilha contém nomes de funcionários com variações de maiúsculas, espaços e acentos. Normalizar para fazer o vínculo com `employees`, sem alterar o texto original da fonte no relatório de importação.
- Variações como `CAIO`/`Caio`, `BRUNA`/`Bruna`, `GABRIEL RSVAS`/`Gabriel` e `Leandro ` precisam de regra explícita de mapeamento.
- Há reservas sem funcionário preenchido. Não atribuir a uma pessoa por suposição. Recomenda-se permitir `employee_id = NULL` para registros históricos sem responsável identificado.

## Identificadores de reserva

Os códigos TOTVS aparecem dentro de `OBSERVAÇÕES` em formatos variados (um código, dois códigos, texto com `RSV`, `RSVA`, etc.).
- Extrair códigos apenas quando houver padrão reconhecível.
- Se houver mais de um código na mesma célula, não concatenar como se fosse um único código. Guardar o texto original em `notes` e sinalizar revisão; idealmente criar tabela filha `reservation_booking_codes` se a aplicação precisar pesquisar cada código individualmente.
- Não descartar observações originais.

## Política de importação recomendada

1. Pré-visualizar as 14 reservas e permitir revisar flags antes de confirmar.
2. Registrar origem: arquivo, aba e linha.
3. Importar em transação no servidor (uma operação atômica por lote).
4. Usar chave de idempotência por evento + arquivo + aba + linha para impedir duplicação em reexecuções.
5. Criar `payments` apenas para valores pagos numéricos positivos.
6. Preservar total histórico, saldo legado numérico quando confiável, observações e contato.
7. Gravar `import_batches` com totais importados, ignorados, em revisão e erros.
8. Após importar, validar no banco: 7 reservas por evento, 14 no total, 50 convidados e soma histórica de R$ 41.872,29.
9. Não marcar o lote como concluído se a contagem divergir.

## Limites desta auditoria

Esta auditoria confirma a estrutura e os dados das planilhas anexadas. Ela não confirma que a importação já ocorreu no projeto Supabase conectado, nem valida credenciais ou execução remota no banco. Isso precisa ser testado no ambiente do projeto.
