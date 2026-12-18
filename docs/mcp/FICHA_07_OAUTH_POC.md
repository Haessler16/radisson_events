# Ficha 07 — PoC OAuth 2.1 + Resource Server MCP (resultados)

| Campo | Valor |
|---|---|
| Proyecto | Radisson Eventos |
| Rama | `dev` (base `a8b4568`) |
| Fecha | 2026-12-17 |
| Entorno | Supabase local (CLI 3.5.0, GoTrue v2.199.0) + Next.js dev (`127.0.0.1:3000`) |
| Alcance | PoC local. Sin cambios en producción, sin deploy, sin migraciones remotas |
| Estado | **PoC técnicamente viable con cliente público pre-registrado + hook allowlist. Implementación completa de Ficha 07 bloqueada pendiente de decisión.** |

> Este documento no contiene secretos: no incluye access tokens, refresh tokens,
> contraseñas, claves de Supabase ni valores de `.env.local`. Los tokens y
> contraseñas de prueba vivieron solo en archivos temporales con modo `0600`.

---

## 1. Resumen ejecutivo

Se validó de punta a punta, en local, la arquitectura aprobada:

- **Supabase Auth OAuth 2.1 Server** como Authorization Server (AS).
- **`/api/mcp` de Next.js** como Resource Server (RS) vía Streamable HTTP.
- Authorization Code + **PKCE S256**, consentimiento, refresh con rotación y
  revocación de grant.
- **Audiencia (`aud`)**: sin hook Supabase emite `aud: "authenticated"` e ignora
  el parámetro `resource`. Con **Custom Access Token Hook + allowlist
  administrativa** se emite `aud: ["authenticated", <MCP_RESOURCE_URL>]` para un
  cliente público **pre-registrado** y se rechaza la audiencia arbitraria
  solicitada por el cliente.
- **Identidad y permisos**: el `sub` del token OAuth coincide con el usuario
  existente; el rol se lee de `public.user_roles` en cada request con el token
  del propio usuario; las herramientas leen con RLS y **sin service role**.
- **Metadatos**: PRM (`/.well-known/oauth-protected-resource`) y `401` con
  `WWW-Authenticate: Bearer ... resource_metadata="..."`.
- **Compatibilidad**: los tokens de sesión JWT existentes (sin `client_id`)
  siguen funcionando. Las 11 herramientas MCP no fueron modificadas.

Conclusión sobre audiencia: **DCR abierto + hook no es una solución segura de
audiencia**, porque DCR es anónimo y el hook no puede validar el `resource`
solicitado (Supabase lo ignora y no lo entrega al hook ni al consentimiento).
La solución segura verificada hoy requiere que solo clientes pre-registrado y
explícitamente allowlistados reciban la audiencia del MCP. Por tanto, la
implementación completa de la Ficha 07 queda **bloqueada** hasta que se apruebe
esa variante operativa o se espere a CIMD + RFC 8707 nativos de Supabase.

---

## 2. Cambios realizados en el repositorio

| Archivo | Tipo | Propósito |
|---|---|---|
| `lib/mcp/oauth.ts` | Nuevo | Helpers de resource canónico, issuer AS, metadata PRM, `WWW-Authenticate`, validación de scopes OIDC permitidos |
| `lib/mcp/auth.ts` | Modificado | Tokens OAuth (con `client_id`) exigen resource canónico en `aud` y scopes válidos; tokens de sesión legacy (sin `client_id`) conservan el comportamiento anterior; rol desde `user_roles`, sin service role |
| `app/.well-known/oauth-protected-resource/route.ts` | Nuevo | Endpoint RFC 9728 de Protected Resource Metadata, `Cache-Control: no-store`, falla cerrada con 503 si falta configuración |
| `app/api/mcp/route.ts` | Modificado | El 401 usa `WWW-Authenticate` con `resource_metadata` cuando hay configuración; sin cambios en herramientas |
| `middleware.ts` | Modificado | Permite `/.well-known/oauth-protected-resource` sin redirección a login |
| `tests/mcp-oauth.test.ts` | Nuevo | Pruebas de audiencia/resource, `client_id`, scopes, fallback legacy, metadatos PRM y fallo cerrado |
| `scripts/poc-oauth-flow.mjs` | Nuevo | Script reproducible del flujo OAuth real (DCR o cliente pre-registrado, PKCE, consentimiento, refresh, revocación opcional); solo imprime resumen sin tokens |
| `supabase/poc/001_oauth_audience_hook.sql` | Nuevo | SQL local de PoC: tabla allowlist `poc_oauth_allowed_clients` + función de Custom Access Token Hook. **No es migración y no se aplicó en remoto** |
| `docs/mcp/FICHA_07_OAUTH_POC.md` | Nuevo | Este informe |

