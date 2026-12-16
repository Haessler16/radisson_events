# Ficha 01 — Implementación de la capa de lectura MCP

| Campo | Valor |
|---|---|
| Proyecto | Radisson Eventos |
| Rama | `dev` |
| Fecha | 2026-12-15 |
| Tipo | Implementación de arquitectura de lectura MCP |
| Estado | Implementada y verificada localmente; **sin deploy de producción** |
| Cambios remotos | Ninguno (no se ejecutó SQL ni se modificó Supabase remoto) |

---

## 1. Resumen ejecutivo

La Ficha 01 agrega un camino de lectura independiente para MCP sin reemplazar `DataStore`, sin duplicar el modelo de dominio y sin abrir escritura. La implementación se divide en cuatro capas:

1. **Contrato de lectura** (`lib/application/events/ports.ts`): proyecciones seguras, paginación por cursor y datos mínimos para métricas.
2. **Repositorios**:
   - `lib/supabase/read-repository.ts` — producción, PostgREST con el token del usuario y sin service role.
   - `lib/store/json-read-repository.ts` — solo desarrollo/pruebas; usa `snapshot()` internamente.
3. **Servicios de aplicación** (`lib/application/events/*-service.ts`): validación Zod, autorización por rol, redacción de DTOs, reglas de métricas y comparación.
4. **Adaptador MCP** (`lib/mcp/` + `app/api/mcp/route.ts`): siete herramientas de solo lectura, autenticación Bearer con JWKS de Supabase, Host/Origin, rate limit y cuerpo acotado.

Resultado verificado:

- **179 pruebas**, **174 pasan**, **0 fallan**, **5 omitidas** (fixtures XLSX, igual que la línea base).
- `typecheck` sin errores.
- `next build` exitoso; `/api/mcp` aparece como ruta dinámica.
- Línea base original: 135 pruebas, 130 pasan, 0 fallan, 5 omitidas; typecheck limpio.

No se modificó ninguna migración SQL, ninguna pantalla ni el `DataStore` existente.

---

## 2. Alcance y no alcance

### Incluido

- Puerto `EventReadRepository` con seis operaciones de lectura.
- Repositorio Supabase de producción con columnas explícitas, filtros y keyset.
- Repositorio JSON de desarrollo/pruebas con el mismo contrato.
- DTOs explícitos, redacción y autorización por rol.
- Siete herramientas MCP de solo lectura.
- Autenticación JWT de Supabase contra JWKS, resolución de rol en `public.user_roles`.
- Validación de Host/Origin, rate limit por usuario, límite de cuerpo y `Cache-Control: no-store`.
- Pruebas de repositorio, servicios, Supabase fake, autenticación y herramientas MCP.

### Excluido deliberadamente

- Herramientas de escritura, importación, empleados, pagos individuales o auditoría.
- Segundo modelo de dominio o reemplazo de `DataStore`.
- Cambios de UI o de comportamiento de las pantallas.
- Migraciones SQL nuevas o cambios en Supabase remoto.
- Deploy de producción.
- Flujo OAuth interactivo completo (metadata/DCR); se documenta como pendiente.

---

## 3. Arquitectura por capas

```
Cliente MCP
   │  Authorization: Bearer <access_token Supabase>
   ▼
app/api/mcp/route.ts
   │  Host → Origin → Content-Type → JWT/JWKS → user_roles → rate limit
   ▼
lib/mcp/server.ts  (fábrica por request; AuthInfo validado)
   │
   ├── lib/mcp/tools.ts        (7 herramientas, solo lectura)
   └── lib/application/events/ (validación, autorización, DTOs, métricas)
          │
          ├── lib/supabase/read-repository.ts   (producción)
          └── lib/store/json-read-repository.ts (dev/test)
                 │
                 └── lib/domain/  (reglas existentes: pricing, analytics, types)
```

### 3.1 Contrato de lectura

