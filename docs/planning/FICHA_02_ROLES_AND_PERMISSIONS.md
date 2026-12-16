# Ficha 02 — Sistema de roles y permisos (informe de entrega)

| Campo | Valor |
|---|---|
| Rama | `table` |
| Base | `812dfa6` (`dev`/`origin/dev`, Ficha 01 aplicada) |
| Fecha | 2026-12-16 |
| Migración propuesta | `supabase/migrations/0013_roles_and_permissions.sql` (**no aplicada**) |
| Deploy | **Ninguno** |
| Dependencias nuevas | Ninguna |
| Mesas / `/api/state` / MCP tools nuevas | No tocados (Ficha 03/04/05) |

---

## 1. Archivos creados y modificados

### Creados

| Archivo | Propósito |
|---|---|
| `lib/security/permissions.ts` | Matriz central `AppRole` / `Permission` / `ROLE_PERMISSIONS` / `permissionsFor` / `hasPermission` / `isAppRole`. |
| `lib/application/access/principal.ts` | `Principal` (identidad) con permisos derivados; `normalizePrincipal`, `createPrincipal`, `principalHasPermission`. |
| `lib/supabase/server-role.ts` | Resolución server-side del papel en Server Components (cookies + `user_roles`, falla cerrado a `operator`). |
| `components/ui/access-denied.tsx` | Aviso server-side de acceso restringido (sin cargar datos de la sección). |
| `app/(painel)/analise/analise-client.tsx` | Código cliente de Analytics movido desde `page.tsx`. |
| `app/(painel)/eventos/events-client.tsx` | Código cliente de Eventos movido desde `page.tsx`. |
| `supabase/migrations/0013_roles_and_permissions.sql` | Roles, helpers, bootstrap, RPC de rol, auditoría por trigger, RLS de empleados. |
| `tests/permissions.test.ts` | Matriz completa, Principal, schemas Zod, analytics en servicio. |
| `docs/planning/FICHA_02_ROLES_AND_PERMISSIONS.md` | Este informe. |

### Modificados

| Archivo | Cambio |
|---|---|
| `lib/supabase/request.ts` | `RequestRole` = `AppRole`; `user_roles.role` se valida con `isAppRole`; ausencia/valor inválido = `operator`. |
| `lib/auth.ts` | `RequestIdentity.role: AppRole`; PIN/demo siguen como `admin` (solo fuera de producción). |
| `lib/api.ts` | `auth: 'admin'` reemplazado por `permission?: Permission`; 401 vs 403; mensaje 403 genérico. |
| `lib/application/events/authorization.ts` | `Principal` re-exportado desde `access/principal.ts`; `assertCanViewAnalytics`, `canViewAnalytics`, `canViewSensitiveReservation` por permiso. |
| `lib/application/events/index.ts` | Exporta las nuevas guardas. |
| `lib/application/events/metrics-service.ts` | Exige `analytics.view` en `getEditionMetrics` y `compareEditions` (la construcción del servicio sigue permitida para los demás servicios). |
| `lib/mcp/auth.ts` | Resuelve los cuatro papeles; `principalFromAuthInfo` construye Principal normalizado. |
| `app/api/session/route.ts` | Devuelve `role` + `permissions` para renderizado del cliente. |
| `components/app-provider.tsx` | `SessionInfo.role: AppRole \| null` + `permissions: Permission[]`. |
| `components/sidebar.tsx` | NAV con permiso por entrada; filtrado con `hasPermission`; botón Importar gateado por `import.use`. |
| `app/(painel)/analise/page.tsx` | Server Component: exige `analytics.view`; si falta, muestra AccessDenied. |
| `app/(painel)/eventos/page.tsx` | Server Component: exige `events.manage`. |
| `app/(painel)/eventos/events-client.tsx` | `canManage = hasPermission(session?.role, 'events.manage')`. |
| `app/api/events/**` (5 rutas) | `auth: 'admin'` → `permission: 'events.manage'`. |
| `app/api/analytics/snapshot/route.ts` | Exige `analytics.view` (el cron por `CRON_SECRET` sigue igual). |
| `lib/validation.ts` | `appRoleSchema`, `adminSetUserRoleSchema` (Zod strict). |
| `tests/security.test.ts`, `tests/application-services.test.ts`, `tests/mcp-auth.test.ts`, `tests/mcp-tools.test.ts`, `tests/supabase-read-repository.test.ts` | Ajustados a 4 roles/permisos y pruebas de migración 0013. |