Notas:

- `supabase/config.jsonc` se modificó temporalmente en local para habilitar
  OAuth Server, DCR y el hook, y **se restauró al finalizar** la PoC para no
  dejar la configuración versionada apuntando a una función local de PoC.
  Los pasos para reproducir están en la sección 8.
- `.env.local` (ignorado por git) recibió `MCP_RESOURCE_URL` solo para la
  ejecución local y fue limpiado al finalizar.
- No se tocaron las 11 herramientas MCP, migraciones ni configuración remota.
- No se usó `SUPABASE_SERVICE_ROLE_KEY` en `/api/mcp` ni en herramientas; solo
  se usó localmente en el setup administrativo de usuarios/clientes de prueba
  (las claves nunca se imprimieron ni se guardaron en el repo).

---

## 3. Metadatos OAuth verificados (local)

### 3.1 Authorization Server

- `GET /auth/v1/.well-known/oauth-authorization-server` → **200**.
- `GET /auth/v1/.well-known/openid-configuration` → **200**.
- `GET /.well-known/oauth-authorization-server/auth/v1` (ruta estándar RFC
  8414 para issuer con path) → **404 en Supabase local** por el routing de
  Kong; en hosted la auditoría previa documentó la ruta raíz como disponible.
  Debe reverificarse en el proyecto hosted antes de Fase 6.
- Metadatos observados:
  - `issuer`: `http://127.0.0.1:54321/auth/v1`
  - `authorization_endpoint`: `/auth/v1/oauth/authorize`
  - `token_endpoint`: `/auth/v1/oauth/token`
  - `registration_endpoint`: `/auth/v1/oauth/clients/register`
  - `jwks_uri`: `/auth/v1/.well-known/jwks.json`
  - `scopes_supported`: `openid`, `profile`, `email`, `phone`, `offline_access`
  - `response_types_supported`: `code`
  - `grant_types_supported`: `authorization_code`, `refresh_token`
  - `code_challenge_methods_supported`: `S256`, `plain`
  - `token_endpoint_auth_methods_supported`: `client_secret_basic`,
    `client_secret_post`, `none`
  - **`client_id_metadata_document_supported`: ausente** → CIMD no disponible
    en la versión local (coherente con PR `supabase/auth#2895` abierto).

### 3.2 Protected Resource Metadata (MCP)

`GET http://127.0.0.1:3000/.well-known/oauth-protected-resource` → **200**,
`Cache-Control: no-store`:

```json
{
  "resource": "http://127.0.0.1:3000/api/mcp",
  "authorization_servers": ["http://127.0.0.1:54321/auth/v1"],
  "scopes_supported": ["openid", "profile", "email", "offline_access"],
  "bearer_methods_supported": ["header"]
}
```

`POST /api/mcp` sin token → **401** con:

```text
WWW-Authenticate: Bearer realm="mcp", resource_metadata="http://127.0.0.1:3000/.well-known/oauth-protected-resource"
Cache-Control: no-store
```

La ruta es pública (sin sesión de usuario) gracias al ajuste de middleware.

---