`EventReadRepository` expone:

| Método | Uso |
|---|---|
| `listEventTypes` | tipos de evento paginados |
| `listEventEditions` | ediciones filtradas por tipo/situación/año |
| `getEventEdition` | detalle de una edición |
| `listReservations` | reservas con proyección segura |
| `getReservation` | detalle; sensible solo si `sensitive: true` |
| `getEditionMetricsData` | datos mínimos para `computeEditionMetrics` |

Proyecciones:

- `SafeReservationRow`: solo campos operativos. No incluye `phone`, `notes`, `sourceRaw`, `sourceFile/Sheet/Row`, `statusOverrideReason`, `canceledReason` ni `dataQualityFlags`.
- `SensitiveReservationFields`: se consultan únicamente cuando el Principal es admin.
- `source` y `statusOverride` permanecen en la fila interna porque el estado derivado depende del override, pero **no se exponen en los DTOs de lista**.

### 3.2 Paginación por cursor

- Formato: JSON base64url `{ v: 1, s: scope, k: sortKey, id, f: fingerprint }`.
- `f` es SHA-256 estable de los filtros; un cursor de otra combinación se rechaza con `INVALID_CURSOR`.
- Tamaño por defecto: 25; máximo: 100.
- Claves:
  - tipos de evento: `slug ASC, id ASC`;
  - ediciones: `edition_year DESC NULLS LAST, slug ASC, id ASC`;
  - reservas: `created_at DESC, id DESC`.

### 3.3 DTOs y redacción

- `ReservationSummary` no contiene campos prohibidos; se verificó con `FORBIDDEN_RESERVATION_LIST_KEYS`.
- `ReservationDetailAuthorized` agrega PII/provenance solo después de `canViewSensitiveReservation`.
- `balanceCents`, `creditCents` y `paidCents` provienen de `summarizePayments()`; nunca se inventan valores.
- Los estados se derivan con `deriveStatus()` existente.
- Las métricas se calculan con `computeEditionMetrics()` existente; no se duplicó la fórmula.

### 3.4 Repositorio Supabase

- Usa **solo** `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` y el access token del usuario.
- Nunca consulta `SUPABASE_SERVICE_ROLE_KEY`.
- Selecciona columnas explícitas por operación.
- Filtros y orden se aplican en PostgREST; keyset sin `OFFSET`.
- Errores 401/403/404/5xx se traducen a `EventReadError` seguro.
- Métricas:
  - consulta como máximo `MAX_EDITION_RESERVATIONS` filas;
  - usa `Prefer: count=exact` y `Content-Range` para detectar si el total supera 5.000;
  - si el total excede el límite, responde `RESULT_TOO_LARGE`; **nunca calcula sobre datos truncados**.

### 3.5 Repositorio JSON

- Solo desarrollo/pruebas.
- `snapshot()` se usa únicamente aquí, nunca en producción MCP.
- Implementa los mismos filtros, orden, cursores, proyecciones y límites que Supabase.
- Las pruebas comparan el DTO de una misma reserva entre JSON y Supabase.

---

## 4. Árbol de archivos

### Nuevos

```
app/api/mcp/route.ts                         Endpoint MCP (Host/Origin/auth/rate limit)
lib/mcp/auth.ts                              JWT Supabase + JWKS + user_roles
lib/mcp/server.ts                            Fábrica McpServer por request
lib/mcp/tools.ts                             Siete herramientas de solo lectura
lib/application/events/authorization.ts      Principal y reglas de rol
lib/application/events/cursor.ts             Cursor opaco, fingerprint, página
lib/application/events/dto.ts                DTOs públicos
lib/application/events/errors.ts             Errores tipados y mapeo de upstream
lib/application/events/event-read-service.ts Servicio de tipos/ediciones
lib/application/events/index.ts              Exportaciones y fábrica por Principal
lib/application/events/metrics-service.ts    Métricas y comparación (límite 5.000)
lib/application/events/ports.ts              Contrato del repositorio
lib/application/events/redaction.ts          Mapeo DTO y guardas de campos prohibidos
lib/application/events/reservation-read-service.ts Servicio de reservas
lib/application/events/schemas.ts            Schemas Zod estrictos
lib/store/json-read-repository.ts            Repositorio JSON (dev/test)
lib/supabase/read-repository.ts              Repositorio Supabase (producción)
tests/read-repository.test.ts
tests/application-services.test.ts
tests/supabase-read-repository.test.ts
tests/mcp-auth.test.ts
tests/mcp-tools.test.ts
docs/mcp/FICHA_01_MCP_IMPLEMENTATION.md       Este documento
```

