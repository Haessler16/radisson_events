# Ficha 07 — Fase 0: Auditoría de alternativas OAuth para ChatGPT Custom MCP

| Campo | Valor |
|---|---|
| Proyecto | Radisson Eventos |
| Rama auditada | `dev` (`a8b4568`, igual que `main` en el momento de la auditoría) |
| Fecha | 2026-12-17 |
| Tipo | Auditoría y recomendación previa a implementación |
| Estado | **Pendiente de aprobación**. No se modificó código de aplicación ni migraciones |
| Referencias | `docs/mcp/FICHA_00_MCP_AUDIT.md`, `docs/mcp/FICHA_01_MCP_IMPLEMENTATION.md` |

---

## 1. Resumen ejecutivo

La arquitectura actual ya cumple la mayor parte de lo necesario para MCP remoto:

- Endpoint Streamable HTTP en `app/api/mcp/route.ts` con Host/Origin, rate limit, cuerpo de 64 KiB, `no-store` y validación JWT contra JWKS de Supabase (`lib/mcp/auth.ts`).
- Identidad resuelta desde el token y rol leído de `public.user_roles` con el propio token del usuario; sin fila o error = `operator`.
- Consultas con el access token del usuario (RLS activo) y sin `SUPABASE_SERVICE_ROLE_KEY`.
- Once herramientas de solo lectura (7 de eventos/reservas/métricas + 4 de mesas) y matriz de permisos centralizada en `lib/security/permissions.ts` con cuatro roles: `owner`, `admin`, `eventos`, `operator`.
- No existen todavía metadata OAuth, flujo interactivo, pantalla de consentimiento ni `get_profile`.

**Recomendación:** usar **Supabase Auth como Authorization Server (OAuth 2.1 / OIDC)** y el endpoint `/api/mcp` como **Resource Server**, sin proveedor externo, sin backend adicional y sin tabla de vinculación de identidades.

Consecuencias principales de esta decisión, que deben aprobarse explícitamente antes de implementar:

1. **La identidad OAuth ya es la identidad Supabase.** El `sub` del access token OAuth de Supabase es el UUID de `auth.users.id`; el rol se sigue leyendo de `user_roles` en cada request. No hace falta tabla de linking ni confiar en email. Los cuatro roles y permisos no cambian.
2. **Supabase OAuth 2.1 Server está en beta pública y tiene dos brechas upstream abiertas hoy (2026-12-17):**
   - CIMD (`client_id_metadata_document_supported`) está en el PR abierto `supabase/auth#2895`.
   - Vinculación `resource` → `aud` (RFC 8707) está en el PR abierto `supabase/auth#2894`; los tokens actuales salen con `aud: "authenticated"`.
   - **Mitigación propuesta:** soportar DCR mientras tanto (ChatGPT lo soporta) y, si el proyecto hosted aún no vincula `aud`, usar un **Custom Access Token Hook** de Supabase que emita `aud: ["authenticated", <MCP_RESOURCE_URL>]` para clientes OAuth, validado estrictamente en el servidor MCP. Verificar el metadata real del proyecto en Fase 1 antes de fijar el mecanismo.
3. **Supabase no soporta scopes personalizados** (issue `supabase/auth#2977`, dic-2026). Solo `openid`, `email`, `profile`, `phone`. Por tanto los scopes se validan como scopes OIDC permitidos, pero la autorización real de herramientas sigue siendo por rol/permisos en servidor. No se debe fingir granularidad por scope que el proveedor no emite.
4. **Es obligatorio construir la UI de consentimiento** en Next.js (ruta indicada en Supabase Auth, p. ej. `/oauth/consent`) y habilitar claves asimétricas en Supabase. No es un segundo backend ni un servidor OAuth propio: es una pantalla que delega aprobar/denegar en Supabase Auth.
5. **La autenticación actual por Bearer JWT de Supabase se conserva temporalmente** para clientes existentes (p. ej. `mcp-remote` con token de sesión), detrás de configuración explícita y documentada. No se elimina sin transición.

No se recomienda un proveedor externo (Auth0/Clerk/Keycloak) ni un servidor OAuth propio: todos obligan a resolver el puente entre la identidad externa y `auth.users`/RLS, con más coste, más servicios y riesgo de vinculación insegura.