## 4. Flujo OAuth 2.1 real (local)

Se probaron dos modos de registro:

1. **DCR** (`POST /auth/v1/oauth/clients/register`): **201**, cliente público
   (`client_type: "public"`, `registration_type: "dynamic"`,
   `token_endpoint_auth_method: "none"`).
2. **Cliente pre-registrado** vía API admin local (`POST
   /auth/v1/admin/oauth/clients`): **201**, cliente público
   (`registration_type: "manual"`), allowlistado en
   `public.poc_oauth_allowed_clients` para `http://127.0.0.1:3000/api/mcp`.

Log resumido y sanitizado del flujo real (`scripts/poc-oauth-flow.mjs`):

```json
{
  "authorize": {
    "status": 302,
    "redirected_to_consent": true
  },
  "consent_details": {
    "status": 200,
    "keys": ["authorization_id", "redirect_uri", "client", "user", "scope"],
    "resource_present": false
  },
  "consent": {
    "status": 200,
    "state_matches": true,
    "has_code": true,
    "iss": null,
    "error": null
  },
  "token_exchange": {
    "status": 200,
    "keys": ["access_token", "expires_in", "id_token", "refresh_token", "token_type"],
    "token_type": "bearer",
    "expires_in": 3600,
    "has_refresh_token": true
  },
  "access_token": {
    "header": { "alg": "RS256" },
    "claims": {
      "aud": "authenticated",
      "client_id_present": true,
      "scope": "openid profile email offline_access"
    }
  },
  "refresh": {
    "status": 200,
    "has_new_refresh_token": true
  },
  "grants": {
    "status": 200,
    "count": 1
  },
  "revoke": { "status": 204 },
  "refresh_after_revoke": { "status": 400 },
  "access_token_after_revoke": { "still_valid_until_exp": true }
}
```

Observaciones:

- `state` se devuelve intacto; el callback no incluye `iss`.
- El consentimiento reutiliza un grant existente del mismo usuario/cliente y
  redirige automáticamente sin volver a pedir aprobación.
- El refresh token se rota y deja de funcionar tras revocar el grant.
- El access token ya emitido sigue siendo válido hasta su `exp` (TTL local
  observado: 3600 s); la revocación no lo invalida de inmediato.
- `offline_access` sí se anuncia y el flujo devuelve refresh token.

---

## 5. Audiencia (`aud`) y hook experimental

### 5.1 Comportamiento base sin hook

- Todos los access tokens OAuth salen con `aud: "authenticated"` (string).
- El servidor ignora el parámetro `resource` enviado a `/oauth/authorize`:
  incluso `resource=https://evil.example/mcp` es aceptado y no altera el token
  ni aparece en el detalle de consentimiento (sus claves son solo
  `authorization_id`, `redirect_uri`, `client`, `user`, `scope`).
- Los tokens de sesión normales (password) también tienen
  `aud: "authenticated"`; con el hook activo Supabase los presenta al hook como
  `["authenticated"]`.

### 5.2 Entrada recibida por el Custom Access Token Hook

Verificado con una función de log temporal en local:

- Claves de nivel superior: `claims`, `user_id`, `metadata`,
  `authentication_method`.
- Para tokens OAuth, `client_id` está en `claims.client_id`; **no** hay
  `client_id` de nivel superior ni `resource` en la entrada.
- `authentication_method` observado: `token_refresh` en refresh (y el flujo de
  authorization code también ejecuta el hook).
- El hook se ejecuta al intercambiar el código y al refrescar.

### 5.3 Hook allowlist (PoC)

`supabase/poc/001_oauth_audience_hook.sql` crea:

- `public.poc_oauth_allowed_clients(client_id uuid primary key, resource_url text)`
  con RLS y sin permisos para `anon`/`authenticated`.