### Modificados

```
package.json                 + @modelcontextprotocol/server, jose
pnpm-lock.yaml               lockfile actualizado con pnpm 9.15.9
lib/validation.ts            corrección de compatibilidad Zod 4 (Fase 0)
lib/domain/analytics.ts      tipo de `snapshots` ampliado a Pick<..., 'eventId'>
lib/supabase/rest.ts         rango, metadatos y `selectRange` con count exacto
middleware.ts                excluye `/api/mcp` del CSRF por cookie
```

### No modificados

```
supabase/migrations/**       sin cambios
app/(páginas)/**             sin cambios de UI
lib/store/json-store.ts      sin cambios
lib/store/seed.ts            sin cambios
docs/mcp/FICHA_00_MCP_AUDIT.md  intacto
```

---

## 5. Herramientas MCP (siete, solo lectura)

| Herramienta | Entrada | Salida |
|---|---|---|
| `list_event_types` | `limit?`, `cursor?` | tipos paginados |
| `list_event_editions` | `eventTypeId?`, `status?`, `year?`, `limit?`, `cursor?` | ediciones paginadas |
| `get_event_edition` | `eventId` | detalle de edición |
| `list_reservations` | `eventId?`, `query?`, `includeWaitlist?`, `includeCanceled?`, `limit?`, `cursor?` | resumen seguro |
| `get_reservation` | `reservationId` | detalle seguro/admin |
| `get_edition_metrics` | `eventId`, `includeWaitlist?` | métricas agregadas |
| `compare_editions` | `referenceEventId`, `comparisonEventId`, `includeWaitlist?` | diferencias |

Reglas:

- No existe herramienta de escritura.
- `list_reservations` excluye canceladas y lista de espera por defecto.
- `get_reservation` redacta PII para operator y la incluye solo para admin.
- `compare_editions` exige el mismo tipo de evento; valores históricos incompletos quedan `null`.
- Errores de aplicación se devuelven como contenido de error con código seguro.

---

## 6. Seguridad

### 6.1 Autenticación

- Solo `Authorization: Bearer <token>`.
- El token se verifica con `jose` contra `${SUPABASE_URL}/auth/v1/.well-known/jwks.json`.
- `issuer`: `${SUPABASE_URL}/auth/v1`; `audience`: `authenticated`.
- `exp` es obligatorio y se valida.
- El rol se lee de `public.user_roles` con el token del usuario; sin fila o con error → `operator`.
- Nunca se confía en `x-user-id`, `x-role`, `x-actor-id` ni headers arbitrarios.
- Sin configuración de Supabase Auth: **503 cerrado por defecto**.
- Token ausente/inválido/expirado/firma incorrecta/issuer o audience incorrectos: **401**.

### 6.2 Host y Origin

- `hostHeaderValidationResponse` con hostnames de `APP_ALLOWED_ORIGINS`, `NEXT_PUBLIC_APP_URL`, `APP_URL` y variables de Vercel.
- `localhost` solo fuera de producción.
- Sin allowlist en producción: todas las requests se rechazan.
- `originValidationResponse` rechaza un Origin presente no permitido; permite ausencia de Origin para clientes MCP no-browser.
- `/api/mcp` se excluye del CSRF por cookie en `middleware.ts`, porque usa Bearer y no cookies.

