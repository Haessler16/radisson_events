# Fichas 02–06 — Auditoría y plan de implementación

| Campo | Valor |
|---|---|
| Proyecto | Radisson Eventos |
| Rama actual | `table` (HEAD `812dfa6`, igual a `dev`/`origin/dev`) |
| Fecha | 2026-12-15 |
| Estado | **Auditoría y plan validados con producto. Ningún cambio de código, migración ni base de datos aplicado todavía.** |
| Base verificada | 179 tests / 174 pass / 0 fail / 5 skipped · typecheck limpio · build OK |
| Ficha 01 | Commiteada en `812dfa6` (capa de lectura MCP read-only) |

> Este documento no modifica el sistema. Las migraciones descritas son **propuestas** y no se ejecutarán hasta aprobar las decisiones de la sección 7.

---

## 0. Estado real verificado

### 0.1 Ficha 01 (MCP read-only) — aplicada

Confirmado en el árbol de trabajo:

- `app/api/mcp/route.ts` — endpoint con Host/Origin, Bearer JWT, rate limit, body 64 KiB.
- `lib/mcp/auth.ts` — JWKS Supabase + `user_roles`, rol `admin|operator`.
- `lib/mcp/server.ts`, `lib/mcp/tools.ts` — 7 herramientas read-only.
- `lib/application/events/*` — puerto de lectura, DTOs, redacción, cursores, métricas.
- `lib/supabase/read-repository.ts` (producción, sin service role) y `lib/store/json-read-repository.ts` (dev/test).
- Tests: `read-repository`, `application-services`, `supabase-read-repository`, `mcp-auth`, `mcp-tools`.
- `docs/mcp/FICHA_01_MCP_IMPLEMENTATION.md` y `docs/mcp/FICHA_00_MCP_AUDIT.md`.

**Conclusión:** la Ficha 01 está completa y commiteada; sirve como base para ampliar el repositorio MCP en la Ficha 05.

### 0.2 Sistema de roles actual

| Elemento | Estado real |
|---|---|
| Tabla | `public.user_roles(user_id uuid PK, role text check in ('admin','operator'), created_at)` |
| Función | `public.is_admin()` = existe fila con `role='admin'` para `auth.uid()` |
| Resolución | `lib/supabase/request.ts` lee `user_roles`; **sin fila = operator** |
| Tipos | `RequestRole = 'admin' \| 'operator'`; `PrincipalRole` igual; `session.role` igual |
| Guard API | `lib/api.ts` → `auth: 'required' \| 'optional' \| 'admin'` |
| RLS | Escritura de `events`, `event_types`, `employees`, `info_blocks`, `app_settings` = `is_admin()` |
| Gestión de roles | **No existe UI ni API**. Los roles se asignan por SQL/panel de Supabase |
| Auditoría | `audit_logs` append-only; INSERT permitido con `actor_user_id = auth.uid()` |
| Navegación | `components/sidebar.tsx` muestra **todas** las secciones a todos; sin gating por rol |
| Funcionarios | SELECT para todo autenticado; INSERT/UPDATE/DELETE solo `is_admin()` |

**Puntos con supuesto de dos roles** (12 archivos, ~24 referencias): `lib/api.ts`, `lib/auth.ts`, `lib/supabase/request.ts`, `lib/application/events/authorization.ts`, `lib/mcp/auth.ts`, `components/app-provider.tsx`, `app/(painel)/eventos/page.tsx` y las 5 rutas de `app/api/events/*`.

### 0.3 Modelo de reservas y conteo canónico

- Columnas DB: `adults_count`, `children_count`, `courtesy_count` (todas `>= 0`).
- Conteo canónico ya existente: `guestsTotal = adults + children + courtesy`
  (`lib/domain/pricing.ts` y `lib/domain/analytics.ts`).
- Estado derivado: `deriveStatus()` (cancelado, lista de espera, override, pago).
- `events.id` es `uuid`; `reservations.event_id` referencia `events(id)`.
- No existe ningún modelo de mesas.

### 0.4 Estado del snapshot y riesgo de fuga