- `public.poc_custom_access_token_hook(event jsonb)` (`security definer`,
  ejecutable solo por `supabase_auth_admin`) que:
  - Si `claims.client_id` está en la allowlist, fija
    `aud: ["authenticated", resource_url]`.
  - Si no hay `client_id` (sesión normal), restaura `aud: "authenticated"`
    como string.
  - **No lee `resource` de la petición** (no existe en la entrada del hook).

Resultados observados:

| Caso | `aud` emitida (access y refreshed) |
|---|---|
| Cliente pre-registrado allowlistado | `["authenticated", "http://127.0.0.1:3000/api/mcp"]` |
| Cliente DCR no allowlistado | `"authenticated"` |
| Cliente allowlistado pidiendo `resource=https://evil.example/mcp` | `["authenticated", "http://127.0.0.1:3000/api/mcp"]` (ignora el resource pedido) |
| Sesión password normal (sin `client_id`) | `"authenticated"` (string restaurado) |

También se verificó que PostgREST/RLS acepta el access token OAuth con `aud`
array: `GET /rest/v1/user_roles` y `/rest/v1/events` respondieron 200 con datos
del usuario, igual que con el token de sesión.

### 5.4 Limitación crítica de DCR para audiencia

DCR permite que cualquier cliente se registre anónimamente. El hook no puede
saber qué `resource` pidió el cliente porque Supabase no lo propaga. Por tanto:

- Emitir la audiencia del MCP a todo cliente DCR equivaldría a no atar la
  audiencia a un cliente aprobado.
- Permitir que el cliente aporte el resource y confiar en él sería inseguro
  (ya se comprobó que `resource` arbitrario es aceptado e ignorado).
- La única variante segura verificada hoy es **cliente público pre-registrado +
  allowlist administrativa**, lo que reintroduce un paso operativo manual y
  requiere conocer la redirect URI real de ChatGPT.

---

## 6. Verificación MCP por Streamable HTTP

Se realizaron peticiones reales `POST /api/mcp` con
`Accept: application/json, text/event-stream` y respuestas SSE, protocolo MCP
`2025-11-25`.

### 6.1 Inicialización y tools/list

- `initialize` + `notifications/initialized` + `tools/list` → **200** con
  `serverInfo: {"name":"radisson-eventos","version":"1.0.0"}` y **11**
  herramientas: `list_event_types`, `list_event_editions`,
  `get_event_edition`, `list_reservations`, `get_reservation`,
  `get_edition_metrics`, `compare_editions`, `list_tables`, `get_table_map`,
  `list_table_assignments`, `get_reservation_table_assignment`.
- Token OAuth de cliente DCR no allowlistado → **401 JSON** con
  `WWW-Authenticate` y `resource_metadata` (rechazado por `aud` sin resource).
- Token de sesión legacy (sin `client_id`) → **200**, flujo anterior intacto.

### 6.2 Herramientas y permisos con tokens OAuth

| Token OAuth | Herramienta | Resultado |
|---|---|---|
| admin | `list_event_types`, `list_reservations`, `get_edition_metrics` | OK |
| admin | `get_reservation` | OK, incluye claves `phone` y `notes` (rol autorizado) |
| admin | `list_tables` | OK (22 mesas) |
| operator | `list_reservations`, `get_reservation` | OK; `get_reservation` **sin** `phone`/`notes` ni provenance |
| operator | `get_edition_metrics`, `list_tables` | Error de herramienta `FORBIDDEN` |
| eventos | `list_tables` | OK (22 mesas) |
| eventos | `get_edition_metrics` | Error de herramienta `FORBIDDEN` |
| legacy admin | `list_event_types`, `get_edition_metrics` | OK |
| operator | herramienta inexistente | JSON-RPC `-32602` `Tool nonexistent_tool not found` |

Las herramientas devuelven errores de dominio dentro de una respuesta MCP 200
(`isError: true`), comportamiento existente no modificado.

### 6.3 Rol resuelto en cada request (sin reemitir token)

Se modificó temporalmente `user_roles` en local manteniendo el mismo access
token OAuth:

