# Ficha 07 — Compatibilidad OAuth ChatGPT Web / ChatGPT Desktop (validación previa)

| Campo | Valor |
|---|---|
| Proyecto | Radisson Eventos |
| Rama | `dev` (base `67ed986`) |
| Fecha | 2026-12-17 (hora local; pruebas ejecutadas el 2026-12-18 UTC) |
| Entorno | Supabase local (CLI 3.5.0, GoTrue v2.199.0) + Next.js dev en `127.0.0.1:3000` |
| Alcance | Validación local de compatibilidad de las dos superficies oficiales de OpenAI antes de implementar Ficha 07 completa |
| Estado | **Arquitectura compartida viable con clientes simulados; falta prueba E2E con ChatGPT Web y Desktop/Codex reales en staging HTTPS.** |

> Este documento no contiene secretos: no incluye access tokens, refresh tokens,
> contraseñas, claves de Supabase ni valores de `.env.local`. Los UUID de
> clientes y los `Compat...` de este informe son **identificadores sintéticos de
> prueba local**, no valores emitidos por OpenAI. Los documentos CIMD públicos
> consultados son información pública de OpenAI. Las credenciales y tokens
> temporales vivieron solo en archivos locales con modo `0600` y fueron
> eliminados al finalizar.

---

## 1. Resumen ejecutivo

Se validó en local que **ChatGPT Web y ChatGPT Desktop/Codex pueden compartir la
misma arquitectura MCP**:

- un único endpoint Streamable HTTP `https://<dominio>/api/mcp`;
- un único Authorization Server (Supabase Auth OAuth 2.1);
- un único Protected Resource Metadata (`/.well-known/oauth-protected-resource`);
- una única política de audiencia: Custom Access Token Hook + allowlist explícita;
- los mismos cuatro roles (`owner`, `admin`, `eventos`, `operator`);
- las mismas 11 herramientas de solo lectura, sin cambios.

No hace falta un segundo backend, un segundo endpoint MCP, un proveedor OAuth
externo ni un conjunto distinto de herramientas por superficie.

Hallazgos principales:

1. **Las identidades de cliente de Web y Desktop son distintas.** Los documentos
   públicos CIMD de OpenAI publican URLs de cliente diferentes para ChatGPT Web
   y para Desktop/Codex, y los redirects también difieren (HTTPS de ChatGPT
   frente a loopback nativo `127.0.0.1`/`localhost`).
2. **En Supabase local CIMD no está disponible.** La metadata del AS no publica
   `client_id_metadata_document_supported`; una petición de autorización con
   `client_id` URL CIMD es rechazada con `400 invalid client_id format`. Por
   tanto, con Supabase en este estado, los clientes realistas usan **DCR** o un
   **cliente pre-registrado** configurado explícitamente.
3. **DCR no concede audiencia automáticamente.** Cada cliente DCR recibe su
   propio UUID y solo obtiene `aud` con el resource canónico del MCP si su
   `client_id` fue insertado explícitamente en la allowlist administrativa. Se
   verificó allowlist independiente: Web autorizado → 200; Desktop aún no
   autorizado → 401; al autorizar Desktop → 200. Un cliente pre-registrado sin
   fila en allowlist también recibe `authenticated` y es rechazado con 401.
4. **Un cliente público pre-registrado también funciona a nivel de protocolo**,
   pero en Supabase el `redirect_uri` se compara de forma exacta: distinto
   puerto o path con callback-ID devuelve `400 invalid redirect_uri`. Para
   Desktop/Codex esto obliga a coordinar puerto/callback fijo o a validar el
   comportamiento real con `--oauth-client-id` y `callback_port`/callback URL.
5. **La arquitectura compartida recomendada se mantiene**, pero con allowlist
   explícita por identidad de cliente y por superficie. No se debe habilitar DCR
   abierto para acceso MCP en producción ni emitir audiencia MCP a todo cliente
   DCR. La prueba con la UI/CLI real de OpenAI en staging HTTPS sigue siendo
   obligatoria antes de cerrar compatibilidad.

---

## 2. Matriz de compatibilidad Web / Desktop

Los UUID y callbacks `Compat...` de esta tabla son valores sintéticos usados
solo para reproducir el protocolo en local. En una conexión real, OpenAI genera
sus propios `callback_id`/`client_id`; no se observaron IDs reales de una
conexión viva.

