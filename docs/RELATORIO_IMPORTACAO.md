# Relatório de importação e registros para revisão manual

Data: 02/12/2026  
Escopo: migração das planilhas de Natal 2026 e Réveillon 2026.

## 1. Arquivos oficiais

Os dois arquivos estão na raiz do projeto e foram lidos na íntegra:

- `RESERVAS NATAL 2026.xlsx` — aba `Plan1`, cabeçalho na linha 4, reservas nas linhas 5 a 11.
- `RESERVAS REVEILLON 2026.xlsx` — aba `Plan1`, cabeçalho na linha 4, reservas nas linhas 5 a 11.

O arquivo `RESERVAS REVEILLON 2026(1).xlsx` citado na auditoria é duplicata do segundo e não
deve ser importado novamente. O evento é detectado pelo nome do arquivo e pode ser corrigido
na tela antes de confirmar.

## 2. Contagem reconciliada

| Evento | Reservas | Adultos | Crianças 7–12 | Cortesias 0–6 | Convidados | Soma dos totais |
|---|---:|---:|---:|---:|---:|---:|
| Natal 2026 | 7 | 26 | 5 | 3 | 34 | R$ 26.081,79 |
| Réveillon 2026 | 7 | 14 | 1 | 1 | 16 | R$ 15.790,50 |
| **Total** | **14** | **40** | **6** | **4** | **50** | **R$ 41.872,29** |

Os testes `tests/real-sheets.test.ts` leem esses mesmos arquivos e verificam as 14 reservas,
os 50 convidados e os dois totais. A reexecução do mesmo lote não cria reservas nem pagamentos
duplicados (chave evento + arquivo + aba + linha).

## 3. Linhas que não viram reserva

| Arquivo | Linha | Conteúdo | Tratamento |
|---|---:|---|---|
| Natal | 41 | `Lista de espera` | Ignorada como cabeçalho de seção |
| Réveillon | 44 | `ROBERTO MENDES CANCELOU RESERVA DE CEIA NO SITE` | Ignorada como registro informativo de cancelamento |
| Ambos | linhas de total/rodapé sem nome | totais e células avulsas | Ignoradas |

O importador não cria reserva apenas porque a coluna de nome contém texto: valida convidados,
total e estrutura da linha.

## 4. Valores e pagamentos

- Totais históricos são preservados em `total_cents`, sem recálculo pelo preço atual.
- `VALOR PAGO` numérico positivo vira um lançamento `imported`; vazio ou texto não vira zero.
- O saldo da planilha só é gravado em `legacy_due_cents` quando é numérico e reconcilia com
  total − pago. Saldo textual, negativo ou contraditório fica nulo e recebe flag.
- Datas e formas de pagamento não são inferidas do texto livre.

| Situação na planilha | Flag | Ação |
|---|---|---|
| Pagamento vazio | `pagamento_vazio` | Revisar; sem lançamento |
| Pagamento em texto | `pagamento_texto` | Revisar; sem lançamento |
| Saldo em texto (`aguardando pgto`) | `saldo_texto` | Revisar; saldo legado nulo |
| Saldo ≠ total − pago | `saldo_divergente` | Revisar; saldo legado nulo |
| Vários códigos na mesma célula | `multiplos_codigos_reserva` | Revisar; nenhum código concatenado |
| Total histórico ≠ tabela vigente | `historical_price_differs_from_current` | Informativo; valor original mantido |
| Funcionário vazio | `funcionario_vazio` | Importa sem responsável (`employee_id` nulo) |
| Nome de funcionário fora do cadastro | `funcionario_nao_vinculado` | Revisar; sem vínculo |

## 5. Funcionários

Variações normalizadas por mapa explícito em `lib/domain/employees.ts`:
`CAIO`→Caio, `BRUNA`→Bruna, `GABRIEL RSVAS`→Gabriel, `Leandro `→Leandro, `Jose Maria`→José Maria.
Reservas sem funcionário ficam com `employee_id = null` (migration 0002) e nenhuma pessoa é
atribuída por suposição. Nomes desconhecidos não são criados automaticamente.

## 6. Preço de Natal — decisão da gestão

O preço vigente de Natal permanece o do Supabase: R$ 896,50 adulto e R$ 448,25 criança.
Nenhum preço de evento foi alterado. As reservas de Natal importadas preservam os totais do
Excel e recebem a flag informativa de divergência de preço histórico.

## 7. Migration 0002

`supabase/migrations/0002_historical_import_support.sql` contém:

- `employee_id` anulável em `reservations`;
- índice único por origem da importação;
- função `import_reservations_batch`, que grava reservas, pagamentos, lote e auditoria na mesma
  transação.

**A migration ainda não foi executada no projeto Supabase.** Aplicar primeiro em staging e
validar backup/rollback. A importação em Supabase usa **somente** a função transacional
`import_reservations_batch`: não existe caminho REST alternativo. Se a migration não estiver
aplicada, a tela retorna um erro explícito (HTTP 503) informando que a migration 0002 precisa ser
executada, e nenhum dado é gravado. Aplicar a migration antes de publicar a aplicação.

## 8. Pendências comerciais

1. Os preços incluem taxas? Existe taxa adicional por pessoa?
2. O valor de criança de 7–12 anos é sempre exatamente 50% do adulto?
3. Qual é a regra oficial para classificar linhas incompletas e textos livres de pagamento?
4. O desconto de 15% de hospedagem pode afetar o valor da ceia? (Materiais indicam que é somente
   sobre a diária; o sistema não aplica à ceia.)