### 6.3 Límites y abuso

- `maxRequestBodySize: 64 KiB`.
- `Content-Type: application/json` obligatorio en POST.
- Rate limit por usuario autenticado: 120 requests / 60 s, bucket `mcp_read`.
- `Cache-Control: no-store`.
- `X-Content-Type-Options: nosniff`.

### 6.4 Service role y RLS

- El repositorio de producción no importa ni usa `getServiceRoleConfig`.
- Todas las consultas usan el token del usuario, por lo que RLS sigue aplicando.
- La proyección/redacción de aplicación es obligatoria incluso si RLS permite leer filas completas.

---

## 7. Decisiones técnicas

| Decisión | Motivo | Alternativa rechazada |
|---|---|---|
| Puerto de lectura propio | Evita acoplar MCP a `snapshot()` y permite keyset/columnas | Consultar `snapshot()` en producción |
| Dos repositorios con el mismo contrato | Supabase real + JSON determinista para pruebas | Un solo repositorio con `if` de entorno |
| Cursores opacos con fingerprint | Paginación estable y sin mezclar filtros | `OFFSET` o cursor con PII |
| Proyección antes de la consulta | No se seleccionan columnas sensibles en listas | Filtrar después de traer todo |
| `computeEditionMetrics` reutilizado | Una sola regla financiera | Duplicar fórmulas en MCP |
| `summarizePayments` reutilizado | Saldo/crédito consistentes | Calcular pagos a mano |
| JWKS + `user_roles` | Verificación real y rol desde BD | Confiar en claims o headers |
| `count=exact` en métricas | Evita truncamiento por `db-max-rows` | Asumir que `Range` devuelve todo |
| JSON solo dev/test | Producción nunca cae a archivo local | Fallback JSON en producción |
| Siete herramientas explícitas | Superficie mínima y auditable | Exponer CRUD genérico |

### Nota sobre el estado derivado

El estado de reserva no es una columna de base de datos. Por eso `list_reservations` no acepta un filtro por estado en esta ficha; un filtro derivado requeriría un escaneo acotado y queda para Ficha 02.

---

## 8. Dependencias y compatibilidad

| Paquete | Versión resuelta | Requisito | Estado |
|---|---|---|---|
| `@modelcontextprotocol/server` | `2.5.0` | Node `>=20`, Zod `^4.2.0` | compatible |
| `jose` | `6.3.1` | Node `>=20`, ESM | compatible |
| `zod` | `4.6.7` | — | compatible |
| `next` | `15.5.29` | — | sin cambios |
| `@supabase/supabase-js` | `2.120.0` | — | sin cambios |
| Node local | `v24.22.2` | `engines.node >=20` | compatible |
| pnpm | `9.15.9` | lockfile v9 | usado vía `corepack` |

Motivos documentados:

- El SDK v2 usa `createMcpHandler` web-standard, adecuado para Next.js App Router.
- No se instaló `@modelcontextprotocol/node` porque no se usa un servidor Node `(req, res)`.
- No se instaló `@modelcontextprotocol/client`; las pruebas MCP usan el handler HTTP y parsing SSE, evitando una dependencia extra.
- `jose` se eligió por verificación JWKS/JWT estándar y soporte ESM en Node 20+.

---

## 9. Verificación real

Comandos ejecutados con `corepack pnpm@9.15.9`:

### Pruebas

```
ℹ tests 179
ℹ pass 174
ℹ fail 0
ℹ cancelled 0
ℹ skipped 5
ℹ todo 0
```

Las 5 omitidas son las mismas fixtures XLSX de la línea base; no se alteró ese comportamiento.

### Typecheck

```
tsc --noEmit
```

Sin errores.

### Build