| Superficie | Identidad cliente observada/documentada | Redirect URI | Auth / registro | Resultado en local | Decisión de arquitectura |
|---|---|---|---|---|---|
| ChatGPT Web — CIMD estable | `https://chatgpt.com/oauth/client.json` | `https://chatgpt.com/connector_platform_oauth_redirect` | Documento público: `token_endpoint_auth_method: private_key_jwt`; soportados `none` y `private_key_jwt`; JWKS público en `https://chatgpt.com/oauth/jwks.json` | CIMD no soportado en Supabase local; `authorize` con URL CIMD → `400 invalid client_id format` | Aplicaría solo si el AS anuncia CIMD y cumple identificación de issuer; no asumir disponible |
| ChatGPT Web — CIMD público | `https://chatgpt.com/oauth/public-client.json` | `https://chatgpt.com/connector_platform_oauth_redirect` | Documento público: `token_endpoint_auth_method: none`; método soportado `none`; sin JWKS | Mismo rechazo local por CIMD no soportado | Variante pública CIMD; requiere validación en hosted si se habilita CIMD |
| ChatGPT Web — CIMD callback-specific | `https://chatgpt.com/oauth/{callback_id}/client.json` | `https://chatgpt.com/connector/oauth/{callback_id}` | Documento CIMD por callback; `private_key_jwt`/`none`; se usa cuando el AS no cumple identificación de issuer (según docs de OpenAI) | Formato confirmado con callback sintético; `authorize` local → `400 invalid client_id format` | No hay `callback_id` real observado; validar en conexión real |
| ChatGPT Web — DCR | UUID generado por Supabase al registrar el redirect de la conexión | `https://chatgpt.com/connector/oauth/CompatWeb7f3a9c2e4b1d` (sintético) | DCR `201`; `client_type: public`; `registration_type: dynamic`; `token_endpoint_auth_method: none`; client_id local sintético `b6c50a8c-337a-4c39-8f11-4fea47dc0ff7` | Flujo OAuth 2.1 + PKCE + refresh + MCP completado; allowlist independiente verificada | Fallback realista mientras no haya CIMD; el UUID debe aprobarse explícitamente en allowlist; no audiencia automática |
| ChatGPT Web — pre-registrado | `client_id` definido por el administrador para la conexión Web (credenciales estáticas / cliente predefinido según docs) | Redirect exacto de la conexión Web mostrado por OpenAI; debe registrarse exacto en Supabase | Cliente público PKCE S256 (`none`) o confidencial según política; en Supabase local se probó el mecanismo con cliente público manual | Probado el mecanismo general de cliente pre-registrado con loopback: sin allowlist → 401; con allowlist → 200. No se probó el redirect Web real | Opción operativa preferida si se fija identidad por superficie; requiere confirmar redirect exacto en staging |
| ChatGPT Desktop / Codex — CIMD | `https://chatgpt.com/oauth/codex/client.json` | `http://127.0.0.1/callback` y `http://localhost/callback` | Documento público: `application_type: native`; `token_endpoint_auth_method: none`; soportado `none`; CIMD callback-specific `https://chatgpt.com/oauth/codex/{callback_id}/client.json` | CIMD no soportado en Supabase local; `authorize` con URL CIMD → `400 invalid client_id format` | El código de Codex solo elige CIMD si el AS anuncia `client_id_metadata_document_supported` + `none` + loopback nativo; si no, cae a DCR |
| ChatGPT Desktop / Codex — DCR | UUID generado por Supabase al registrar el loopback de la conexión | `http://127.0.0.1:43123/callback/CompatDsk2b6e8a1c9d4f` (sintético) y variante `http://localhost:43124/callback/CompatDsk2b6e8a1c9d4f` (sintética) | DCR `201`; `public`/`dynamic`; `none`; client_ids sintéticos `7a0e8bd9-f161-436d-8604-7fb2a18501aa` y `f1315d4b-7764-43d3-8232-165989c25f9e` | Flujo OAuth 2.1 + PKCE + refresh + MCP completado con el cliente `127.0.0.1`; allowlist independiente verificada | Fallback realista mientras no haya CIMD; callback real de Codex incluye path/puerto; el UUID debe aprobarse explícitamente y no recibe audiencia automática |
| ChatGPT Desktop / Codex — pre-registrado | `client_id` configurado en Codex (`--oauth-client-id` / configuración; secreto opcional con `--oauth-client-secret`) | `http://127.0.0.1:43125/callback` (sintético local) | Cliente público manual vía API admin; `public`/`manual`; `none`; client_id sintético `a009eaf4-7180-4deb-8f2b-ace0419f1126` | Sin allowlist → aud `authenticated` + MCP 401; con allowlist → aud canónica + MCP 200. Supabase rechazó distinto puerto/path con `400 invalid redirect_uri` | Viable si se configura un callback exacto y determinista en staging; bajo el AS actual sin issuer binding, Codex usa callback-specific + puerto; validar `callback_port`/callback URL reales |