No se modificó `app/api/state/route.ts`, el middleware de sesión, las fórmulas de `computeEditionMetrics()` ni la sincronización de Excel. No se agregó UI/API de usuarios ni herramientas MCP nuevas.

---

## 2. Migración SQL

El SQL completo está en **`supabase/migrations/0013_roles_and_permissions.sql`** (transacción `begin; … commit;`). Bloques:

1. **Roles:** `user_roles_role_check` → `('owner','admin','eventos','operator')`. No se reasigna ningún rol existente; no se crea owner ni fila por defecto.
2. **Helpers:** `current_app_role()`, `is_admin()` (owner/admin), `is_owner()` (solo owner), `can_manage_tables()` (owner/admin/eventos), `can_view_analytics()` (owner/admin). Todos `SECURITY DEFINER`, `search_path = public, pg_temp`, tablas calificadas, `EXECUTE` revocado de `public` y concedido a `authenticated`.
3. **Auditoría:** `audit_user_roles_change()` + trigger `user_roles_audit` (`AFTER INSERT OR UPDATE OR DELETE ON user_roles`). Registra `papel_atribuido` / `papel_alterado` / `papel_removido` en `audit_logs` con `entity_type='user_role'`, `entity_id=user_id`, `before_state`/`after_state`, `actor_user_id` (si hay JWT) y `metadata.contexto` (`authenticated` / `service_role` / `system`). Para `service_role` no inventa `auth.uid()`: usa `actor_label='Serviço (service_role)'` y `actor_user_id=null`.
4. **Bootstrap:** `bootstrap_owner(p_email)` (`SECURITY DEFINER`), `EXECUTE` revocado de `public`/`anon`/`authenticated` y concedido solo a `service_role`. Busca en `auth.users` por email, serializa con `pg_advisory_xact_lock(hashtext('user_roles_admin'))`, es idempotente si el usuario ya es owner y falla si ya existe otro owner. No crea cuentas.
5. **RPC de rol:** `admin_set_user_role(p_user_id uuid, p_role text, p_request_id text default null)` (`SECURITY DEFINER`), `EXECUTE` solo para `authenticated`, con autorización interna (`auth.uid()` + `is_admin()`), validación de usuario/rol, bloqueo de concurrencia, reglas de owner y `set_config('app.audit_request_id', …)` para el trigger. `operator` se representa borrando la fila (ausencia = operator), coherente con el comportamiento histórico.
6. **RLS de empleados:** `employees_select_authenticated` (`using (true)`), `employees_insert_authenticated` (`with check (true)`), `employees_update_authenticated` (`using (true) with check (true)`), `employees_delete_authenticated` (`using (true)`), todas `TO authenticated`. Se eliminan las antiguas `*_admin`. `anon` sin privilegios.

> **Nota de aplicación:** la migración no se ejecutó en Supabase remoto ni local. Debe revisarse y probarse primero en staging.

---

## 3. Matriz final implementada

Archivo: `lib/security/permissions.ts`.