`GET /api/state` devuelve **el snapshot completo** a cualquier autenticado (`app/api/state/route.ts`). Si las mesas se agregaran a `DataSnapshot`, un `operator` las vería. Por eso el plan **no** agrega mesas al snapshot: usa un endpoint dedicado autorizado (ver 3.3).

---

## 1. Auditoría por ficha

### Ficha 02 — Roles y permisos

**Lo que ya existe**
- Identidad Supabase + rol desde `user_roles` en servidor.
- RLS por operación y `is_admin()`.
- Auditoría append-only.
- Guard `auth: 'admin'` en rutas de tipos/ediciones/período.

**Brechas frente a la matriz**
1. Solo existen `admin`/`operator`; faltan `owner` y `eventos`.
2. No hay capa central de permisos: la autorización está dispersa (`role === 'admin'`, `auth: 'admin'`, `is_admin()`).
3. La UI no oculta secciones; el sidebar no conoce roles.
4. Analytics no está restringido a owner/admin (hoy cualquier autenticado lo ve).
5. No hay administración de usuarios/roles ni auditoría de cambios de rol.
6. No hay bootstrap seguro de owner.
7. `owner` no está contemplado en ninguna política, tipo ni prueba.

**Riesgo principal:** redefinir `is_admin()` para incluir `owner` es la forma menos invasiva de que owner herede todas las escrituras administrativas sin tocar 30+ políticas; hay que documentar el cambio semántico y añadir `is_owner()` para lo exclusivo de owner.

### Ficha 03 — Modelo de datos y servicios de Mesas

**Lo que ya existe**
- `events` (edición) con `id uuid`; `reservations` con `event_id`.
- Conteo canónico de huéspedes.
- RLS por tabla/operación.
- RPC transaccionales existentes (`set_current_period`, `change_event_edition_status`) con `SECURITY DEFINER`, `search_path` fijo, advisory lock y auditoría. **Son el patrón a seguir.**

**Brechas**
1. No existen `event_tables` ni `table_assignments`.
2. No hay integridad “mesa y reserva de la misma edición” ni unicidad de asignación.
3. No hay control atómico de capacidad.
4. No hay ocupación derivada que excluya canceladas/lista de espera y cuente cortesías.
5. No hay reglas de borrado/renumeración.

**Decisión clave:** la asignación y la capacidad se resuelven en una **RPC transaccional** (no en React ni en varias llamadas). La ocupación se calcula con `adults_count + children_count + courtesy_count` de reservas activas asignadas.

### Ficha 04 — UI/UX Mesas

**Lo que ya existe**
- Tailwind + Framer Motion; componentes reutilizables (`components/ui/*`).
- Tabla de reservas (`components/reservations/reservation-table.tsx`) y página `/reservas` con filtros.
- Patrón de modales (`components/ui/modal.tsx`, `confirm-dialog.tsx`).

**Brechas**
1. No existe ruta `/mesas` ni recursos gráficos de mesa.
2. La tabla de reservas no tiene columna Mesa ni filtros de asignación.
3. No hay drag & drop ni persistencia de posiciones.
4. No hay panel de mesa ni registro de llegada.

**Decisión clave:** posiciones **normalizadas** (`0..1`) para soportar distintos tamaños; un componente gráfico por *tipo* (2/4/grande), no por mesa.

### Ficha 05 — Integración MCP

**Lo que ya existe**
- `EventReadRepository` con 6 operaciones, DTOs, redacción, cursores y métricas.
- 7 herramientas read-only y autorización por `Principal` (hoy admin/operator).

**Brechas**
1. No hay consultas de mesas en el repositorio.
2. `PrincipalRole` no contempla 4 roles.
3. `list_reservations`/`get_reservation` no incluyen mesa.
4. `get_edition_metrics`/`compare_editions` hoy permiten a ambos roles; la matriz exige solo owner/admin.
5. `canViewSensitiveReservation` hoy es solo admin; owner debe heredarlo.

**Decisión clave:** la autorización de mesas/analytics se aplica en **servicios**, no solo en las herramientas; operator nunca recibe campos de mesa ni puede invocar herramientas de mesas/analytics.

### Ficha 06 — Pruebas

**Lo que ya existe**
- 179 tests con `node:test`, fakes de Supabase y repositorio JSON.
- Baseline: 174 pass / 0 fail / 5 skipped (fixtures XLSX).