Notas de la matriz:

- **Web y Desktop no comparten identidad de cliente** en CIMD; en DCR cada
  conexión registra su propio `client_id`. Por tanto la allowlist debe ser por
  `client_id` explícito y por superficie/conexión, nunca por “tipo de cliente” ni
  por redirect genérico.
- La documentación de OpenAI indica que las conexiones MCP personalizadas de
  ChatGPT Web requieren un workspace/permisos habilitados (Business/Enterprise/
  Edu según la ayuda de OpenAI) y son web-only, no móvil. Esto es un requisito
  operativo de la prueba real, no una propiedad del endpoint MCP.
- **No se probó la UI real de ChatGPT Web ni el binario real de Desktop/Codex**
  en este entorno: no hay dominio HTTPS público, workspace real ni túnel. Lo
  validado localmente es el contrato OAuth/MCP con clientes simulados que
  replican los redirects, métodos y payloads observados/documentados.

---

## 3. Metadata y documentación observadas

### 3.1 Supabase Auth local

`GET http://127.0.0.1:54321/auth/v1/.well-known/oauth-authorization-server` y
`GET /auth/v1/.well-known/openid-configuration` devolvieron:

- `issuer`: `http://127.0.0.1:54321/auth/v1`
- `registration_endpoint`: `http://127.0.0.1:54321/auth/v1/oauth/clients/register`
- `token_endpoint_auth_methods_supported`: `client_secret_basic`,
  `client_secret_post`, `none`
- `code_challenge_methods_supported`: incluye `S256`
- **`client_id_metadata_document_supported`: ausente**
- **`authorization_response_iss_parameter_supported`: ausente**

En el callback de consentimiento observado, `iss` fue `null` y `state` se
devolvió intacto. El detalle de consentimiento no incluye `resource`; Supabase
sigue ignorando el parámetro `resource` solicitado por el cliente y no lo
vincula al token. Esta es la misma brecha documentada en la PoC anterior: el
hook de allowlist es la mitigación local mientras no exista soporte nativo
`resource` → `aud`.

Consecuencias para los clientes OpenAI:

- Sin CIMD, ambos clientes realistas caen a **DCR** salvo que se configure un
  cliente pre-registrado.
- Sin identificación de issuer (`iss`), Web/Codex usan redirects
  callback-specific en vez del callback estable compartido.
- El `resource` solicitado no puede usarse para decidir la audiencia; el hook
  debe leer una allowlist administrativa y emitir el resource canónico fijado
  por el servidor.

### 3.2 Documentos públicos de OpenAI consultados

Se consultaron, entre otros, los siguientes documentos públicos y código de
OpenAI (sin credenciales):

- `https://chatgpt.com/oauth/client.json` (Web estable)
- `https://chatgpt.com/oauth/public-client.json` (Web público)
- `https://chatgpt.com/oauth/codex/client.json` (Desktop/Codex nativo)
- Formato callback-specific observado con IDs sintéticos:
  `https://chatgpt.com/oauth/{callback_id}/client.json` y
  `https://chatgpt.com/oauth/codex/{callback_id}/client.json`
- Documentación:
  - `https://developers.openai.com/plugins/build/auth`
  - `https://developers.openai.com/api/docs/guides/custom-mcp-server`
  - `https://developers.openai.com/codex/mcp`
  - `https://help.openai.com/en/articles/12584461` (permisos/workspace de
    conexiones MCP personalizadas en ChatGPT)