---

## 2. Contexto verificado del repositorio

### 2.1 Estado de ramas

- Rama actual: `dev`.
- `main` y `dev` apuntan al mismo commit `a8b4568`.
- No se realizó ningún cambio de código, migración ni configuración remota durante esta fase.

### 2.2 Implementación MCP actual

| Pieza | Estado real |
|---|---|
| Transporte | Streamable HTTP en `/api/mcp`, SDK `@modelcontextprotocol/server@2.5.0` |
| Autenticación | Solo `Authorization: Bearer <JWT Supabase>` verificado por JWKS (`jose`), `iss = <SUPABASE_URL>/auth/v1`, `aud = authenticated` |
| Rol | `GET /rest/v1/user_roles` con el token del usuario; fallo = `operator` |
| Herramientas | 11 de solo lectura: 7 de eventos/reservas/métricas + 4 de mesas |
| Permisos | `lib/security/permissions.ts`; `analytics.view` solo `owner`/`admin`, `tables.view` solo `owner`/`admin`/`eventos` |
| PII | Redacción en capa de aplicación; `operator` sin teléfono/notas/provenance |
| Límites | Host/Origin permitidos, rate limit por usuario, cuerpo 64 KiB, `Cache-Control: no-store` |
| Service role | No se usa para usuarios; `SUPABASE_SERVICE_ROLE_KEY` no interviene en MCP |
| OAuth | **No implementado**: no hay `/.well-known/oauth-protected-resource`, ni consentimiento, ni `get_profile` |

### 2.3 Estado de Supabase Auth relevante

- El proyecto ya requiere claves asimétricas para que funcione la validación JWKS actual; con HS256 legacy el endpoint responde 401.
- Supabase Auth ofrece OAuth 2.1 Server (beta pública): Authorization Code + PKCE S256, refresh tokens, DCR, JWKS, consent grant management (`listGrants`, `revokeGrant`) y OIDC discovery.
- Endpoints cloud:
  - Authorization: `https://<ref>.supabase.co/auth/v1/oauth/authorize`
  - Token: `https://<ref>.supabase.co/auth/v1/oauth/token`
  - JWKS: `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json`
  - Discovery AS: `https://<ref>.supabase.co/.well-known/oauth-authorization-server/auth/v1`
  - OIDC discovery: `https://<ref>.supabase.co/auth/v1/.well-known/openid-configuration`
- Requiere configurar `Site URL` y una ruta de consentimiento propia en la app; opcionalmente habilitar Dynamic Client Registration.
- Los tokens OAuth de Supabase son JWT estándar con `sub` (UUID de usuario), `role: authenticated`, `client_id`, `session_id`; son aceptados por PostgREST/RLS como el usuario.
- Los OAuth access tokens no pueden usarse contra endpoints de cuenta de Auth (`/user`, etc.); deben usar `/oauth/userinfo` para claims de perfil. Esto no afecta a las consultas PostgREST del MCP.
- Revocar un grant elimina refresh tokens/sesiones del cliente, pero **un access token ya emitido sigue siendo válido hasta `exp`** (no hay introspección por request). Mitigación: TTL corto de access token y relectura de rol en cada request.

---

## 3. Alternativas evaluadas

### 3.1 Criterios

- Compatibilidad con **ChatGPT Custom MCP** (descubrimiento PRM/AS, Authorization Code + PKCE S256, CIMD y/o DCR, tokens verificables, refresh).
- Compatibilidad con **Supabase/PostgREST/RLS** sin service role y sin duplicar el modelo de autorización.
- **Vinculación segura** con usuarios existentes de Radisson (`auth.users` + `user_roles`), sin confiar en email ni permitir vincular cuentas ajenas.
- Renovación y revocación de tokens.
- Costes y límites del plan gratuito.
- Complejidad de mantenimiento y servicios adicionales.

### 3.2 Comparativa