| Permiso | owner | admin | eventos | operator |
|---|---:|---:|---:|---:|
| `dashboard.view` | ✅ | ✅ | ✅ | ✅ |
| `reservations.view` | ✅ | ✅ | ✅ | ✅ |
| `reservations.manage` | ✅ | ✅ | ✅ | ✅ |
| `reservations.view_sensitive` | ✅ | ✅ | ❌ | ❌ |
| `tables.view` | ✅ | ✅ | ✅ | ❌ |
| `tables.manage` | ✅ | ✅ | ✅ | ❌ |
| `analytics.view` | ✅ | ✅ | ❌ | ❌ |
| `events.view` | ✅ | ✅ | ✅ | ✅ |
| `events.manage` | ✅ | ✅ | ❌ | ❌ |
| `employees.view` | ✅ | ✅ | ✅ | ✅ |
| `employees.manage` | ✅ | ✅ | ✅ | ✅ |
| `import.use` | ✅ | ✅ | ✅ | ✅ |
| `sync.use` | ✅ | ✅ | ✅ | ✅ |
| `audit.view` | ✅ | ✅ | ✅ | ✅ |
| `information.view` | ✅ | ✅ | ✅ | ✅ |
| `users.manage` | ✅ | ✅ | ❌ | ❌ |
| `users.manage_owner` | ✅ | ❌ | ❌ | ❌ |

- `owner` = todos los permisos.
- `admin` = todos menos `users.manage_owner`.
- `eventos` = base operativa + mesas; sin Analytics ni administración de eventos/usuarios.
- `operator` = base operativa; sin mesas, Analytics ni administración de eventos/usuarios.
- `events.view` permite leer ediciones (necesario para reservas/dashboard); `events.manage` gobierna la administración (página y API).

---

## 4. `is_admin()`, `is_owner()` y `admin_set_user_role`

### `is_admin()`
Devuelve `true` cuando `auth.uid()` tiene fila en `public.user_roles` con rol `owner` o `admin`. Al redefinirla (en vez de crear otra función y tocar 30+ políticas), **owner hereda automáticamente** todas las políticas administrativas existentes (`events`, `event_types`, `info_blocks`, `app_settings`, etc.) sin reescribirlas. `eventos`/`operator` siguen devolviendo `false`.

### `is_owner()`
Devuelve `true` exclusivamente para `role = 'owner'`. Se usa dentro de `admin_set_user_role` para decidir quién puede conceder/revocar owner. Deja preparada la autoridad exclusiva del propietario para futuras operaciones.

### `admin_set_user_role`
RPC transaccional:
- Exige `authenticated` con `is_admin()` (owner/admin). `anon` y `public` no tienen `EXECUTE`.
- Valida `p_user_id` (existe en `auth.users`) y `p_role` (`owner|admin|eventos|operator`).
- Toma `pg_advisory_xact_lock(hashtext('user_roles_admin'))` y bloquea la fila objetivo (`FOR UPDATE`), evitando carreras con bootstrap u otra asignación.
- Si el rol efectivo no cambia, devuelve `changed: false`.
- Si el actor no es owner: no puede conceder `owner` ni tocar a un owner existente (`42501`).
- Si se quita `owner` al último owner, rechaza (`23514`).
- Aplica el cambio: `operator` borra la fila; los demás roles hacen upsert.
- La auditoría la registra el trigger `user_roles_audit` (no se duplica en la RPC). El request id se propaga por `app.audit_request_id`.

No existe UI ni ruta HTTP de usuarios/roles en esta ficha.

---

## 5. Procedimiento manual de bootstrap del primer Owner

1. Confirmar que el usuario ya existe en **Supabase Auth** (`auth.users`); la función no crea cuentas.
2. Verificar que no exista ningún owner todavía:
   ```sql
   select user_id, role from public.user_roles where role = 'owner';
   ```
3. Ejecutar una única vez con privilegio de servicio (`service_role`, nunca con la anon key ni desde la app):
   ```sql
   select public.bootstrap_owner('pessoa@exemplo.com');
   ```
   - Desde el SQL editor de Supabase (contexto `postgres`) también funciona; la función acepta `service_role` o ausencia de JWT, y rechaza `authenticated`/`anon`.
   - Desde un backend confiable: llamar la RPC con `service_role` key y body `{ "p_email": "pessoa@exemplo.com" }`.
4. Resultado esperado: `{"ok": true, "changed": true, "userId": "...", "role": "owner"}`.
   - Si ya existe owner: error `23514` (usar `admin_set_user_role`).
   - Si el usuario no existe: error `P0002`.
   - Si se repite para el mismo usuario: `changed: false`.