- Código público de Codex (`openai/codex`):
  - `codex-rs/rmcp-client/src/oauth_client_registration.rs`: CIMD se ofrece
    solo si el AS anuncia `client_id_metadata_document_supported`, soporta
    `none` y el redirect es loopback nativo; en caso contrario se permite el
    fallback DCR. Un `client_id` configurado evita el registro automático.
  - `codex-rs/rmcp-client/src/oauth_callback.rs`: sin
    `authorization_response_iss_parameter_supported` usa callback-specific con
    un `callback_id` derivado del URL del MCP; con soporte de issuer usa el
    callback estable.
  - `codex-rs/rmcp-client/src/perform_oauth_login.rs`: con cliente configurado
    y callback-specific agrega el `callback_id`; el listener loopback usa un
    puerto efímero salvo que se fije `callback_port`; el `redirect_uri` exacto
    se envía al AS.
  - `codex-rs/cli/src/mcp_cmd.rs`: opciones `--oauth-client-id`,
    `--oauth-client-secret`, `--oauth-client-registration` y
    `--oauth-resource`.

La documentación de OpenAI también indica que ChatGPT prioriza CIMD cuando el
AS lo anuncia, pero el constructor del plugin puede elegir DCR; con DCR se
registra un cliente por conexión MCP y se reutiliza para esa conexión. El
documento público Web `client.json` declara `private_key_jwt` con soporte
también para `none`, mientras que Supabase local no anuncia `private_key_jwt`;
si en el futuro se habilita CIMD en Supabase hosted, debe verificarse la
intersección de métodos (`none` vs `private_key_jwt`) antes de asumir el flujo.

---

## 4. Resultados de la validación local

### 4.1 Rechazo de CIMD en Supabase local

Se probaron tres `authorize` con `client_id` URL (Web público, Desktop/Codex
público y Web callback-specific sintético). Todos devolvieron:

```text
HTTP 400
{ "error": 400, "msg": "invalid client_id format" }
```

No hubo redirección a consentimiento. Confirma que, en este entorno, CIMD no es
una vía disponible y los clientes deben usar DCR o cliente pre-registrado.

### 4.2 Allowlist, hook, audiencia y `/api/mcp`

Todos los flujos usaron Authorization Code + PKCE S256, consentimiento y
refresh con rotación. En los casos marcados “resource malicioso” se envió
`resource=https://evil.example/mcp`; el parámetro fue ignorado y nunca apareció
en `aud`.

| Caso | Allowlist | `aud` en access y refreshed | `/api/mcp` |
|---|---|---|---|
| Web DCR (simulado) con resource malicioso | No | `"authenticated"` (string) | `401` JSON + `WWW-Authenticate: Bearer realm="mcp", resource_metadata="http://127.0.0.1:3000/.well-known/oauth-protected-resource"` |
| Web DCR (simulado) con resource malicioso | Sí (solo Web) | `["authenticated", "http://127.0.0.1:3000/api/mcp"]` | `200`: `initialize` y `tools/list` (11 herramientas) |
| Desktop/Codex DCR (simulado) con resource malicioso | No (Web ya allowlisted) | `"authenticated"` | `401` con el mismo `WWW-Authenticate` |
| Desktop/Codex DCR (simulado) con resource malicioso | Sí (Desktop allowlisted) | `["authenticated", "http://127.0.0.1:3000/api/mcp"]` | `200`: `initialize` |
| Cliente público pre-registrado (simulado) con resource malicioso | No | `"authenticated"` | `401` con `WWW-Authenticate` |
| Cliente público pre-registrado (simulado) con resource malicioso | Sí | `["authenticated", "http://127.0.0.1:3000/api/mcp"]` | `200`: `initialize` |
| Sesión de contraseña legacy (sin `client_id`) | No aplica | `"authenticated"` (string, hook restaura el formato) | `200`: `initialize` y `get_edition_metrics` |

Otros resultados del bloque:

- El refresh mantuvo la misma audiencia canónica en todos los clientes
  allowlistados y el access token refrescado siguió siendo aceptado por
  `/api/mcp`.
- El consentimiento devolvió `iss: null`; `state` se preservó. El grant se
  reutilizó cuando el mismo usuario/cliente volvió a autorizar.
- La allowlist fue realmente independiente: con solo Web allowlisted, Desktop
  seguía recibiendo `"authenticated"` y 401; al agregar Desktop, ambos
  funcionaron. No hubo audiencia automática para ningún DCR.