| Criterio | Supabase Auth OAuth 2.1 Server (**recomendado**) | Auth0 / Okta | Clerk / WorkOS | Keycloak / AS propio (incl. librerías tipo Better Auth OAuth) | Servidor OAuth propio desde cero |
|---|---|---|---|---|---|
| ChatGPT Custom MCP | Compatible vía OAuth 2.1 + DCR. CIMD pendiente upstream (PR abierto). `resource`→`aud` pendiente upstream (PR abierto), mitigable con hook | Compatible; Auth0 soporta CIMD (ajuste de tenant), DCR y audience por resource con perfil de compatibilidad | Compatible con CIMD/DCR según producto; auditoría de resource indicators desigual | Keycloak: DCR sí, CIMD limitado/no estándar; `resource` depende de versión. Librerías: control total pero superficie propia | Control total, pero hay que implementar y mantener todo |
| Compatibilidad Supabase | **Nativa**: tokens Supabase aceptados por PostgREST/RLS; `sub` = `auth.uid()`; mismo pool de usuarios | Baja/media: Supabase no acepta tokens Auth0 en RLS sin third-party auth/mapping; `sub` externo no coincide con `auth.users`; requiere linking o emisión de token Supabase | Igual que Auth0: requiere integración third-party/mapping y sincronía de identidad | Requiere mapear identidad externa ↔ `auth.users` y emitir/intercambiar tokens Supabase; complejidad alta | Máxima: habría que emitir tokens compatibles con RLS o consultar con token Supabase aparte |
| Vinculación segura de usuarios | **Sin tabla nueva**: el consentimiento Supabase autentica al usuario real y el token lleva su UUID. Email no se usa como prueba | Requiere tabla de vinculación `external_sub ↔ auth.users` y flujo verificado; riesgo de cuentas duplicadas o linking incorrecto si se usa email | Igual: tabla de vinculación y sincronización | Igual: tabla de vinculación + federación/importación; o Supabase Auth como IdP intermedio (doble salto) | Diseño propio de linking, consentimiento, revocación y auditoría |
| Renovación / revocación | Refresh tokens OAuth gestionados por Supabase; `revokeGrant` invalida refresh/sesiones del cliente; access token válido hasta `exp` (mitigar con TTL corto) | Avanzada, con revocación de grants y sesiones; access tokens igual hasta exp salvo introspección | Buena, según plan y producto | Configurable (Keycloak revocación por sesión/cliente); librerías propias: implementación manual | A implementar completo |
| Costes / plan gratuito | **Incluido en todos los planes; sin coste separado**. Consume MAU (Free: 50.000 MAU; Pro: 100.000). Proyecto Free se pausa tras 1 semana de inactividad | Free ~25k MAU (verificar plan vigente); features avanzadas y enterprise pueden requerir pago | Free limitado (MAU y features; verificar plan vigente); SSO/enterprise de pago | Keycloak: coste de infraestructura/operación; librería propia: sin licencia pero horas de mantenimiento y seguridad | Coste oculto alto en desarrollo, auditoría y mantenimiento |
| Complejidad de mantenimiento | Baja: se reutiliza Auth existente; añade metadata PRM, ruta de consentimiento y validación de token OAuth | Media-alta: dos sistemas de identidad, mapping, webhooks/sincronización, rotación de claves y configuración de Supabase third-party auth | Media-alta, similar | Alta: operar Keycloak (HA, upgrades, backups) o mantener implementación propia | Muy alta y riesgo de seguridad crítico |
| Servicios adicionales | **Ninguno** (solo Supabase + Next.js/Vercel) | Proveedor SaaS extra + configuración Supabase | Proveedor SaaS extra + configuración Supabase | Servidor/infra adicional (Docker/VM/DB) o backend extra en Vercel | Backend/servidor OAuth y almacenamiento de códigos/tokens |
| Encaje con la restricción “no segundo backend” | **Sí** | No (salvo complejidad extra) | No | No | No |

### 3.3 Análisis por alternativa

#### A) Supabase Auth OAuth 2.1 Server (recomendado)

**Ventajas decisivas**

- Es el mismo proveedor de identidad que ya autentica a los usuarios y del que ya depende el MCP.
- El token OAuth es un JWT Supabase con el mismo `sub` que `auth.uid()`; RLS y `user_roles` siguen aplicando sin cambios y sin token exchange.
- No hay que crear tabla de vinculación ni aceptar email/IDs del modelo; el consentimiento se completa dentro de la sesión autenticada de Supabase del propio usuario.
- Sin coste adicional de OAuth; solo MAU ya existente.
- Refresh/revoke y consent UI tienen soporte oficial.