```json
{
  "before": {
    "operatorMetrics": { "status": 200, "isError": true, "errorCode": "FORBIDDEN" },
    "adminMetrics": { "status": 200, "isError": false, "hasMetrics": true }
  },
  "operator_promoted": {
    "metricsWithSameToken": { "status": 200, "isError": false, "hasMetrics": true }
  },
  "admin_role_removed": {
    "dbRoleFallback": "operator",
    "metricsWithSameToken": { "status": 200, "isError": true, "errorCode": "FORBIDDEN" }
  },
  "after_restore": {
    "operatorMetrics": { "status": 200, "isError": true, "errorCode": "FORBIDDEN" },
    "adminMetrics": { "status": 200, "isError": false, "hasMetrics": true }
  }
}
```

Esto confirma que el rol no se toma del token ni de headers/argumentos, sino de
`public.user_roles` en cada petición, y que una fila ausente rebaixa a
`operator`. El `sub` del token OAuth coincidió con el UUID del usuario de
prueba en todos los casos.

---

## 7. Pruebas automatizadas y calidad

Comandos ejecutados:

```text
node --test tests/mcp-oauth.test.ts tests/mcp-auth.test.ts
→ 15 tests, 15 pass, 0 fail

pnpm test
→ 247 tests totales: 242 pass, 0 fail, 5 skipped

pnpm typecheck
→ sin errores
```

`tests/mcp-oauth.test.ts` cubre:

- Token OAuth con `client_id`, `aud` con resource canónico y scopes OIDC
  permitidos → aceptado y resuelve rol.
- Token OAuth sin resource en `aud`, con otro resource, o scope ausente/no
  permitido → 401 sin consultar `user_roles`.
- Token OAuth sin `MCP_RESOURCE_URL` configurado → 401 (fallo cerrado).
- Token de sesión legacy sin `client_id` → sigue aceptado.
- Metadatos PRM, canonicalización, `WWW-Authenticate`, `no-store`, fallo
  cerrado 503 y rechazo de HTTP en producción.

---

## 8. Limitaciones y riesgos documentados

1. **CIMD no disponible** en Supabase local (`client_id_metadata_document_supported`
   ausente); PR `supabase/auth#2895` seguía abierto al 2026-12-17. ChatGPT
   usaría DCR o un cliente pre-registrado.
2. **RFC 8707 `resource` no implementado**: Supabase ignora `resource` y no lo
   incluye en consentimiento ni en hooks; PR `supabase/auth#2894` abierto.
   La audiencia solo pudo lograrse con hook + allowlist de cliente.
3. **DCR no es apto para atar audiencia**: cliente anónimo; el hook no puede
   distinguir un cliente legítimo de uno creado por cualquiera. Un allowlist de
   clientes DCR automático no aporta garantía; se requiere aprobación manual.
4. **Consentimiento sin resource**: `getAuthorizationDetails` no expone el
   resource solicitado. La pantalla de consentimiento de la app no podrá
   mostrar el resource recibido del cliente; solo podrá mostrar el resource
   canónico configurado en servidor. No se observó `iss` en el callback.
5. **Scopes personalizados no soportados**: Supabase solo emite scopes OIDC
   (`openid profile email phone offline_access`). La autorización fina sigue
   siendo por rol/permisos desde `user_roles`. `offline_access` sí funciona y
   devuelve refresh token.
6. **Revocación no inmediata de access tokens**: tras revocar el grant, el
   refresh falla (400) pero el access token previo sigue válido hasta `exp`
   (3600 s en local). Mitigación: TTL corto, relectura de rol por request y
   revocación de grant; verificar TTL en hosted.
7. **Supabase OAuth 2.1 Server en beta pública**: contrato sujeto a cambios;
   requiere pruebas de contrato y verificación de metadata en hosted antes de
   producción.