**Brecha**
- No hay infraestructura de Postgres local en tests; las RPC/RLS reales no se ejecutan hoy. Se probarán servicios y consultas con fakes; la concurrencia/RLS real se valida en staging (documentado).

---

## 2. Archivos a crear/modificar

### Ficha 02

**Crear**
```
lib/security/permissions.ts            Matriz central de permisos (puro)
lib/application/access/principal.ts    Principal (identidad) + permisos derivados
supabase/migrations/0013_roles_and_permissions.sql
```

> Decisión de producto: **sin UI ni API de usuarios/roles**. La gestión de roles se hace por RPC/DB (`admin_set_user_role`) y se audita con trigger sobre `user_roles`. No se crea `/usuarios` ni `/api/admin/users`.

**Modificar**
```
lib/supabase/request.ts        RequestRole → 4 roles; leer rol completo
lib/auth.ts                    RequestIdentity.role → 4 roles
lib/api.ts                     auth: 'admin' → permiso explícito ('users.manage', etc.)
lib/application/events/authorization.ts   PrincipalRole → 4 roles
lib/mcp/auth.ts                resolver los 4 roles (no solo admin/operator)
components/app-provider.tsx    SessionInfo.role → 4 roles
components/sidebar.tsx         NAV con permiso; filtrar por rol
app/(painel)/eventos/page.tsx  canManage por permiso, no por 'admin'
app/(painel)/layout.tsx        (si se usa guard de grupo)
app/(painel)/analise/page.tsx  guard server-side owner/admin
app/api/events/**              auth por permiso
lib/validation.ts              zod enum de roles + schema de cambio
middleware.ts                  (solo si se opta por guard de borde; ver 7.5)
```

### Ficha 03

**Crear**
```
lib/application/tables/ports.ts
lib/application/tables/dto.ts
lib/application/tables/schemas.ts
lib/application/tables/errors.ts
lib/application/tables/table-service.ts
lib/supabase/table-repository.ts
lib/store/json-table-repository.ts        (dev/test)
supabase/migrations/0014_event_tables_and_assignments.sql
```

**Modificar**
```
lib/domain/types.ts            tipos de mesa (solo si se comparten con UI)
lib/validation.ts              schemas de configuración/posiciones
```

### Ficha 04

**Crear**
```
app/(painel)/mesas/page.tsx
app/api/tables/route.ts                    GET mapa + ocupación
app/api/tables/[id]/route.ts               PATCH layout / desactivar
app/api/tables/assign/route.ts             POST asignar
app/api/tables/unassign/route.ts           POST retirar
app/api/tables/check-in/route.ts           POST llegada
components/tables/table-shape.tsx          gráfico por tipo
components/tables/table-map.tsx            grid + drag & drop
components/tables/table-panel.tsx          panel de mesa
components/tables/table-config-dialog.tsx  configuración rápida
components/tables/table-filters.tsx
```

**Modificar**
```
components/reservations/reservation-table.tsx   columna Mesa (si autorizado)
app/(painel)/reservas/page.tsx                   filtros mesa/asignación
components/sidebar.tsx                           entrada Mesas
```

### Ficha 05

**Modificar**
```
lib/application/events/ports.ts        +4 consultas de mesas
lib/application/events/dto.ts          +campos de mesa opcionales
lib/application/events/redaction.ts    redacción por permiso
lib/application/events/reservation-read-service.ts  enriquecer según rol
lib/application/events/metrics-service.ts           exigir analytics.read
lib/application/events/authorization.ts             permisos de mesas/analytics
lib/supabase/read-repository.ts        implementar 4 consultas
lib/store/json-read-repository.ts      implementar 4 consultas
lib/mcp/tools.ts                       +3 tools, enriquecer 2
```

---

## 3. Decisiones técnicas y justificación

### 3.1 Roles y permisos