- Se comprobó que Supabase local compara `redirect_uri` de forma exacta para un
  cliente pre-registrado: el URI registrado
  `http://127.0.0.1:43125/callback` fue aceptado (302 a consentimiento), pero
  `http://127.0.0.1:43126/callback` y
  `http://127.0.0.1:43125/callback/CompatDsk2b6e8a1c9d4f` devolvieron
  `400 invalid redirect_uri`.

### 4.3 Herramientas MCP y roles (Web y Desktop simulados)

Se ejecutaron `initialize`, `notifications/initialized`, `tools/list` y las 11
herramientas contra `/api/mcp` para cada combinación de superficie simulada
(Web DCR y Desktop DCR) y rol, usando tokens OAuth allowlistados y tokens
refrescados. Resultado idéntico en ambas superficies:

| Rol | `initialize` / `tools/list` | Herramientas OK | Errores `FORBIDDEN` | `get_reservation` con `phone`/`notes` |
|---|---|---|---|---|
| `owner` | 200 / 11 herramientas | 11/11 | 0 | Sí |
| `admin` | 200 / 11 herramientas | 11/11 | 0 | Sí |
| `eventos` | 200 / 11 herramientas | 9/11 | 2: `get_edition_metrics`, `compare_editions` | No (campos ausentes) |
| `operator` | 200 / 11 herramientas | 5/11 | 6: 2 de analytics + 4 de mesas | No (campos ausentes) |

Las 11 herramientas expuestas fueron:

`list_event_types`, `list_event_editions`, `get_event_edition`,
`list_reservations`, `get_reservation`, `get_edition_metrics`,
`compare_editions`, `list_tables`, `get_table_map`, `list_table_assignments`,
`get_reservation_table_assignment`.

Verificaciones adicionales:

- **88 llamadas a herramientas** (2 superficies × 4 roles × 11 herramientas)
  sin fallos inesperados; los únicos errores fueron los `FORBIDDEN` esperados
  por rol.
- `list_reservations` no expuso ninguna de las claves prohibidas
  (`phone`, `notes`, `source`, `sourceRaw`, `sourceFile`, `sourceSheet`,
  `sourceRow`, `statusOverride`, `statusOverrideReason`, `canceledReason`,
  `dataQualityFlags`) en ningún rol.
- `get_reservation` devolvió `phone` y `notes` solo a `owner`/`admin`; para
  `eventos`/`operator` esas claves estuvieron ausentes.
- El access token refrescado fue aceptado por `initialize` (HTTP 200) en las 8
  combinaciones superficie/rol.
- La sesión legacy sin `client_id` sigue funcionando con el mismo endpoint,
  manteniendo la transición existente.

### 4.4 Pruebas automatizadas

```text
node --test tests/mcp-oauth.test.ts tests/mcp-auth.test.ts tests/mcp-tools.test.ts
→ 27 tests, 27 pass, 0 fail

pnpm typecheck
→ sin errores
```

No se modificaron las 11 herramientas ni la lógica de autorización de la
aplicación durante esta validación.

---

## 5. Recomendación de arquitectura compartida

### 5.1 Mantener una sola arquitectura

Se recomienda conservar exactamente la arquitectura compartida ya aprobada:

```text
ChatGPT Web / ChatGPT Desktop (Codex)
        │
        │  Authorization Code + PKCE S256, resource, refresh
        ▼
Supabase Auth OAuth 2.1 (único AS)
        │  Custom Access Token Hook + allowlist explícita
        ▼
Next.js https://<dominio>/api/mcp (único Resource Server)
        │  Bearer JWT -> JWKS, aud canónica, scopes OIDC, rol en user_roles
        ▼
PostgREST/RLS con token del usuario (sin service role)
        │
        └─ las mismas 11 herramientas de solo lectura
```

No crear endpoints por superficie, clientes con permisos distintos por
superficie, un segundo AS ni herramientas duplicadas. Las diferencias Web vs
Desktop se resuelven únicamente en **identidad/registro del cliente OAuth y su
allowlist**.

### 5.2 Política de clientes y allowlist

- La allowlist debe ser **explícita por `client_id` exacto** y guardar el
  resource canónico por cliente; no usar wildcards ni conceder audiencia por
  tener un redirect parecido.
- DCR no debe recibir audiencia automática. Un cliente DCR no allowlistado
  recibe `aud: "authenticated"` y `/api/mcp` responde 401; solo una aprobación
  administrativa explícita lo habilita.
