# Tarefa OpenCode — importar planilhas oficiais e concluir Radisson Eventos

## Contexto
Leia primeiro `docs/AUDITORIA_PLANILHAS.md` e `supabase/migrations/0002_historical_import_support.sql`.
O projeto já possui schema Supabase com `events`, `employees`, `reservations`, `payments`,
`import_batches`, `audit_logs`, `source_file`, `source_sheet`, `source_row`,
`legacy_due_cents`, `data_quality_flags`, `waitlist` e `canceled_at`.

Arquivos oficiais:
- `RESERVAS NATAL 2026(1).xlsx`
- `RESERVAS REVEILLON 2026(1).xlsx`
O arquivo `RESERVAS REVEILLON 2026.xlsx` é duplicata exata do segundo; não importar duas vezes.

## Objetivo
Entregar uma importação histórica confiável para Supabase e corrigir a UX/escopo sem reescrever
a arquitetura inteira.

## P0 — Importação correta
1. Parser deve ler a aba `Plan1`, reconhecer as colunas pelo cabeçalho e ignorar linhas de título,
   seção, lista de espera e cancelamento.
2. Preview deve exibir 14 reservas válidas, separadas por evento, com origem (arquivo/aba/linha),
   número de adultos/crianças/cortesias, total, pago, saldo, funcionário e flags de revisão.
3. Não importar uma linha só porque a coluna de nome contém texto. Validar mínimo de convidados
   e linha com estrutura de reserva.
4. Criar importação idempotente usando `(event_id, source_file, source_sheet, source_row)`.
5. Executar reserva, pagamentos, import_batch e audit log em transação atômica via Postgres RPC.
   Não fazer uma sequência de requests REST independentes que possa deixar dados parciais.
6. Importar `payments` somente para `VALOR PAGO` numérico positivo. Campo vazio não equivale a zero.
   Não inferir método ou data do pagamento.
7. Preservar `TOTAL` da planilha em centavos, sem recalcular pelo preço atual.
8. `legacy_due_cents`: gravar apenas quando saldo for numérico e válido. Texto, vazio ou inconsistência
   devem gerar flag de qualidade e manter o valor legado sem interpretação financeira automática.
9. Guardar observações e contato originais. Extrair código de reserva só com parser explícito; múltiplos
   códigos devem ser preservados como texto e marcados para revisão.
10. Funcionário não informado deve ficar sem vínculo (`employee_id = NULL` após migration 0002).
    Normalizar variações de nome com mapa explícito e sem inventar atribuições.
11. `import_batches` deve registrar total de linhas, importadas, ignoradas, em revisão e erros.
12. Testes para os dois arquivos reais, incluindo idempotência, linha de espera, cancelamento,
    campos monetários nulos/textuais, códigos múltiplos e funcionário ausente.

## P0 — Regra de preço confirmada pela gestão
O preço vigente de Natal é o que já está no Supabase: adulto R$ 896,50/criança R$ 448,25.
- Não alterar `events.adult_price_cents` nem `events.child_price_cents`.
- Para novas reservas, usar os preços de referência do Supabase.
- Para reservas importadas, preservar `total_cents` exatamente como aparece no Excel.
- Não recalcular reservas históricas com os preços atuais.
- Quando o valor histórico diferir do preço vigente, adicionar flag informativa em `data_quality_flags`
  (por exemplo `historical_price_differs_from_current`) sem bloquear a importação.
Réveillon permanece: adulto R$ 1.089,00/criança R$ 544,50.

## P1 — Dashboard e navegação
- Ocultar a seção/ranking de desempenho da equipe na interface, mas manter cálculo/domínio no código.
- Remover filtros de intervalo de criação e funcionário se não houver caso de uso operacional real.
- Manter filtro por evento.
- Priorizar KPIs de reservas, convidados, receita prevista, recebido, pendente e itens em revisão.
- Mostrar resumo por evento, últimas reservas e ação clara de criar reserva.
- Ao entrar/trocar de aba, disparar refresh silencioso do estado se a rota mudou. Manter refresh em foco,
  polling atual e refresh após mutações; evitar requests concorrentes.
- Não instalar TanStack Query em paralelo ao AppProvider atual. Só migrar se remover/substituir
  integralmente o cache/contexto atual.

## P1 — Supabase e segurança
- Aplicar migration 0002 em staging e testar rollback/backup antes de produção.
- Confirmar `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` e `SUPABASE_SERVICE_ROLE_KEY` no ambiente
  correto; service role apenas server-side, nunca `NEXT_PUBLIC`.
- Verificar Auth, RLS, sessão SSR e chamadas `/api/state` e `/api/import` no Vercel.
- Não tratar `x-actor-id`/`x-actor-label` como autenticação: é apenas atribuição operacional.
- Validar funcionário ativo em novas reservas/importações; histórico pode manter referência a funcionário
  inativo ou nulo.
- Não alterar registros históricos existentes durante a importação.

## Critérios de aceite
- Preview mostra 7 Natal + 7 Réveillon; não 8 por causa de rótulos.
- Commit no Supabase resulta em exatamente 14 reservas históricas e 50 convidados.
- Reexecutar o mesmo lote não cria reservas nem pagamentos duplicados.
- Totais históricos: Natal R$ 26.081,79; Réveillon R$ 15.790,50; total R$ 41.872,29.
- Valores pagos ausentes continuam desconhecidos, nunca convertidos em zero.
- Natal permanece sinalizado para revisão de preço.
- UI em português brasileiro; equipe/performance oculto, código preservado.
- Testes automatizados passam e relatório de importação documenta cada linha ignorada/em revisão.

## Não fazer
- Não inventar dados de hóspedes, pagamentos, funcionários, códigos ou datas.
- Não substituir os valores históricos pelo preço atual.
- Não importar a cópia duplicada de Réveillon.
- Não reescrever toda a aplicação nem adicionar um segundo sistema de cache.