- **Unión de roles:** `owner | admin | eventos | operator`.
- **Identidad separada de permisos:** `Principal` solo lleva `userId` + `role`; los permisos se derivan con `permissionsFor(role)`. Así la identidad no cambia al ajustar la matriz.
- **Matriz única** en `lib/security/permissions.ts`, consumida por UI, API y MCP. Evita divergencias.
- **`is_admin()` pasa a significar “autoridad administrativa” = owner o admin.** Motivo: owner está por encima de admin y hereda todas las escrituras administrativas sin reescribir 30+ políticas. Se añade `is_owner()` para lo exclusivo de owner (bootstrap y concesión/revocación de owner).
  - Confirmado por producto: “owner está por encima de los admins; hoy los admin hacen lo mismo que el owner”. La diferencia real es la autoridad exclusiva sobre el rol owner.
  - Alternativa rechazada: renombrar a `is_admin_or_owner()` y tocar todas las políticas → riesgo alto de omitir una.
- **Compatibilidad:** admin sigue admin; operator sigue operator; **no se asigna owner automáticamente**.

### 3.2 Bootstrap de owner

- `public.bootstrap_owner(p_email text)` `SECURITY DEFINER`, ejecutable **solo por `service_role`**.
- Reglas: falla si ya existe un owner; falla si el email no existe; idempotente si el usuario ya es owner; registra auditoría.
- Se ejecuta **manualmente una vez** en el SQL editor de Supabase (service role). No hay ruta de app que lo invoque.
- Alternativa rechazada: RPC invocable por el primer autenticado → cualquiera podría reclamar owner.
- **Sin UI de roles (decisión de producto):** `admin_set_user_role` queda como RPC para operación controlada y un trigger `AFTER INSERT/UPDATE/DELETE` en `user_roles` registra cualquier cambio en `audit_logs`, incluso si se hace por SQL directo.

### 3.3 Entrega de datos de mesas (anti-fuga)

- **No** se agregan mesas a `DataSnapshot`/`/api/state`.
- Nuevo `GET /api/tables?eventId=...` autorizado a owner/admin/eventos, con RLS en `event_tables`/`table_assignments`.
- La columna “Mesa” en `/reservas` se compone en cliente a partir de ese endpoint autorizado; `operator` nunca lo recibe.
- Alternativa rechazada: filtrar el snapshot por rol → más superficie de error y acopla el snapshot a permisos.

### 3.4 Asignación atómica

- RPC `assign_reservation_to_table(...)` `SECURITY DEFINER`:
  1. valida permiso (`can_manage_tables()` o service_role);
  2. `pg_advisory_xact_lock(hashtext('event_table:'||id))` + `SELECT ... FOR UPDATE` de la mesa;
  3. valida que reserva y mesa sean de la misma edición;
  4. excluye canceladas/lista de espera;
  5. calcula ocupación con `adults+children+courtesy`;
  6. valida capacidad;
  7. crea/actualiza asignación (mover si ya estaba en otra mesa);
  8. audita.
- `unique(reservation_id)` impide doble asignación incluso bajo carrera.
- Alternativa rechazada: validar en React o encadenar llamadas REST no transaccionales.

### 3.5 Ocupación y llegada

- Ocupación = suma de huéspedes de reservas asignadas activas (no canceladas, no waitlist). **Cortesías cuentan lugares.**
- Llegada (`checked_in_at`) es estado separado; no altera ocupación.
- Estados: `available` (0), `partial` (<capacity), `full` (=capacity).

### 3.6 Renumeración y borrado

- `table_number` único por edición; renumerar **no cambia `id`**.
- Renumeración en dos fases (temporal negativo) para evitar colisiones de unicidad.
- No se elimina una mesa con asignaciones activas: RPC devuelve error; se desactiva (`is_active=false`) solo si está vacía.

### 3.7 Analytics

- Restringido a owner/admin en UI, API y MCP.
- **Limitación honesta:** analytics se deriva de `reservations`, que operator puede leer. RLS no puede ocultar el agregado sin ocultar las reservas. Por eso la restricción es de **servidor** (permiso), no de RLS. Se documenta.

### 3.8 Funcionarios

- Lectura para los 4 roles (como hoy).
- **Escritura para los 4 roles** (decisión explícita de producto). Esto amplía el RLS actual, que era `is_admin()`, y **contradice la recomendación original** de la ficha (“no conceder CRUD completo automáticamente”). Queda registrado como excepción aprobada.
- La autorización de la operación sigue pasando por la capa central de permisos; si más adelante se quiere granularidad por operación, se añade sin cambiar el modelo.