8. **Descubrimiento local no estándar**: la ruta raíz
   `/.well-known/oauth-authorization-server/auth/v1` devolvió 404 en local;
   se usó `/auth/v1/.well-known/oauth-authorization-server`. Verificar la ruta
   raíz en el proyecto hosted real.
9. **Sin prueba con ChatGPT/MCP Inspector reales**: no hay URL pública HTTPS
   ni redirect URI real de ChatGPT en este entorno local. Solo se validó el
   flujo OAuth 2.1 y Streamable HTTP contra Next.js local con redirect de
   prueba.
10. **Hook solo local**: `supabase/poc/001_oauth_audience_hook.sql` no es
    migración y no se aplicó en remoto; su despliegue futuro requiere
    aprobación y un mecanismo administrativo para mantener la allowlist.

---

## 9. Recomendación final

**No implementar todavía la Ficha 07 completa en su variante DCR abierto +
hook.** La PoC demuestra que la arquitectura funciona, pero también que la
audiencia segura no puede resolverse con DCR anónimo mientras Supabase no
soporte RFC 8707.

Recomendación para desbloquear:

- **Opción A (viable hoy, requiere aprobación explícita):** usar Supabase Auth
  OAuth 2.1 como AS con un **cliente público pre-registrado** (PKCE S256,
  `token_endpoint_auth_method=none`, redirect URI real verificada de ChatGPT) +
  **Custom Access Token Hook con allowlist administrativa** para emitir
  `aud: ["authenticated", MCP_RESOURCE_URL]`. Solo clientes aprobados reciben
  la audiencia; DCR puede permanecer deshabilitado o no usarse para MCP.
  Antes de producción: verificar metadata/URLs en hosted, definir TTL corto,
  construir pantalla de consentimiento (documentando que no muestra el
  resource del cliente) y ejecutar pruebas en staging con URL HTTPS pública.
- **Opción B (esperar upstream):** bloquear hasta que el proyecto hosted
  despliegue CIMD (`supabase/auth#2895`) y vinculación nativa
  `resource`→`aud` (`supabase/auth#2894`); luego validar metadata real y usar
  el flujo sin hook/allowlist.

Si se aprueba la Opción A, se puede continuar con la implementación completa de
la Ficha 07 bajo esas condiciones y límites documentados. Si no se aprueba, la
Ficha 07 debe permanecer bloqueada.

---

## 10. Reproducción local y estado final

Pasos aplicados durante la PoC (solo entorno local):

1. Habilitar temporalmente en `supabase/config.jsonc`:
   - `auth.oauth_server.enabled = true`
   - `auth.oauth_server.allow_dynamic_registration = true`
   - `auth.hook.custom_access_token = { "enabled": true, "uri": "pg-functions://postgres/public/poc_custom_access_token_hook" }`
2. Aplicar el SQL local:
   `supabase/poc/001_oauth_audience_hook.sql` sobre la base local
   (`docker exec -i supabase_db_Radisson psql -U postgres -d postgres < supabase/poc/001_oauth_audience_hook.sql`).
3. Registrar un cliente público manual (API admin local) o por DCR e insertar
   su `client_id` y el resource canónico en `public.poc_oauth_allowed_clients`.
4. Definir `MCP_RESOURCE_URL=http://127.0.0.1:3000/api/mcp` en `.env.local` y
   arrancar `pnpm dev`.
5. Ejecutar `scripts/poc-oauth-flow.mjs` con variables de entorno
   (`POC_PUBLISHABLE_KEY`, `POC_EMAIL`, `POC_PASSWORD`, `POC_CLIENT_ID`,
   `POC_TOKENS_OUT`, opcionales `POC_REQUEST_RESOURCE`, `POC_REVOKE=1`).

Estado final de la PoC: servidor Next.js detenido, stack Supabase local
detenido, configuración versionada restaurada, variables locales añadidas
retiradas y datos/artefactos de prueba locales eliminados. Los archivos de
código, pruebas, script y SQL de PoC quedan en el working tree sin commit para
revisión.