```
✓ Compiled successfully
├ ƒ /api/mcp    188 B    103 kB
```

Build de producción exitoso. No se hizo deploy.

### Comparación con línea base

| Métrica | Línea base | Final |
|---|---|---|
| Pruebas totales | 135 | 179 |
| Pasan | 130 | 174 |
| Fallan | 0 | 0 |
| Omitidas | 5 | 5 |
| Typecheck | limpio | limpio |
| Build | exitoso | exitoso |

Se agregaron 44 pruebas.

---

## 10. Cobertura de pruebas de seguridad

### Repositorio y servicios

- Lista de reservas sin `phone`, `notes`, `sourceRaw`, provenance ni motivos internos.
- Detalle de operator sin PII; detalle de admin con PII.
- Cursor inválido y cursor de otro filtro rechazados.
- Canceladas y lista de espera ocultas por defecto.
- Cortesía gratuita: total 0, pagado 0, saldo 0, crédito 0, estado `Pago`.
- Métricas históricas incompletas: `receivedCents` y `pendingCents` en `null`.
- Comparación de tipos distintos rechazada.
- Límite de métricas: `RESULT_TOO_LARGE`.
- Entradas inválidas: `INVALID_INPUT`.

### Supabase fake

- La consulta de lista no contiene columnas sensibles.
- Detalle de operator no consulta columnas sensibles; admin sí.
- Búsqueda textual elimina metacaracteres de PostgREST.
- Cursor keyset genera fragmentos `created_at.lt/eq`.
- Métricas usan `Range` y detectan exceso por total exacto.
- Errores 401/403/500 se mapean sin filtrar mensajes crudos.
- Paridad de DTO JSON/Supabase para la misma reserva.

### MCP

- Exactamente siete herramientas, ninguna de escritura.
- Herramienta inexistente (`delete_reservation`) falla.
- `list_reservations` no devuelve campos prohibidos.
- `get_reservation` oculta PII al operator y la muestra al admin.
- Argumentos inválidos y recursos ausentes devuelven error seguro.
- Métricas y comparación respetan reglas del dominio.
- Requests concurrentes operator/admin no mezclan datos.
- Fábrica sin `AuthInfo` falla cerrada.
- Token válido, expirado, firma incorrecta, issuer/audience incorrectos y ausencia de token cubiertos.
- Sin configuración de auth: 503.

---

## 11. Limitaciones y OAuth pendiente

1. **JWKS asimétrico requerido.** La verificación usa JWKS. Si el proyecto Supabase usa el secreto legacy HS256, los tokens fallarán cerrados (401). Para habilitar MCP hay que activar claves asimétricas en Supabase Auth o agregar una verificación HS256 explícita (no implementada para no introducir otro secreto).
2. **Sin flujo OAuth interactivo completo.** No se implementaron metadata de Protected Resource, discovery de Authorization Server ni Dynamic Client Registration. El cliente MCP debe recibir un access token de Supabase ya emitido.
3. **Sin CORS.** Clientes MCP basados en navegador no están soportados; sí clientes desktop/CLI que envían Bearer.
4. **Revocación.** Se valida `exp`; no hay introspección de revocación por request.
5. **Rate limit degradado.** Si la RPC `consume_rate_limit` no está disponible, el límite cae a memoria por instancia; en serverless eso es aproximado.
6. **Métricas acotadas a 5.000 filas por edición.** Es un límite duro y explícito; por encima responde `RESULT_TOO_LARGE`.
7. **Filtro por estado derivado ausente.** Queda para Ficha 02 con escaneo acotado.
8. **Admin detail contiene PII.** La distribución de tokens admin debe ser controlada operativamente.
9. **Sin auditoría de lecturas MCP.** No se solicitó; si se requiere trazabilidad, debe agregarse en una ficha posterior.
10. **Sin deploy ni cambios remotos.** La implementación está lista para revisión, no para producción directa.

---

