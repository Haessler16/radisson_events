# Relatório de importação e registros para revisão manual

Data: 01/12/2026  
Escopo: migração das planilhas de Natal 2026 e Réveillon 2027.

## 1. Situação dos arquivos entregues

Não foi localizado nenhum arquivo `.xlsx`/`.xls` do Radisson dentro do workspace
`/Users/macbookj/Documents/Projects/Radisson` nem nos diretórios acessíveis do projeto.

Por esse motivo:

- **Não foi executada uma importação real das duas planilhas originais.**
- A tela de importação foi implementada e testada com planilhas sintéticas que reproduzem a
  estrutura documentada (colunas C–M).
- As únicas reservas carregadas no modo demonstração são os seis registros históricos de exemplo
  que já existiam no protótipo. Elas estão marcadas como históricas e não devem ser tratadas como
  a carga oficial.

Para concluir a migração real:

1. Coloque os dois arquivos na máquina que acessa a aplicação.
2. Abra **Importar planilha**.
3. Confira o evento detectado, o funcionário padrão e o mapeamento de colunas.
4. Revise os avisos de pagamento vazio, texto livre, saldo divergente e duplicidade.
5. Baixe o relatório CSV antes de confirmar e guarde-o com o lote.

O evento é detectado pelo nome do arquivo: contém “reveillon”/“réveillon” → Réveillon; caso
contrário → Natal. A seleção pode ser corrigida na tela.

## 2. O que a importação preserva

- `total_cents`, valor pago e saldo original de cada linha.
- Origem: `is_historical = true`, `source = 'import'`, nome do arquivo, aba e linha.
- Texto original da coluna K em observações.
- Saldo informado em J em `legacy_due_cents` quando divergir do cálculo.
- Um lançamento em `payments` com origem `imported` para cada linha com valor pago.
- Sinalizações em `data_quality_flags` para revisão posterior.

Não há recálculo de reservas importadas com o preço novo. A tabela comercial nova é usada apenas
em reservas manuais, ou em um recálculo explícito de reserva histórica (com motivo e auditoria).

## 3. Registros de demonstração que precisam de revisão

Estes registros vieram do protótipo e servem apenas para validar a interface. Ainda assim, seguem
as pendências que o sistema sinaliza:

| Registro | Hóspede | Evento | Total original | Pago | Saldo | Pendência |
|---|---|---|---:|---:|---:|---|
| N-001 | Maria Vanessa de Souza | Natal | R$ 2.343,12 | R$ 1.171,56 | R$ 1.171,56 | Valor histórico acima da tabela nova (R$ 2.241,25); pagamento parcial; conferir data do pagamento |
| N-002 | Fabio M. Malagó | Natal | R$ 2.343,12 | R$ 1.171,56 | R$ 1.171,56 | Mesmo caso do N-001 |
| N-003 | Ana Paula Braga | Natal | R$ 1.793,00 | R$ 1.793,00 | R$ 0,00 | Sem número de reserva; observação “Lançado na avulsa”; confirmar vínculo |
| R-001 | Reinaldo Bento Lima | Réveillon | R$ 2.178,00 | R$ 1.089,00 | R$ 1.089,00 | Pagamento parcial; conferir data e forma |
| R-002 | Sarah Sztulman | Réveillon | R$ 1.089,00 | R$ 1.089,00 | R$ 0,00 | Sem pendência financeira; conferir telefone |
| R-003 | David Pelissari | Réveillon | R$ 2.178,00 | R$ 2.178,00 | R$ 0,00 | Sem telefone e sem número de reserva; confirmar identidade e origem “avulsa” |

Observações:

- As datas de pagamento dos registros históricos de demonstração foram presumidas a partir da data
  do registro. As planilhas não trazem uma coluna de data de pagamento.
- N-001 e N-002 usam os preços antigos (R$ 937,25 adulto e R$ 468,62 criança). O valor original foi
  mantido; a diferença para a tabela nova é apenas informativa.
- Nenhum texto “aguardando pgto” aparece nesses seis registros. Quando aparecer no arquivo real, a
  linha será marcada como `Revisar` e ficará sem lançamento automático de pagamento.

## 4. Validações aplicadas na pré-visualização

| Situação | Classificação | Ação padrão |
|---|---|---|
| Nome, valores e convidados consistentes | Pronto | Selecionada |
| Pagamento vazio | Revisar | Selecionada, sem lançamento automático |
| Pagamento em texto (“aguardando pgto”) | Revisar | Selecionada, sem lançamento automático |
| Saldo informado diferente de total − pago | Revisar | Mantém saldo original para conferência |
| Linha de lista de espera | Revisar | Importada como lista de espera; não entra no ranking por padrão |
| Funcionário desconhecido | Informativo | Será criado no cadastro |
| Numeração de reserva repetida | Duplicado | Não selecionada |
| Mesmo nome + evento + valor | Duplicado | Não selecionada |
| Total em branco ou não numérico | Erro | Bloqueada |
| Sem convidados | Erro | Bloqueada |
| Total zero com adultos/crianças pagantes | Erro | Bloqueada |

O servidor repete a validação e a checagem de duplicidade, mesmo que o cliente tenha sido
manipulado. A importação registra um lote em `import_batches` com totais, revisões, erros e
duplicidades.

## 5. Pendências comerciais que impedem automações adicionais

1. Os preços incluem taxas? Existe taxa adicional por pessoa?
2. O valor de criança de 7–12 anos é sempre exatamente 50% do adulto?
3. Qual é a regra oficial para classificar linhas incompletas e textos livres de pagamento?
4. O desconto de 15% de hospedagem pode afetar o valor registrado da ceia? Os materiais dizem que
   o desconto é sobre a diária; o sistema não aplica à ceia.

Enquanto essas respostas não existirem, o sistema não inventa taxas nem altera valores
historicamente registrados.

## 6. Como reproduzir os testes da importação

```bash
npm test
```

Os testes em `tests/import.test.ts` criam planilhas XLSX em memória com:

- valores em formato brasileiro (`R$ 2.343,12`);
- pagamento em texto (“aguardando pgto”);
- pagamento vazio;
- duplicidade de número de reserva;
- total em branco e linha sem convidados.

Os testes em `tests/store.test.ts` confirmam que uma importação histórica preserva o total antigo,
cria o lançamento de pagamento importado e ignora uma segunda tentativa duplicada.
