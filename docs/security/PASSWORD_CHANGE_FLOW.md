# Troca obrigatória de senha — auditoria, recuperação e riscos

Documento operacional da Ficha de robustez do cambio obrigatório de contraseña
(rama `roles`). Não altera as migrations `0001`–`0016`.

## 1. Componentes e comportamento

| Componente | Responsabilidade | Falhas possíveis |
|---|---|---|
| `lib/supabase/admin.ts` | Fala com a Admin API do Supabase usando `SUPABASE_SERVICE_ROLE_KEY` somente no servidor. Atualiza a senha e, no mesmo `PUT`, grava a marca server-only `app_metadata.radisson_password_change_pending` quando a troca é obrigatória. Limpa a marca com `null` (a Admin API mescla `app_metadata`). | 503 se a chave/serviço não existir ou rede falhar; 404 usuário ausente; 409/422 validação; 502 resposta inválida. A marca só é gravada atômicamente com a senha nova. |
| `verifyCurrentPassword` (`lib/supabase/admin.ts`) | Confere e-mail + senha atual no endpoint público de token, sem cookies/sessão. | 400/401 = senha atual incorreta; 429 = rate limit; 503 = indisponibilidade. Não altera Auth. |
| `complete_password_change` (`0017_user_administration.sql`) | RPC `SECURITY DEFINER` executado com o token do próprio usuário. Exige `auth.uid()`, `is_active_user()` e a marca server-only em `auth.users.raw_app_meta_data`; sem marca, se `must_change_password=true` rejeita (impede limpar o bloqueio direto via PostgREST), e se já está `false` devolve `changed=false` (idempotente). Atualiza somente `user_roles.user_id = auth.uid()`. O trigger `user_roles_audit` registra `senha_definida`. | 401/403 sem sessão ativa/marca válida; erro de banco/rede; nunca aceita `user_id` como parâmetro. |
| `lib/api/user-admin.ts` | Orquestra: obtém a identidade da sessão, valida senha atual, atualiza Auth com a marca, chama o RPC e limpa a marca. Em falha do RPC, mantém a marca, audita `senha_alteracao_falha` e devolve `PASSWORD_CHANGE_PENDING`. `completeOwnPasswordChange` faz o reintento idempotente e audita `senha_alteracao_recuperada`. | Falha de Auth antes de atualizar senha: nada muda. Falha do RPC após Auth: senha nova permanece, `must_change_password` permanece `true`, marca permanece. Falha ao limpar marca após sucesso: apenas marca residual, sem bloquear. Falha ao inserir auditoria: log estruturado de fallback, sem senhas/tokens. |
| `POST /api/account/password` | Troca normal/primeiro acesso. Passa por origem confiável, sessão, CSRF, rate limit; é a única rota (junto com sessão e finalização) que atravessa o gate de senha obrigatória. | 401 sem sessão; 403 CSRF/origem/conta inativa; 400 senha atual incorreta; 429 limite; 503 Admin API/banco; 503 `PASSWORD_CHANGE_PENDING` após Auth atualizado. |
| `POST /api/account/password/complete` | Reintento de finalização. Não lê corpo, não aceita `userId`, não pede senhas. Exige sessão válida + CSRF, busca o usuário pelo `identity.userId` da sessão e só chama o RPC se a marca server-only existir. | 401 sessão expirada; 403 CSRF/origem; 409 se não há mudança pendente comprovada; 503 se Admin API/RPC falharem (marca preservada); 200 `{ ok, changed }` em sucesso ou repetição. |
| `lib/api.ts` | Gate central: enquanto `identity.mustChangePassword` for `true`, bloqueia todas as rotas normais com 403 `PASSWORD_CHANGE_REQUIRED`, exceto rotas com `skipPasswordChangeGate`. Inclui `code` público seguro no corpo de erro. | Sem identidade = 401; identidade ativa bloqueada = 403; não há como o cliente desligar o gate. |
| `lib/auth.ts` / `lib/supabase/request.ts` | Resolvem a identidade Supabase pelo token e consultam `get_my_access()`; `mustChangePassword` vem do banco, não do cliente. | Sessão ausente/expirada/inativa retorna `null` (fail-closed). |
| `app/alterar-senha/*` | Página server-side consulta `getServerPasswordChangeContext()`: se `mustChangePassword=true` e a marca server-only existe, mostra “Finalizar troca de senha” sem campos de senha. Se o `POST` normal retornar `PASSWORD_CHANGE_PENDING`, a UI troca para o modo de finalização e limpa os campos. | Sessão expirada no reintento mostra aviso e link para login; ao entrar com a nova senha o middleware volta a `/alterar-senha` e a marca reinicia o fluxo. |
| `lib/mcp/auth.ts` | `resolveAccess` consulta `fetchMyAccess` com token do usuário; se `mustChangePassword=true`, responde `{ ok: false, status: 401 }` sem emitir `AuthInfo`. | MCP permanece bloqueado enquanto a flag no banco for `true`. |