**Brechas actuales verificadas y mitigaciones**

| Brecha | Impacto | Mitigación propuesta |
|---|---|---|
| CIMD aún no desplegado en hosted (PR `#2895` abierto) | ChatGPT usará DCR (o cliente pre-registrado) en lugar de URL de metadata como `client_id` | Habilitar DCR en Supabase y planificar verificación de metadata; si el proyecto hosted ya anuncia `client_id_metadata_document_supported: true`, ChatGPT lo usa automáticamente. Alternativa operativa: cliente público pre-registrado con PKCE (`none`) para evitar límite de DCR por IP y proliferación de clientes |
| `resource` → `aud` aún no desplegado (PR `#2894` abierto); tokens con `aud: authenticated` | El MCP no puede exigir audiencia ligada al resource sin compensación; riesgo de replay de tokens entre resource servers | **Custom Access Token Hook** en Supabase que, para tokens OAuth del cliente MCP, emita `aud: ["authenticated", <MCP_RESOURCE_URL>]`; el MCP exige que `aud` contenga exactamente el resource canónico. Validar en staging el claim real y que PostgREST siga aceptando el token. Si `#2894` ya está desplegado, usar la vinculación nativa y no el hook |
| Scopes personalizados no soportados (issue `#2977`) | No se pueden expresar permisos finos por scope en el AS | Mantener autorización por rol/permisos en servidor (requisito ya existente); validar en el token los scopes OIDC concedidos (`openid profile email`) y no prometer scopes de aplicación. Documentar la limitación |
| `offline_access` no aparece en la lista de scopes soportados de Supabase | ChatGPT documenta que necesita refresh tokens/`offline_access` según proveedor | Verificar en el flujo real que Supabase devuelve refresh token y que ChatGPT renueva; si ChatGPT exige `offline_access` anunciado, evaluar si Supabase lo acepta/emite o documentar el comportamiento observado antes de cerrar Fase 6 |
| Access token válido hasta `exp` tras revocar/deshabilitar | Ventana residual de acceso | Configurar access token TTL corto (p. ej. 15 min o menos), relectura de `user_roles` en cada request (revocación de rol inmediata) y refresh fallido tras revocar grant/deshabilitar usuario |
| DCR con límite por IP compartido y creación de filas por conexión | Riesgo de fallos al conectar muchos usuarios desde `chatgpt.com` | Preferir CIMD cuando esté disponible; si no, cliente pre-registrado o DCR con seguimiento/monitorización de clientes y limpieza |
| OAuth 2.1 Server en beta pública | Cambios upstream | Fijar pruebas de contrato de metadata/token y revisar changelog antes de upgrades; el MCP valida fail-closed |

**Implicación operativa:** no requiere secretos nuevos en la app; hay que habilitar en el proyecto Supabase: claves asimétricas, OAuth Server, consent path (y DCR o cliente registrado), Site URL; y eventual hook SQL si se usa la mitigación de `aud`.

#### B) Auth0 / Okta / Clerk / WorkOS (proveedor externo)

- Cumplen mejor el estándar MCP “puro” (CIMD y audience binding en algunos casos), pero **no encajan con Supabase RLS**: los tokens externos no son aceptados por PostgREST como usuario Supabase sin configurar third-party auth o emitir/intercambiar tokens Supabase.
- Obligan a una tabla de vinculación `proveedor_sub ↔ auth.users`, con riesgo de linking incorrecto y más superficie de seguridad; el consentimiento del proveedor no prueba por sí solo que el usuario sea el mismo de Radisson salvo flujo adicional.
- Añaden SaaS, coste/plan, otra fuente de usuarios y sincronización, incumpliendo la preferencia de no añadir servicios ni backend.
- **Descartado** para esta integración.

#### C) Keycloak / servidor OAuth propio