### 3.9 Secciones fuera de la matriz

- **Importar, Sincronización, Auditoría e Información: disponibles para los cuatro roles por ahora** (decisión de producto).
- No se añade gating nuevo a esas secciones; se mantiene el comportamiento actual (`auth: 'required'`) y se documenta como pendiente de revisión futura.

---

## 4. Migraciones propuestas (no aplicadas)

### 4.1 `0013_roles_and_permissions.sql`

Resumen (no ejecutado):

```sql
-- 1. Ampliar el check de roles sin borrar datos
alter table public.user_roles drop constraint if exists user_roles_role_check;
alter table public.user_roles add constraint user_roles_role_check
  check (role in ('owner','admin','eventos','operator'));

-- 2. is_admin() pasa a incluir owner (compatibilidad con políticas existentes)
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.user_roles
    where user_id = auth.uid() and role in ('admin','owner')
  );
$$;

-- 3. Helpers
create or replace function public.is_owner() returns boolean ...;      -- role='owner'
create or replace function public.has_role(p_roles text[]) returns boolean ...;
create or replace function public.can_manage_tables() returns boolean ...; -- owner/admin/eventos
create or replace function public.can_view_analytics() returns boolean ...; -- owner/admin

-- 4. RPCs de administración de usuarios (SECURITY DEFINER, auditadas)
public.admin_list_users() returns table(user_id uuid, email text, role text, created_at timestamptz)
public.admin_set_user_role(p_user_id uuid, p_role text, p_request_id text) returns jsonb
-- reglas: actor owner/admin; solo owner concede/revoca owner;
-- admin no puede modificar a un owner; no se puede quedar sin owner.

-- 5. Bootstrap (solo service_role)
public.bootstrap_owner(p_email text) returns jsonb
```

Notas:
- No se toca `auth.users`.
- No se reasigna ningún rol existente.
- `user_roles` sigue sin SELECT global; la lista de usuarios sale de RPC autorizada.

### 4.2 `0014_event_tables_and_assignments.sql`

Resumen (no ejecutado):

```sql
create table public.event_tables (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete restrict,
  table_number integer not null check (table_number > 0),
  table_type text not null check (table_type in ('two','four','large')),
  capacity integer not null check (capacity in (2,4,6,8)),
  position_x numeric(6,5) not null default 0 check (position_x between 0 and 1),
  position_y numeric(6,5) not null default 0 check (position_y between 0 and 1),
  rotation integer not null default 0 check (rotation between -360 and 360),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, table_number),
  check (
    (table_type='two'   and capacity=2) or
    (table_type='four'  and capacity=4) or
    (table_type='large' and capacity in (6,8))
  )
);

create table public.table_assignments (
  id uuid primary key default gen_random_uuid(),
  event_table_id uuid not null references public.event_tables(id) on delete restrict,
  reservation_id uuid not null references public.reservations(id) on delete restrict,
  assigned_at timestamptz not null default now(),
  assigned_by_employee_id uuid references public.employees(id) on delete set null,
  assigned_by_user_id text,
  checked_in_at timestamptz,
  checked_in_by_employee_id uuid references public.employees(id) on delete set null,
  checked_in_by_user_id text,
  unique (reservation_id)  -- como máximo una asignación activa
);

-- RLS: solo owner/admin/eventos
-- trigger: reserva y mesa deben ser de la misma edición
-- RPCs: create_event_tables, update_table_layout, assign_reservation_to_table,
--       unassign_reservation, check_in_reservation, deactivate_event_table,
--       renumber_event_tables
-- vista/función: ocupación derivada (available/partial/full)
```

---

## 5. Pruebas a añadir (Ficha 06)