- La tabla de allowlist debe usar `client_id` de tipo `text` (la PoC local
  actual usa `uuid`) para admitir tanto UUID de DCR como URLs HTTPS de CIMD en
  el futuro, con validación estricta del formato y del resource asociado. La
  allowlist actual sigue siendo solo PoC local, no migración de producción.
- Cada superficie debe tener su propia identidad aprobada: una para Web y otra
  para Desktop/Codex (o una por conexión si se usa DCR). Nunca reutilizar una
  aprobación para otra superficie.
- El hook debe seguir leyendo `claims.client_id` y emitiendo el resource
  canónico fijado en servidor; no debe confiar en el `resource` entrante.

### 5.3 Registro recomendado según el estado actual

**Preferencia operativa mientras Supabase no soporte CIMD + `resource`→`aud`
nativo:**

1. **Clientes públicos pre-registrados por superficie** con PKCE S256,
   `token_endpoint_auth_method=none` y redirect URI exacto, más allowlist
   explícita:
   - **Web:** configurar credenciales estáticas / cliente predefinido en la
     conexión Web de ChatGPT y registrar el redirect exacto que corresponda a
     la conexión. Confirmar el valor exacto en staging.
   - **Desktop/Codex:** usar `--oauth-client-id` (y `--oauth-client-secret` solo
     si se elige confidencial) junto con un callback determinista
     (`callback_port`/callback URL) y registrar exactamente el
     `http://127.0.0.1:<puerto>/callback/<callback_id>` resultante. Bajo el AS
     actual sin issuer binding, Codex agrega el callback-ID derivado del URL
     del MCP; si se usa callback efímero sin puerto fijo, el redirect no será
     estable para un pre-registro exacto.
2. **No habilitar DCR abierto para acceso MCP en producción.** Si una prueba de
   staging necesita DCR para descubrir el client_id real de una conexión, debe
   hacerse con allowlist vacía, aprobar manualmente solo el client_id validado
   y documentar la rotación/limpieza; nunca emitir audiencia automáticamente.
3. **Alternativa si no se acepta la operación de pre-registro:** esperar a que
   Supabase hosted despliegue CIMD y vinculación nativa `resource`→`aud`
   (upstream), y entonces validar metadata/redirects reales. CIMD no elimina la
   obligación de allowlist explícita: Web y Desktop seguirán teniendo URLs de
   cliente distintas que deben aprobarse por separado.

### 5.4 Bloques pendientes antes de implementar Ficha 07 completa

La validación local no sustituye la prueba real. Antes de cerrar la
compatibilidad y ejecutar la implementación completa se debe:

1. Publicar un endpoint staging HTTPS real y verificar PRM + metadata del AS
   hosted (incluyendo si el proyecto hosted ya anuncia CIMD/issuer binding o
   sigue igual que local).
2. Conectar ChatGPT Web en un workspace habilitado y Desktop/Codex con su
   configuración real; capturar (sin secretos) los `callback_id`, redirect URI
   exactos, `client_id` generados por DCR o configurados, y confirmar el modo
   CIMD/DCR/pre-registrado realmente elegido.
3. Ejecutar el flujo completo con consentimiento real, refresh, revocación,
   errores negativos y las 11 herramientas con los cuatro roles, verificando
   que no haya escritura ni service role.
4. Definir el procedimiento administrativo de allowlist (quién aprueba cada
   `client_id`, cuándo se revoca, cómo se limpian clientes DCR obsoletos) y
   aprobar la variante de registro (pre-registrado vs esperar upstream).

---

## 6. Estado final de la validación y reproducción

- Se habilitaron temporalmente OAuth Server, DCR y el hook solo en Supabase
  local para simular el fallback realista de OpenAI; nunca en producción.
- Se crearon 4 usuarios locales de prueba, 4 clientes OAuth sintéticos y filas
  de allowlist solo en la base local. Todos fueron eliminados al finalizar.
- Se ejecutó el SQL de PoC local, se probaron los flujos y luego se eliminaron
  los objetos de prueba locales; `supabase/config.jsonc` y `.env.local` fueron
  restaurados desde sus copias temporales, y las copias, tokens, credenciales
  y logs temporales fueron borrados.
- Al cierre: servidor Next.js detenido, stack Supabase local detenido, sin
  cambios en producción, sin migraciones remotas, sin cambios en las 11
  herramientas MCP. El único artefacto permanente de esta ronda es este
  informe.