5. La operación queda en `audit_logs` vía trigger (`papel_atribuido` / `papel_alterado`, contexto `service_role` o `system`).
6. `REVOKE`/`GRANT` de la función limitan su ejecución a `service_role`; no hay ruta HTTP que la invoque.

---

## 6. Políticas RLS modificadas

| Tabla | Antes | Después |
|---|---|---|
| `public.employees` SELECT | `authenticated using (true)` | igual (los 4 roles) |
| `public.employees` INSERT | `is_admin()` | **`authenticated with check (true)`** |
| `public.employees` UPDATE | `is_admin()` | **`authenticated using (true) with check (true)`** |
| `public.employees` DELETE | `is_admin()` | **`authenticated using (true)`** |
| Resto de tablas que usan `is_admin()` | solo `admin` | `owner` + `admin` por herencia de `is_admin()` (sin reescribir políticas) |
| `public.user_roles` | select own; sin INSERT/UPDATE/DELETE para `authenticated` | igual; escritura solo por `SECURITY DEFINER` (`bootstrap_owner`/`admin_set_user_role`) |

`employees` a los cuatro roles es una **excepción aprobada explícitamente** por producto; contradice la recomendación inicial de no conceder CRUD a todos. Para revertirla basta con volver a `is_admin()` en esas cuatro políticas.

---

## 7. Analytics y MCP

- **Página `/analise`:** Server Component valida `analytics.view`; si falta, renderiza `AccessDenied` y no monta el componente cliente.
- **API:** `POST /api/analytics/snapshot` exige `analytics.view`. El cron `GET/POST /api/analytics/snapshot/cron` sigue autenticado por `CRON_SECRET`.
- **Servicios:** `MetricsService.getEditionMetrics` y `compareEditions` llaman `assertCanViewAnalytics` (lanza `EventReadError('FORBIDDEN')` para `eventos`/`operator`).
- **MCP:** `get_edition_metrics` y `compare_editions` fallan con `FORBIDDEN` para `eventos`/`operator` y funcionan para `owner`/`admin`; `get_reservation` conserva PII solo para `owner`/`admin`; `list_reservations` sigue redactando. No hay service role en MCP.
- **Limitación documentada:** `/api/state` sigue entregando el snapshot crudo (reservas, pagos, `metricSnapshots`, `legacyFinancials`) a los cuatro roles, porque las reservas son necesarias para la operación y las fórmulas de Analytics derivan de ellas. La restricción de Analytics es de **servidor** (página/API/servicios/MCP); RLS no puede ocultar el agregado sin ocultar las reservas. Queda como limitación consciente de esta ficha.

---

## 8. Pruebas añadidas / actualizadas

### Nuevas (`tests/permissions.test.ts`)
- Matriz completa de los cuatro roles permiso por permiso.
- `owner` ⊇ `admin`; `admin` sin `users.manage_owner`.
- `eventos` sin Analytics/eventos.manage/usuarios/PII; `operator` sin mesas/Analytics/eventos.manage/usuarios/PII.
- Secciones compartidas por los cuatro roles.
- Papel ausente/inválido falla cerrado; `permissionsFor` no muta la matriz.
- `Principal`: permisos recalculados (un `permissions` falsificado se ignora); identidad inválida rechazada.
- Schemas Zod `appRoleSchema` / `adminSetUserRoleSchema`.
- `assertCanViewAnalytics` y `MetricsService` permiten owner/admin y rechazan eventos/operator.
- Migración 0013 (assertivas de SQL) en `tests/security.test.ts`: check de roles, `is_admin` owner/admin, `is_owner`, `can_manage_tables`, `can_view_analytics`, bootstrap restringido a `service_role` + advisory lock, RPC con autorización/reglas/último owner, trigger de auditoría, políticas de empleados.

