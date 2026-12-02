# OpenCode — continuação do projeto Radisson Eventos

## Contexto e decisões confirmadas
- Aplicação interna para gestão de reservas de Natal 2026 e Réveillon 2027 do Radisson Hotel Curitiba.
- Stack: Next.js App Router, TypeScript, Tailwind CSS, Framer Motion, Supabase (a implementar), deploy Vercel.
- Idioma obrigatório de toda a interface: português brasileiro (pt-BR).
- Acesso operacional compartilhado; funcionário responsável selecionado no cadastro. Não implementar login individual nesta fase.
- Estados: Aguardando pagamento, Pagamento parcial, Pago, Cancelado e Lista de espera.
- Importar os dois Excel entregues.
- Preços para novas reservas: Natal R$ 896,50 adulto / R$ 448,25 criança 7–12; Réveillon R$ 1.089,00 adulto / R$ 544,50 criança 7–12; 0–6 cortesia.

## Importante: dados históricos
A planilha Natal contém preços antigos de R$ 937,25 adulto e R$ 468,62 criança, diferentes do preço escolhido do PDF. Na migração, preservar os valores totais, pagos e saldos originais de cada linha. Não recalcular reservas importadas com o preço novo. Marcar registros importados como históricos e registrar a origem do arquivo. Investigar linhas com campos vazios ou texto como "aguardando pgto". Não assumir que campo vazio equivale a pagamento zero sem sinalizar.

## Frontend existente
O projeto entregue já contém um protótipo navegável em `app/page.tsx`:
- Dashboard com indicadores por evento e ranking;
- tabela de reservas com busca e filtros;
- formulário modal com cálculo automático;
- importador XLSX client-side;
- central de informações editável/copiar;
- identidade visual clara, elegante e responsiva.

Primeiro execute `npm install` e `npm run dev`, revise o código e preserve o que já funciona. Refatore em componentes menores antes de ampliar. Não substitua a identidade visual por um template genérico.

## Requisitos para a versão funcional
1. Persistência Supabase e atualização em tempo real ou revalidação consistente entre os computadores.
2. Modelagem relacional para eventos, funcionários, reservas, hóspedes/crianças, pagamentos e histórico.
3. Migração Excel com tela de pré-visualização, mapeamento/validação, detecção de duplicidade e relatório de erros antes de confirmar.
4. Valores monetários em centavos inteiros no banco; evitar cálculos com ponto flutuante.
5. Histórico de pagamentos como lançamentos, não apenas campo editável de valor pago.
6. Status derivado do saldo e estado de cancelamento/lista de espera, com possibilidade de ajuste administrativo auditado.
7. Dashboard: número de reservas, pessoas (adultos/crianças), faturamento previsto, recebido, saldo pendente, filtros por evento/período/funcionário.
8. Ranking de funcionários baseado em reservas válidas, excluindo canceladas; definir se lista de espera entra ou não (por padrão, não).
9. Central de informações com textos/FAQ editáveis e salvos no banco, botões copiar por bloco e copiar tudo.
10. Segurança: RLS em todas as tabelas, sem chaves service-role no cliente, validação Zod no servidor, logs de alterações e proteção de dados pessoais.
11. UX: confirmação ao cancelar/excluir, estados vazios, loading, feedback de sucesso/erro, acessibilidade por teclado, mobile/tablet.
12. Testes de cálculo: zero convidados, somente cortesia, meio ingresso, alteração de evento, pagamento parcial, pagamento maior que o total, cancelamento e registros históricos.

## Perguntas comerciais que não devem ser inventadas
- Se os preços informados incluem taxas ou se há taxa adicional por pessoa.
- Se o preço de criança de 7–12 anos é sempre exatamente 50% do preço adulto.
- Como classificar linhas incompletas da planilha e texto livre de pagamento.
- Se o desconto de 15% de hospedagem altera algum valor registrado da ceia (os materiais dizem desconto sobre diária, não ceia; não aplicar ao valor da ceia).

## Entregáveis esperados do agente
- Código modular, tipado e funcional;
- migrations SQL Supabase e políticas RLS;
- `.env.example` sem segredos;
- documentação de setup e deploy Vercel;
- relatório de importação e registros que precisam de revisão manual;
- testes automatizados de regras financeiras.