## 12. Instrucciones locales

### Variables de entorno

En `.env.local`:

```bash
NEXT_PUBLIC_SUPABASE_URL="https://<proyecto>.supabase.co"
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="<publishable-key>"
APP_ALLOWED_ORIGINS="http://localhost:3000"
# Opcional para rate limit distribuido: APP_RATE_LIMIT_SALT
```

No definas `SUPABASE_SERVICE_ROLE_KEY` para MCP; no se usa.

### Levantar la app

```bash
corepack pnpm@9.15.9 dev
```

### Obtener un access token

Usa el flujo normal de Supabase Auth de la app (login) o un script con `supabase.auth.signInWithPassword`. El token debe ser un JWT de usuario con `aud=authenticated`.

### Smoke test HTTP

```bash
export TOKEN="<access_token>"
curl -sS http://localhost:3000/api/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

La respuesta es SSE; la línea `data:` contiene el JSON-RPC.

### Cliente MCP (ejemplo con `mcp-remote`)

```json
{
  "mcpServers": {
    "radisson-eventos": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://localhost:3000/api/mcp",
        "--header",
        "Authorization: Bearer ${RADISSON_MCP_TOKEN}"
      ],
      "env": {
        "RADISSON_MCP_TOKEN": "<access_token>"
      }
    }
  }
}
```

Alternativa: cualquier cliente Streamable HTTP que permita un header `Authorization` personalizado.

### Ejemplo de llamada a herramienta

```bash
curl -sS http://localhost:3000/api/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_reservations","arguments":{"limit":5}}}'
```

---

## 13. Riesgos para aprobación

| Riesgo | Impacto | Mitigación / decisión |
|---|---|---|
| Supabase con HS256 legacy | MCP responde 401 a todos | Activar claves asimétricas o aprobar verificación HS256 |
| Allowlist de Host/Origin vacía en producción | Endpoint cerrado (todo 403) | Configurar `APP_ALLOWED_ORIGINS`/`NEXT_PUBLIC_APP_URL` |
| RLS o `user_roles` mal configurados | Rol operator o datos vacíos | Verificar políticas existentes de Supabase |
| Migración 0003 (`consume_rate_limit`) ausente | Rate limit degradado a memoria | Confirmar migración aplicada |
| Tokens admin distribuidos sin control | Exposición de PII en admin detail | Gestión operativa de credenciales |
| Consultas de métricas pesadas | Latencia/carga en PostgREST | Límite 5.000 + count exact, monitorear |
| Sin CORS ni OAuth interactivo | Clientes browser no funcionan | Usar clientes desktop/CLI con token |
| Dependencia de `@modelcontextprotocol/server@2.5.0` | API v2 puede evolucionar | Versión fijada en `package.json` |
| Sin auditoría de lecturas | Menor trazabilidad | Ficha futura si se requiere |

---

## 14. Rollback

La implementación es aditiva:

1. Eliminar `app/api/mcp/` y `lib/mcp/`.
2. Eliminar `lib/application/events/` y los dos nuevos repositorios.
3. Revertir `middleware.ts` (volver a incluir `/api/mcp` en CSRF; aunque sin ruta no aplica).
4. Revertir `lib/supabase/rest.ts` y `lib/domain/analytics.ts`.
5. Quitar `@modelcontextprotocol/server` y `jose` de `package.json` y regenerar el lockfile.
6. Las migraciones y datos remotos no requieren rollback porque no se tocaron.

---

## 15. Conclusión

La Ficha 01 queda implementada como una capa de lectura aislada, autorizada, paginada y redactada, con siete herramientas MCP de solo lectura y sin acceso a escritura. La verificación local es real y comparable con la línea base. El endpoint está cerrado por defecto y depende de configuración explícita de Supabase Auth y de la allowlist de Host/Origin. No se realizó deploy ni cambio remoto; la implementación queda lista para revisión y aprobación.