### Actualizadas
- `tests/security.test.ts`: 401 vs 403 por permiso (eventos/operator analítica; admin/owner; `users.manage_owner`).
- `tests/application-services.test.ts`: Principal con permisos; PII owner/admin; métricas con admin.
- `tests/mcp-tools.test.ts`: métricas con admin; nueva prueba de denegación para eventos/operator y liberación owner/admin.
- `tests/mcp-auth.test.ts`: los cuatro roles en el resolvedor; Principal deriva permisos.
- `tests/supabase-read-repository.test.ts`: Principal con permisos.

### Cobertura y límites de validación

| Aspecto | Cómo se probó |
|---|---|
| Matriz de permisos, Principal, servicios, MCP, guardas de API | Tests unitarios reales con `node:test` y fakes/JSON repo. |
| Sintaxis/estructura de la migración 0013 | Assertivas estáticas sobre el SQL; **no** se ejecutó el SQL. |
| RLS, RPCs, concurrencia real, `bootstrap_owner`, trigger y `auth.uid()/auth.role()` | **Requieren validación real en Supabase local o staging** (no hay Postgres en la suite actual). |

Validación pendiente recomendada en staging:
1. Aplicar `0013` en staging.
2. Verificar que `admin`/`operator` existentes conservan su rol y que no se creó owner.
3. Probar `bootstrap_owner` con `service_role`, con `authenticated` (debe fallar) y con un segundo owner (debe fallar).
4. Probar `admin_set_user_role`: admin→eventos/operator/admin; admin intentando owner (falla); admin tocando owner (falla); owner concediendo/revocando; último owner (falla); concurrencia de dos cambios (serializada).
5. Verificar inserciones en `audit_logs` para INSERT/UPDATE/DELETE y contexto `service_role`.
6. Verificar RLS de `employees` para los cuatro roles (lectura y escritura).
7. Verificar que Analytics sigue denegado por API/MCP para eventos/operator.

---

## 9. Resultados reales

Ejecutado con el gestor declarado en `package.json` (`pnpm@9.15.9` vía `corepack`):

| Comando | Resultado |
|---|---|
| `corepack pnpm@9.15.9 test` | **193 tests · 188 pass · 0 fail · 5 skipped** (baseline 179/174/0/5) |
| `corepack pnpm@9.15.9 typecheck` | **Limpio** (`tsc --noEmit`) |
| `corepack pnpm@9.15.9 build` | **OK** (`Compiled successfully`, 11/11 páginas) |

---

## 10. Problemas encontrados y decisiones pendientes

1. **Mensaje 403:** se unificó a `"Você não tem permissão para executar esta operação."` para no revelar el rol ni la matriz. Si producto quiere mensajes específicos, debe aprobarse.
2. **Página `/eventos`:** se añadió guarda server-side con `events.manage` además del ocultamiento en navegación, por coherencia con “las páginas deben validar en servidor”. Si eventos debe poder ver (solo lectura) la administración de ediciones, cambiar la guarda a `events.view` y el NAV a `events.view`.
3. **`operator` en `user_roles`:** `admin_set_user_role` materializa `operator` borrando la fila (ausencia = operator), pero **no** se eliminan filas `operator` ya existentes en la migración para no tocar datos. Ambas representaciones se resuelven como `operator`.
4. **Analytics vía `/api/state`:** limitación consciente descrita en la sección 7; no se modificó `/api/state` según el alcance.
5. **Funcionarios para los cuatro roles:** implementado por decisión de producto; anotado como excepción a la recomendación original de la ficha.
6. **RLS/RPC reales:** pendientes de validación en Supabase local/staging antes de aplicar en producción.

---

## 11. Confirmaciones

- **No se aplicó ninguna migración remota** (ni local). `0013_roles_and_permissions.sql` quedó únicamente como archivo en el repositorio.
- **No se hizo deploy** a producción ni a ningún entorno.
- **No se agregaron dependencias.**
- **No se implementaron Mesas**, ni `event_tables`/`table_assignments`, ni UI/API de usuarios, ni herramientas MCP nuevas, ni cambios en `/api/state` o en las fórmulas de Analytics.
- **No se asignó owner automáticamente** ni se cambiaron roles existentes durante la migración.