| Área | Caso |
|---|---|
| Roles | admin sigue admin; operator sigue operator; no se crea owner automático |
| Permisos | matriz completa por rol y sección |
| Rutas/API | 403 server-side para secciones no permitidas (analytics, mesas) |
| Funcionarios | lectura y escritura para los 4 roles (decisión de producto) |
| Otras secciones | Importar/Sincronización/Auditoría/Información accesibles a los 4 roles |
| Mesas | operator no accede (API + MCP + RLS fake) |
| Analytics | eventos/operator rechazados |
| Capacidad | 2, 4, 6, 8 |
| Cortesías | cuentan como lugares |
| Reserva | sin asignar, cancelada, waitlist |
| Capacidad | reserva mayor que mesa → rechazo |
| Edición | reserva de otra edición → rechazo |
| Doble asignación | unique/reserva ya asignada |
| Concurrencia | dos asignaciones simultáneas no exceden capacidad |
| Borrado | mesa con asignaciones no eliminable |
| Posiciones | persisten normalizadas |
| MCP | redacción por rol; sin tools de escritura; paridad UI/Repository/MCP |

**Sobre concurrencia/RLS reales:** los tests actuales no levantan Postgres. Se añadirán tests de servicios con fakes y, **opcionalmente**, un script de integración con `supabase start` para validar las RPC. La validación definitiva de RLS/concurrencia se hará en staging, sin tocar producción.

---

## 6. Resultados actuales y esperados

| Métrica | Actual (verificado) | Esperado al cerrar 02–06 |
|---|---|---|
| Tests | 179 (174 pass / 5 skip) | +~45–60 nuevos |
| Typecheck | limpio | limpio |
| Build | OK | OK |
| Migraciones | 0001–0012 | +0013, +0014 (no aplicadas) |

Los resultados reales se registrarán tras cada ficha, igual que en la Ficha 01.

---

## 7. Decisiones validadas con producto

| # | Decisión | Resultado |
|---|---|---|
| 1 | Semántica de `is_admin()` | **owner hereda admin**: `is_admin()` = owner/admin; `is_owner()` para lo exclusivo |
| 2 | Bootstrap de owner | **Función `service_role`** (`bootstrap_owner(email)`), manual y auditada |
| 3 | Gestión de usuarios/roles | **Solo RPC/DB**, sin UI ni API; trigger de auditoría en `user_roles` |
| 4 | Desasignación | **Borrado físico** + `unique(reservation_id)`; historial en `audit_logs` |
| 5 | Entrega de mesas | **Endpoint `/api/tables`**; `/api/state` intacto |
| 6 | Importar/Sincronización/Auditoría/Información | **Todos los roles por ahora** (sin gating nuevo) |
| 7 | Funcionarios | **Escritura para los cuatro roles** (excepción aprobada a la recomendación original) |
| 8 | Analytics | **Permiso de servidor** (UI/API/MCP); RLS no oculta agregados derivados de reservas |

**Valores por defecto asumidos (corregir si no aplica):**

9. **Owner en MCP:** owner y admin ven PII en `get_reservation` (owner hereda admin).
10. **Numeración de migraciones:** `0013_roles_and_permissions.sql` y `0014_event_tables_and_assignments.sql`.
11. **Capacidad de mesa grande:** 6 u 8; reducir solo si la nueva capacidad ≥ ocupación actual.

### Riesgos abiertos

- **Funcionarios para los cuatro roles** contradice el texto original “no conceder CRUD completo automáticamente”. Se implementa como excepción explícita; si se quiere revertir, basta con volver a `is_admin()` en las políticas de `employees`.
- **Analytics** no puede ocultarse por RLS sin ocultar reservas; la garantía es de servidor (permiso). Se documenta como limitación consciente.
- **RLS/concurrencia reales** no se ejecutan en los tests actuales; se validan en staging con `supabase start` (opcional) antes de cualquier despliegue.
- **Migraciones** se crean como archivos, pero **no se aplican remotamente** en esta fase.

---

## 8. Orden de ejecución recomendado

1. **Ficha 02** (roles/permisos) — base para todo lo demás.
2. **Ficha 03** (modelo + RPC + servicios).
3. **Ficha 04** (UI Mesas + columna/filtros en Reservas).
4. **Ficha 05** (MCP: repositorio, tools, autorización).
5. **Ficha 06** (pruebas transversales + verificación final).

Cada ficha se entregará con auditoría, archivos, decisiones, migración propuesta, pruebas y resultados reales, sin aplicar migraciones remotas ni desplegar.