## 2. Cenários de falha e recuperação

1. **Auth atualiza a senha e o RPC falha**: o `PUT` da Admin API já gravou
   `password` + marca `app_metadata` no mesmo pedido. O servidor não reverte a
   senha, mantém `must_change_password=true`, audita a falha e devolve
   `PASSWORD_CHANGE_PENDING`. A UI oferece “Finalizar troca de senha”.
2. **A requisição cai depois do `PUT` do Auth**: a marca atômica já está no Auth.
   Ao recarregar `/alterar-senha` (mesma sessão) ou fazer login com a senha
   nova, a página detecta a marca e mostra o botão de finalização sem pedir a
   senha anterior.
3. **A sessão expira depois de atualizar Auth**: o login com a senha nova é
   aceito; `get_my_access()` segue indicando `mustChangePassword=true`, o
   middleware redireciona a `/alterar-senha`, a página detecta a marca e o
   botão finaliza usando a nova sessão + CSRF.
4. **Erro temporário no RPC durante o reintento**: a resposta mantém
   `PASSWORD_CHANGE_PENDING`, a marca e a flag permanecem; repetir a chamada é
   seguro.
5. **Reintento repetido**: primeira chamada bem-sucedida limpa a flag (RPC
   idempotente) e a marca. Chamadas seguintes retornam `{ ok: true, changed:
   false }` sem novo RPC nem nova auditoria de recuperação. Se a limpeza da
   marca falhou após o RPC, a chamada seguinte limpa a marca residual e também
   retorna `changed: false`.
6. **Usuário tenta finalizar sem ter alterado a senha**: a marca server-only não
   existe (não é editável via `user_metadata` nem pelo cliente Supabase), então
   o endpoint rejeita com 409; o RPC não é chamado. O usuário continua
   bloqueado até trocar a senha de verdade.
7. **Usuário tenta finalizar outra conta**: o endpoint não recebe identificador
   algum; usa `identity.userId`/token da sessão e o RPC só enxerga `auth.uid()`.

## 3. Auditoria

- Falha do RPC: linha em `audit_logs` com `action='senha_alteracao_falha'`,
  `entity_type='user_account'`, `request_id`, estágio, status seguro e
  `passwordChanged=true`/`recoverable`. Nunca grava senhas, tokens, mensagens
  internas do banco ou payloads.
- Recuperação efetiva: linha `senha_alteracao_recuperada` após o RPC retornar
  `changed=true`; o trigger de `user_roles` registra também `senha_definida`.
- Se o insert em `audit_logs` falhar (por exemplo, banco indisponível), o evento
  correspondente fica no log estruturado `securityLog` sem dados sensíveis.

## 4. Riscos residuais e limitações

- A recuperação depende da Admin API (`SUPABASE_SERVICE_ROLE_KEY`) disponível no
  servidor. Sem ela, o fluxo responde 503 e não libera acesso.
- O `app_metadata` é admin-only no Supabase Auth; se um operador com
  `service_role` gravar manualmente a marca, o comportamento equivale a uma
  alteração administrativa fora do app.
- Se o processo cair entre o `PUT` do Auth e o registro de falha, a marca atômica
  garante a recuperação, mas a linha de auditoria de falha pode não existir; a
  recuperação posterior ainda é auditada e o trigger registra `senha_definida`.
- Uma limpeza de marca que falhe após o RPC bem-sucedido deixa apenas um resíduo
  inofensivo em `app_metadata`, removido na próxima finalização.
- O RPC `complete_password_change` foi endurecido na própria `0017` (ainda não
  aplicada em remoto) para exigir a marca server-only, permanecendo idempotente e
  restrito a `auth.uid()`. As migrations `0001`–`0016` não foram tocadas e nada
  foi aplicado em Supabase remoto.