- Elimina dependencia de la beta de Supabase, pero traslada la complejidad a infraestructura propia (Docker/VM, base de datos, upgrades, backups, claves, consent, DCR/CIMD, revocación) y **sigue necesitando** resolver identidad ↔ Supabase para RLS.
- Un OAuth desde cero (aunque sea con librerías) tiene riesgo crítico de implementación y mantenimiento.
- **Descartado** salvo que Supabase no pudiera habilitar OAuth en el proyecto; en ese caso habría que reevaluar con nueva aprobación.

---

## 4. Recomendación y consecuencias

### 4.1 Recomendación

1. **Authorization Server:** Supabase Auth OAuth 2.1 Server del mismo proyecto.
2. **Resource Server:** Next.js `/api/mcp` (sin cambios de arquitectura).
3. **Registro de clientes:**
   - CIMD si el proyecto Supabase lo anuncia en `/.well-known/oauth-authorization-server/auth/v1` (`client_id_metadata_document_supported: true`).
   - Si no, DCR habilitado o cliente público pre-registrado (PKCE S256, `token_endpoint_auth_method=none`, redirect URI exacta). Nunca secretos públicos en repositorio ni redirects arbitrarias.
4. **Vinculación de identidad:** `sub` del token = `auth.users.id`. Sin tabla de identidades OAuth. Sin confiar en email. Rol resuelto en cada request desde `user_roles` con el token del usuario.
5. **Audiencia/resource:** PRM publica el resource canónico (`<MCP_PUBLIC_URL>/api/mcp`); el MCP valida que el token OAuth tenga `aud` con ese resource. Mientras Supabase no soporte RFC 8707 nativo, usar Custom Access Token Hook en Supabase para emitir `aud` con el resource (y mantener `authenticated` para RLS/PostgREST).
6. **Scopes:** anunciar y validar scopes OIDC permitidos; autorización efectiva por rol/permisos de `lib/security/permissions.ts`.
7. **Transición:** conservar el Bearer JWT Supabase actual para clientes existentes con una bandera explícita y documentada; no es aceptable como sustituto del flujo OAuth para ChatGPT. El nuevo flujo OAuth no usa service role.
8. **Consentimiento:** nueva ruta Next.js de consentimiento que use la sesión Supabase actual y las APIs `getAuthorizationDetails` / `approveAuthorization` / `denyAuthorization`; mostrar cliente, redirect host, scopes y resource.

### 4.2 Flujo objetivo (alto nivel)

```text
ChatGPT
  │ 1. POST /api/mcp sin token
  ▼
Next.js /api/mcp ──► 401 + WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource"
  │ 2. ChatGPT lee PRM (resource, authorization_servers, scopes)
  │ 3. ChatGPT lee AS metadata de Supabase (PKCE S256, DCR/CIMD, endpoints)
  │ 4. ChatGPT (DCR/CIMD/cliente) redirige al usuario a Supabase /oauth/authorize
  ▼
Supabase Auth ──► redirige a /oauth/consent de la app
  │ 5. Usuario ya autenticado en Radisson ve consentimiento y aprueba
  │ 6. Supabase emite code a redirect URI de ChatGPT (PKCE S256, state, resource)
  │ 7. ChatGPT intercambia code + code_verifier en /oauth/token
  ▼
ChatGPT recibe access_token (JWT Supabase con sub, client_id, aud resource) + refresh_token
  │ 8. POST /api/mcp con Authorization: Bearer <access_token>
  ▼
Next.js /api/mcp
  │ 9. Valida Host/Origin, firma JWKS, iss, aud/resource, exp/nbf, scopes, client_id
  │ 10. Resuelve rol actual en user_roles con el token del usuario (nunca headers/args)
  │ 11. Rate limit + handler MCP con Principal por request
  ▼
Herramientas de solo lectura → repositorios con token del usuario → RLS Supabase
```

### 4.3 Consecuencias que requieren aprobación

- Aceptar Supabase OAuth 2.1 Server **en beta pública** como dependencia del flujo.
- Aceptar que hoy el registro será DCR o cliente pre-registrado hasta que CIMD esté disponible en hosted; o esperar a CIMD si se exige estrictamente.
- Aceptar un **Custom Access Token Hook** en Supabase para audiencia/resource si el proyecto hosted no trae aún `#2894` (configuración de proyecto Supabase, no migración de esquema de la app; se documentará y probará).
- Aceptar que **no habrá scopes personalizados** del proveedor; la autorización fina seguirá siendo por rol desde `user_roles`.
- Aceptar construir la pantalla de consentimiento en Next.js y habilitar/ajustar configuración de Supabase (claves asimétricas, Site URL, OAuth server, DCR/cliente, hook).
- Aceptar conservar temporalmente el JWT Supabase directo para clientes existentes mediante bandera de transición.

---

## 5. Plan propuesto para fases siguientes (solo tras aprobación)

| Fase | Cambios previstos |
|---|---|
| 1 — Descubrimiento | `/.well-known/oauth-protected-resource` (y ruta con path si aplica), `401` con `WWW-Authenticate` `resource_metadata`; validación de metadata AS de Supabase; consentimiento y registro según decisión aprobada |
| 2 — Vinculación | Sin migración de linking: `sub` → `user_roles`. Documentar/verificar hook de `aud` si se aprueba. Pruebas de usuario deshabilitado/rol revocado |
| 3 — Protección MCP | Extender `lib/mcp/auth.ts`: aceptar token OAuth (issuer, aud/resource, exp/nbf, scopes, client_id) y mantener JWT legacy tras flag; identidad solo desde token; rol re-resuelto por request |
| 4 — Herramientas | Mantener las 11 herramientas y permisos; evaluar `get_profile` con `_meta["openai/profile"]=true`, ID opaco estable y sin argumento de usuario; revisar descripciones |
| 5 — Pruebas | Unitarias + integración HTTP real contra handler Next.js + PostgreSQL/Supabase cuando sea posible; OAuth negativos, PKCE/state/redirect/resource/issuer/aud/exp, refresh/revoke, roles y revocación, redacción PII, ausencia de escrituras |
| 6 — ChatGPT | Guía con URL pública HTTPS real (sin inventarla), metadata, redirect URI exacta de ChatGPT, variables Vercel, conectar/desconectar/renovar; prueba con MCP Inspector |

### 5.1 Variables de entorno previstas (sin secretos nuevos)

- Ya existentes: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_APP_URL` / `APP_ALLOWED_ORIGINS`.
- Nuevas mínimas previstas: `MCP_PUBLIC_URL` (origen/URL canónica del resource, p. ej. `https://<dominio>/api/mcp` o base), `MCP_LEGACY_JWT_ENABLED` (transición), y opcional de rate limit ya existente.
- En Supabase (no en Vercel): activar OAuth Server, Site URL, consent path, claves asimétricas, DCR/cliente OAuth y, si aplica, Custom Access Token Hook.
- Nunca: `SUPABASE_SERVICE_ROLE_KEY` en variables `NEXT_PUBLIC_*`, en el flujo OAuth ni en herramientas MCP.

### 5.2 Limitaciones conocidas a documentar en la entrega final

- CIMD y `resource` nativo dependen de versiones hosted de Supabase; se documentará el estado real verificado.
- Scopes personalizados no disponibles en Supabase Auth.
- Revocación de access token no es inmediata hasta `exp`; se mitiga con TTL corto y relectura de permisos.
- `get_profile` solo podrá devolver email/nombre si el scope OIDC correspondiente fue concedido y está disponible; el identificador será el `sub`/UUID o un identificador opaco estable derivado de él.
- No se asume URL de producción ni despliegue; faltan datos reales del proyecto/dominio para Fase 6.

---

## 6. Decisión solicitada

Antes de escribir código OAuth o crear migraciones, confirmar:

1. **Proveedor:** Supabase Auth OAuth 2.1 Server como Authorization Server (recomendado) frente a proveedor externo o servidor propio.
2. **Registro de clientes:** aceptar DCR/cliente pre-registrado mientras CIMD no esté en hosted, o esperar a CIMD.
3. **Resource/audience:** aceptar Custom Access Token Hook en Supabase si el proyecto hosted aún no vincula `aud` al `resource` (o esperar a `#2894`).
4. **Scopes:** aceptar scopes OIDC estándar de Supabase y autorización por rol en servidor.
5. **Transición:** mantener JWT Supabase directo para clientes existentes detrás de bandera hasta migrarlos.

Sin esta aprobación no se implementa OAuth ni se crean migraciones, conforme a la instrucción de la ficha.
