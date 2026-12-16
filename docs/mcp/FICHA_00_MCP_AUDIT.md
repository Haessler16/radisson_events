# Ficha 00 — Auditoría y preparación de arquitectura para MCP

| Campo | Valor |
|---|---|
| Proyecto | Radisson Eventos |
| Rama auditada | `dev` |
| Fecha | 2026-12-14 |
| Tipo | Auditoría técnica y diseño previo, sin implementación |
| Estado | Documento de decisión para habilitar la Ficha 01 |
| Cambios de código | Ninguno. Este documento es el único artefacto nuevo |

---

## 1. Resumen ejecutivo

La aplicación está bien preparada para incorporar MCP sin crear un segundo modelo de dominio. Las reglas críticas —métricas de edición, estado de reserva, tratamiento de datos históricos, permisos y protecciones de escritura— ya viven en `lib/domain/` y en las migraciones de Supabase. El trabajo pendiente no es reescribir el dominio, sino **separar la lectura de la escritura** y **exponer un contrato de lectura acotado, autorizado y paginado**.

Hoy existe una sola vía de lectura: `DataStore.snapshot()`. Esa vía devuelve tablas completas, incluye datos personales y no permite filtrar ni paginar en origen. Un servidor MCP construido directamente sobre `snapshot()` sobrecargaría la base, mezclaría responsabilidades y ampliaría innecesariamente la superficie de exposición de PII.

La recomendación es introducir:

1. un puerto de lectura independiente, `EventReadRepository`, con proyecciones y paginación opaca;
2. servicios de aplicación en `lib/application/events/` que autoricen, redacten y mapeen a DTOs;
3. un adaptador MCP delgado que solo traduzca herramientas a esos servicios;
4. autenticación OAuth 2.1 para MCP remoto, con Supabase Auth como servidor de autorización y el endpoint MCP como resource server, validando el token del usuario y resolviendo el rol desde `public.user_roles`;
5. SDK MCP v2 (`@modelcontextprotocol/server@2.5.0`) sobre el handler web estándar de Next.js.

La única dependencia bloqueante es de plataforma: el SDK v2 exige Node `>=20` y Zod `^4.2.0`. El proyecto declara Zod `^3.24.1` y no fija `engines`. Por eso la Ficha 01 debe comenzar con una **Fase 0** de actualización controlada de Zod/Node, sin cambios funcionales.

**Veredicto:** arquitectura compatible y lista para Ficha 01, condicionada a completar la Fase 0. No se requiere NestJS, no se requiere service role para usuarios y no se debe duplicar la fórmula de métricas.

### Línea base verificada

- `npm test`: 135 pruebas, **130 pasan**, **0 fallan**, **5 omitidas** por fixtures XLSX ausentes.
- `npm run typecheck`: **sin errores**.
- No se modificó ningún archivo de aplicación, migración, test ni configuración.

---

## 2. Objetivo, alcance y restricciones

### 2.1 Objetivo

Preparar la arquitectura para un servidor MCP que permita consultar información de eventos y reservas con las mismas reglas de negocio, seguridad y calidad de datos que la aplicación actual, **sin implementar todavía** el servidor MCP.

### 2.2 Alcance auditado

| Área | Archivos principales |
|---|---|
| Dominio | `lib/domain/analytics.ts`, `types.ts`, `pricing.ts`, `event-status.ts`, `pagination.ts` |
| Stores | `lib/store/types.ts`, `index.ts`, `json-store.ts` |
| Supabase | `lib/supabase/store.ts`, `rest.ts`, `request.ts`, `env.ts`, mappers |
| Autenticación | `lib/auth.ts`, `lib/security/*` |
| Pipeline API | `lib/api.ts`, `app/api/**` |
| Validación | `lib/validation.ts` |
| Persistencia | `supabase/migrations/0001` a `0012` |
| Pruebas | `tests/*.test.ts` |
| Plataforma | `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, `next.config.ts` |

### 2.3 Restricciones respetadas

- No se implementó servidor MCP ni se instalaron dependencias MCP.
- No se modificó base de datos ni migraciones.
- No se alteraron reglas de dominio, financieras, históricas ni de autorización.
- No se creó un segundo modelo de dominio.
- Se preserva la compatibilidad JSON Store / Supabase Store.
- No se propone usar `SUPABASE_SERVICE_ROLE_KEY` para consultas normales de usuarios MCP.
- No se confía en headers arbitrarios como identidad.

### 2.4 Fuera de alcance

- Escrituras vía MCP (crear/editar reservas, pagos, importaciones).
- Sustituir la UI actual o el pipeline de API existente.
- Cambiar el esquema de datos o las políticas RLS.
- Desplegar OAuth o configurar proyectos Supabase reales.

---

## 3. Estado actual de la arquitectura

### 3.1 Capas y responsabilidades

| Capa | Responsabilidad | Evidencia |
|---|---|---|
| Dominio puro | Reglas de métricas, estado, precios, periodos, calidad histórica | `lib/domain/analytics.ts`, `pricing.ts`, `event-status.ts` |
| Store | Contrato de escritura y `snapshot()`; selección JSON/Supabase | `lib/store/types.ts`, `lib/store/index.ts` |
| Persistencia Supabase | Cliente REST con token de usuario, mappers, RLS | `lib/supabase/rest.ts`, `store.ts` |
| Autenticación | Identidad desde cookies Supabase; rol desde `user_roles` | `lib/auth.ts`, `lib/supabase/request.ts` |
| API | Origin/CSRF, rate limit, validación, 401/403, logging | `lib/api.ts` |
| Interfaz | Consumo de `/api/*` y `snapshot()` | `app/`, `lib/client-api.ts` |
| Pruebas | Reglas de negocio y seguridad con `node:test` | `tests/` |

### 3.2 Vía de lectura actual

1. La ruta llama a `getStore(request)`.
2. `getStore` exige sesión Supabase y construye un `SupabaseStore` por request con el access token del usuario.
3. `SupabaseStore.snapshot()` ejecuta `loadData()` y carga las tablas principales completas (eventos, reservas, pagos, empleados); auditoría e importaciones tienen límites fijos.
4. La UI filtra, ordena y pagina en cliente.

Implicaciones:

- No hay lectura por identificador ni filtros en origen.
- No hay paginación de servidor.
- El costo de una consulta MCP sería proporcional al tamaño total de la base.
- La proyección de columnas no existe: el RLS permite filas completas, incluyendo teléfono y notas.

### 3.3 Autenticación y autorización actuales

- `getRequestSession()` lee cookies con `@supabase/ssr`, valida con `getClaims()` y `getSession()`.
- El access token del usuario se usa en las llamadas REST, de modo que RLS se evalúa con `auth.uid()`.
- El rol se obtiene de `public.user_roles`; **sin fila = operator**. Cualquier fallo falla cerrado como operator.
- `getStore()` nunca cae a service role para requests de usuario. `getSystemStore()` es exclusivo para tareas agendadas.
- `authorizationFailure()` distingue 401 (sin identidad) de 403 (identidad sin rol suficiente).
- No se aceptan `x-actor-*` como identidad; `x-actor-id` solo se valida como sugerencia de funcionario.

### 3.4 Persistencia y RLS

- `0003_security_hardening.sql` define la matriz de roles y RLS.
- `0011_protect_historical_reservations.sql` protege escrituras históricas.
- RLS es de tabla/fila, **no de columna**. Un operator puede hacer `SELECT` de filas completas de reservas, incluyendo `phone` y `notes`.
- Por tanto, la redacción de PII debe ocurrir en la capa de aplicación, antes de serializar la respuesta MCP.

### 3.5 Pipeline de API y validación

- `handleRoute()` aplica Origin confiable, CSRF en mutaciones, rate limit, autenticación y autorización.
- `readJson()` limita tamaño, exige `application/json`, rechaza arrays/valores no objeto y convierte errores Zod en `ValidationError`.
- `lib/validation.ts` usa esquemas estrictos (`.strict()`), enums cerrados y límites numéricos.
- Los errores de aplicación se traducen a respuestas JSON con `requestId` y logging de seguridad.

### 3.6 Pruebas existentes

La suite cubre reglas de analítica, finanzas, periodos, estados de evento, protección histórica, importación, seguridad y stores. No existe todavía cobertura de un contrato de lectura por consulta ni de aislamiento de identidad entre requests MCP.

---

## 4. Hallazgos de auditoría

### 4.1 Tabla de hallazgos

| ID | Severidad | Hallazgo | Evidencia | Implicación |
|---|---|---|---|---|
| F-01 | Alta | Solo existe lectura mediante `snapshot()` | `lib/store/types.ts`, `json-store.ts`, `supabase/store.ts` | MCP necesitaría cargar toda la base por consulta |
| F-02 | Alta | El contrato `DataStore` mezcla lectura y escritura | `DataStore` contiene 17+ métodos de mutación | Un servidor de solo lectura no debe depender de un contrato de escritura |
| F-03 | Alta | RLS no oculta columnas sensibles | `0003_security_hardening.sql`; `SELECT` de reservas para operator | `phone`, `notes`, `sourceRaw` requieren redacción en aplicación |
| F-04 | Alta | La identidad actual depende de cookies | `getRequestIdentity()` | MCP remoto necesita bearer/OAuth, no cookies del navegador |
| F-05 | Crítica | Service role no debe usarse para usuarios | `getStore()` y comentario de `getSystemStore()` | Un atajo con service role rompería RLS y el modelo de seguridad |
| F-06 | Media | El rol se deriva de `user_roles`, sin fila = operator | `lib/supabase/request.ts` | MCP debe reutilizar exactamente esa resolución |
| F-07 | Crítica | La fórmula de métricas es única y central | `computeEditionMetrics()` | Duplicarla en MCP produciría cifras divergentes |
| F-08 | Media | `SupabaseStore.loadData()` carga tablas completas | `lib/supabase/store.ts` | Se necesitan consultas dirigidas para el nuevo repositorio |
| F-09 | Media | Zod 3 y Node no fijado bloquean SDK v2 | `package.json` (`zod ^3.24.1`, sin `engines`) | Fase 0 obligatoria antes de Ficha 01 |
| F-10 | Media | No hay metadatos OAuth ni resource server | `app/` no expone `/.well-known/*` MCP | MCP remoto no podría autenticarse de forma estándar |
| F-11 | Baja | No hay dependencias MCP | `package.json` | La instalación debe hacerse en fase controlada |
| F-12 | Media | No hay pruebas de contrato de lectura ni aislamiento por identidad | `tests/` | Riesgo de regresión silenciosa al introducir MCP |

### 4.2 Detalle de los hallazgos críticos

**F-01/F-02 — `snapshot()` no es un contrato de lectura.**

`snapshot()` devuelve `DataSnapshot` con eventos, tipos, reservas, pagos, legados, snapshots, empleados, auditoría e importaciones. Es útil para la UI actual, pero no permite responder “dame las reservas de esta edición, página 2, sin teléfono”. Un contrato de lectura debe tener métodos explícitos, filtros validados, proyecciones y límites.

**F-03 — RLS protege filas, no campos.**

Aunque el operator no pueda modificar datos, sí puede leer filas completas de reservas. La protección de `phone` y `notes` no puede depender de RLS. Debe existir una proyección de aplicación que excluya esos campos para operator y que solo los incluya para admin en una consulta de detalle autorizada.

**F-05 — service role es una frontera prohibida.**

`getSystemStore()` existe para cron de snapshots y usa `SUPABASE_SERVICE_ROLE_KEY`. Reutilizarlo para MCP eliminaría RLS, rompería la trazabilidad por usuario y convertiría un error de autorización en una fuga global. El repositorio MCP debe construirse siempre con el token del usuario.

**F-07 — una sola fórmula de métricas.**

`computeEditionMetrics()` ya resuelve cancelaciones, lista de espera, cortesías, calidad financiera histórica, snapshots y tratamiento de saldo incompleto. El repositorio debe entregar los datos fuente y el servicio debe llamar a esa función. MCP no debe calcular métricas por su cuenta.

**F-09 — brecha de plataforma.**

El manifiesto declara `zod ^3.24.1`; la instalación resuelve `3.25.76`. El SDK v1 acepta `^3.25 || ^4.0`, pero el SDK v2 exige `^4.2.0`. Además, v2 requiere Node `>=20`. La actualización debe ser explícita, con lockfile regenerado y typecheck completo.

---

## 5. Contrato de lectura independiente: `EventReadRepository`

### 5.1 Principios de diseño

1. **Solo lectura.** No expone mutaciones ni recibe `Actor` para escribir.
2. **Independiente de MCP.** MCP es un consumidor; el contrato no importa tipos del SDK.
3. **Proyecciones mínimas.** Cada método selecciona solo las columnas necesarias.
4. **Paginación en origen.** Listas siempre paginadas; nunca tablas completas.
5. **Autorización fuera del repositorio.** El repositorio no decide roles; recibe el contexto ya resuelto y aplica la proyección solicitada.
6. **Reutilización del dominio.** No reimplementa estados, métricas ni calidad financiera.
7. **Compatible JSON/Supabase.** La interfaz es única; cada store tiene su adaptador.

### 5.2 Interfaz propuesta

```ts
// lib/application/events/ports.ts

export type ReservationProjection = 'summary' | 'detail';

export type ListEventTypesInput = {
  active?: boolean;
  query?: string;
  limit?: number;
  cursor?: string | null;
};

export type ListEventEditionsInput = {
  eventTypeId?: string;
  year?: number;
  status?: 'planning' | 'open' | 'closed' | 'archived';
  includeArchived?: boolean;
  query?: string;
  limit?: number;
  cursor?: string | null;
};

export type ListReservationsInput = {
  eventId: string;
  waitlist?: boolean;
  canceled?: boolean;
  query?: string;
  limit?: number;
  cursor?: string | null;
  // `status` derivado no se filtra en Ficha 01: requiere un escaneo acotado.
  // Ver 5.3 y 5.6 para la ruta de Ficha 02.
};

export type GetReservationInput = {
  reservationId: string;
  projection: ReservationProjection;
};

export type GetEditionMetricsDataInput = {
  eventId: string;
  includeWaitlist?: boolean;
};

export interface EventReadRepository {
  listEventTypes(input: ListEventTypesInput): Promise<CursorPage<EventTypeReadModel>>;

  listEventEditions(
    input: ListEventEditionsInput,
  ): Promise<CursorPage<EventEditionReadModel>>;

  getEventEdition(input: { eventId: string }): Promise<EventEditionReadModel | null>;

  listReservations(
    input: ListReservationsInput,
  ): Promise<CursorPage<ReservationSummaryReadModel>>;

  getReservation(
    input: GetReservationInput,
  ): Promise<ReservationSummaryReadModel | ReservationDetailReadModel | null>;

  getEditionMetricsData(
    input: GetEditionMetricsDataInput,
  ): Promise<EditionMetricsSource | null>;
}

export type CursorPage<T> = {
  items: T[];
  nextCursor: string | null;
};
```

Los read models viven junto al puerto y son **proyecciones internas**, no DTOs de MCP:

```ts
export type EventTypeReadModel = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  active: boolean;
};

export type EventEditionReadModel = {
  id: string;
  eventTypeId: string | null;
  eventTypeName: string;
  eventTypeSlug: string;
  editionYear: number;
  name: string;
  slug: string;
  eventDate: string;
  status: 'planning' | 'open' | 'closed' | 'archived';
  description: string | null;
  adultPriceCents: number;
  childPriceCents: number;
  isCurrentPeriod: boolean;
  createdAt: string;
};

export type ReservationSummaryReadModel = {
  id: string;
  eventId: string;
  guestName: string;
  bookingCode: string;
  stay: boolean;
  adults: number;
  children: number;
  courtesy: number;
  totalCents: number;
  paidCents: number;
  balanceCents: number;
  creditCents: number;
  canceledAt: string | null;
  waitlist: boolean;
  statusOverride: 'Aguardando pagamento' | 'Pagamento parcial' | 'Pago' | null;
  createdAt: string;
  updatedAt: string;
};

export type ReservationDetailReadModel = ReservationSummaryReadModel & {
  phone: string;
  notes: string;
  employeeId: string | null;
  employeeName: string | null;
  source: string;
  sourceFile: string | null;
  sourceSheet: string | null;
  sourceRow: number | null;
  sourceRaw: unknown | null;
  statusOverrideReason: string | null;
  dataQualityFlags: string[];
};

export type EditionMetricsSource = {
  event: EventRecord;
  reservations: MetricsReservation[];
  payments: MetricsPayment[];
  legacyFinancials: LegacyFinancialRecord[];
  snapshots: EventMetricSnapshotRecord[];
};
```

`EditionMetricsSource` usa los tipos de `lib/domain/analytics.ts` para que el servicio pueda invocar `computeEditionMetrics()` sin conversiones que alteren reglas.

### 5.3 Semántica por método

| Método | Filtros | Orden | Proyección | Notas |
|---|---|---|---|---|
| `listEventTypes` | `active`, `query` | `name ASC` | Tipo completo no sensible | Query sobre nombre/slug; límite máximo 100 |
| `listEventEditions` | tipo, año, estado, texto | `editionYear DESC`, `name ASC`, `id` | Edición sin datos internos | Por defecto excluye `archived` salvo `includeArchived` |
| `getEventEdition` | `eventId` | — | Edición completa | Incluye tipo resuelto; `null` si no existe o RLS lo oculta |
| `listReservations` | edición obligatoria, `waitlist`, `canceled`, texto | `createdAt DESC`, `id DESC` | **Solo resumen** | Nunca selecciona `phone`, `notes`, `sourceRaw`. El estado se deriva en el servicio |
| `getReservation` | `reservationId`, proyección | — | `summary` o `detail` | `detail` solo se solicita tras autorización admin |
| `getEditionMetricsData` | `eventId`, `includeWaitlist` | — | Fuente cruda acotada | Escaneo máximo configurable; si excede, error explícito |

El estado de reserva (`Pago`, `Pagamento parcial`, `Aguardando pagamento`, `Cancelado`, `Lista de espera`) **no es una columna**: se deriva con `deriveStatus()`. Por eso la Ficha 01 no ofrece filtro por estado derivado. Si el producto lo necesita en la Ficha 02, el servicio hará un escaneo acotado de la edición, aplicará `deriveStatus()` y paginará el resultado; al superar `MAX_DERIVED_FILTER_ROWS` devolverá `RESULT_TOO_LARGE` en lugar de truncar. Los filtros `waitlist` y `canceled` sí son columnas y se aplican en origen.

### 5.4 Paginación y cursor

- Tamaño por defecto: **25**.
- Máximo: **100**.
- Cursor opaco: Base64URL de un JSON mínimo `{ v: 1, k: <sortKey>, id: <uuid>, f: <filterFingerprint> }`.
- El cursor se valida en forma y se compara `f` con el filtro actual. Un cursor de otro filtro se rechaza con `INVALID_CURSOR`.
- El cursor **no es una credencial**: no otorga acceso. Aun si se manipula, la consulta sigue sujeta a RLS y a la autorización del servicio.
- No se usa `OFFSET` para listas grandes; se usa comparación por `(sortKey, id)`.
- `nextCursor` es `null` cuando no hay más resultados. Se consulta `limit + 1` para saberlo sin un count costoso.
- Para métricas no hay cursor: se exige un límite de escaneo y un error explícito si se supera.

### 5.5 Errores del contrato

```ts
export type ReadErrorCode =
  | 'NOT_FOUND'
  | 'INVALID_CURSOR'
  | 'INVALID_INPUT'
  | 'RESULT_TOO_LARGE'
  | 'UPSTREAM_UNAVAILABLE'
  | 'AUTH_EXPIRED'
  | 'FORBIDDEN';
```

Reglas:

- `NOT_FOUND`: recurso inexistente o no visible por RLS. No se distingue “no existe” de “no autorizado” en la respuesta externa.
- `INVALID_CURSOR`: cursor malformado, versión desconocida o filtro distinto.
- `INVALID_INPUT`: límites, enums o identificadores inválidos; la validación Zod ocurre antes.
- `RESULT_TOO_LARGE`: la edición excede el máximo de filas para métricas. **Nunca** se devuelve una métrica truncada.
- `UPSTREAM_UNAVAILABLE`: timeout, 5xx o fallo de red de Supabase.
- `AUTH_EXPIRED`: token ausente, expirado o inválido.

### 5.6 Implementaciones

**SupabaseEventReadRepository**

- Se construye por request con `{ url, apiKey, accessToken }`.
- Usa `SupabaseRest` con el token del usuario; nunca service role.
- `listEventEditions` puede resolver el tipo con un `select` embebido o una segunda consulta acotada por IDs.
- `listReservations` selecciona columnas seguras y, para la página actual, obtiene los pagos asociados y calcula `paidCents`, `balanceCents` y `creditCents` con `summarizePayments()` de `lib/domain/pricing.ts`. El servicio deriva el estado con `deriveStatus()`.
- `getReservation` con `projection: 'summary'` no selecciona columnas sensibles; con `'detail'` sí, pero el servicio solo lo invoca para admin. En ambos casos devuelve los agregados de pago, no pagos individuales.
- `getEditionMetricsData` obtiene reservas de la edición, pagos asociados, legados y snapshots en consultas separadas y acotadas. Solicita `MAX_METRICS_ROWS + 1`; si recibe más de `MAX_METRICS_ROWS`, devuelve `RESULT_TOO_LARGE` sin calcular ni truncar.
- Errores HTTP 401/403 se propagan como `AUTH_EXPIRED`/`FORBIDDEN`; 5xx y timeouts como `UPSTREAM_UNAVAILABLE`.

**JsonEventReadRepository**

- Implementa la misma interfaz sobre `JsonStore.snapshot()` o sobre lectura directa del archivo.
- Solo para desarrollo/demostración; nunca en producción.
- Debe aplicar las mismas proyecciones, filtros, orden y cursor que Supabase para que las pruebas de contrato sean compartidas.
- No se usa para simular seguridad: en modo JSON no hay RLS y la autorización sigue siendo responsabilidad del servicio.

**Fábrica**

```ts
export async function getEventReadRepository(
  request: Request,
): Promise<EventReadRepository> {
  // Misma selección que getStore: Supabase con token de usuario o JSON local.
  // Sin fallback a service role.
}
```

### 5.7 Lo que el contrato no debe hacer

- No debe devolver `DataSnapshot`.
- No debe aceptar SQL, nombres de tabla ni columnas arbitrarias.
- No debe permitir `limit` sin techo.
- No debe calcular métricas.
- No debe decidir si el usuario es admin.
- No debe registrar PII en logs.
- No debe usar `SUPABASE_SERVICE_ROLE_KEY`.

---

## 6. Servicios de aplicación y DTOs

### 6.1 Estructura propuesta

```text
lib/application/events/
  ports.ts              # EventReadRepository, read models, CursorPage
  errors.ts             # ReadErrorCode, ReadError
  cursor.ts             # codificar/decodificar/validar cursor
  dto.ts                # DTOs públicos de la aplicación
  authorization.ts      # principal, roles, reglas por operación
  redaction.ts          # proyección operator/admin
  event-read-service.ts # tipos, ediciones, detalle
  reservation-read-service.ts
  metrics-service.ts    # llama a computeEditionMetrics
  index.ts              # superficie pública
```

No se crea un modelo de dominio paralelo: los read models son proyecciones de persistencia y los DTOs son contratos de salida. Las reglas siguen en `lib/domain/`.

### 6.2 DTOs propuestos

```ts
export type Page<T> = {
  items: T[];
  nextCursor: string | null;
};

export type EventTypeSummary = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  active: boolean;
};

export type EventEditionSummary = {
  id: string;
  eventTypeId: string | null;
  eventTypeName: string;
  eventTypeSlug: string;
  editionYear: number;
  name: string;
  eventDate: string;
  status: 'planning' | 'open' | 'closed' | 'archived';
  isCurrentPeriod: boolean;
  adultPriceCents: number;
  childPriceCents: number;
};

export type EventEditionDetail = EventEditionSummary & {
  slug: string;
  description: string | null;
  createdAt: string;
};

export type EditionFinancialMetrics = {
  reservations: number;
  adults: number;
  children: number;
  courtesy: number;
  guests: number;
  soldCents: number;
  receivedCents: number | null;
  pendingCents: number | null;
  financialQuality: 'complete' | 'partial' | 'unknown' | 'review';
  isHistorical: boolean;
  hasDailySnapshots: boolean;
};

export type MetricDifferenceDto = {
  absolute: number;
  percentage: number | null;
  direction: 'up' | 'down' | 'flat';
};

export type EditionComparison = {
  referenceEditionId: string;
  comparisonEditionId: string;
  reference: EditionFinancialMetrics;
  comparison: EditionFinancialMetrics;
  differences: Record<string, MetricDifferenceDto>;
};

export type ReservationSummary = {
  id: string;
  eventId: string;
  guestName: string;
  bookingCode: string;
  adults: number;
  children: number;
  courtesy: number;
  guestsTotal: number;
  totalCents: number;
  paidCents: number;
  balanceCents: number;
  creditCents: number;
  status: string;
  waitlist: boolean;
  canceledAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ReservationDetailAuthorized = ReservationSummary & {
  phone: string;
  notes: string;
  stay: boolean;
  employeeId: string | null;
  employeeName: string | null;
  source: string;
  sourceFile: string | null;
  sourceSheet: string | null;
  sourceRow: number | null;
  sourceRaw: unknown | null;
  statusOverride: 'Aguardando pagamento' | 'Pagamento parcial' | 'Pago' | null;
  statusOverrideReason: string | null;
  dataQualityFlags: string[];
};
```

### 6.3 Reglas de mapeo y redacción

| Campo | Lista / operator | Detalle operator | Detalle admin |
|---|---|---|---|
| `guestName`, edición, importes, estado | Sí | Sí | Sí |
| `bookingCode` | Sí | Sí | Sí |
| `phone` | **No** | **No** | Sí |
| `notes` | **No** | **No** | Sí |
| `sourceRaw` | **No** | **No** | Sí |
| `sourceFile/Sheet/Row` | **No** | **No** | Sí |
| `statusOverrideReason` | **No** | **No** | Sí |
| `dataQualityFlags` | Solo agregado en métricas | Solo agregado | Sí |
| Pagos individuales | No | No | No en Ficha 01 |

Decisiones:

- `listReservations` **nunca** devuelve datos sensibles (teléfono, notas, provenance, override reasons), aunque el usuario sea admin. Para ver esos datos, el admin debe consultar el detalle de una reserva concreta.
- El detalle operator devuelve el mismo resumen seguro, sin campos sensibles.
- `balanceCents` y `creditCents` se calculan con `summarizePayments()`: el saldo se acota a cero y el sobrepago se expone en `creditCents`. No se “corrige” en la capa MCP.
- `status` se deriva con `deriveStatus()` de `lib/domain/pricing.ts`; no se reimplementa.
- `paidCents` se calcula con `summarizePayments()` o con una agregación equivalente de pagos. No se usan los campos legados como si fueran pagos reales.
- Los importes se exponen como enteros en centavos (`*Cents`). La moneda es BRL; el formateo es responsabilidad del cliente.

### 6.4 Catálogo de servicios

| Servicio | Entrada | Salida | Regla clave |
|---|---|---|---|
| `listEventTypes` | filtros + paginación | `Page<EventTypeSummary>` | Sin PII; orden estable |
| `listEventEditions` | filtros + paginación | `Page<EventEditionSummary>` | Excluye archivadas por defecto |
| `getEventEdition` | `eventId` | `EventEditionDetail` | `NOT_FOUND` si no existe/visible |
| `listReservations` | edición + filtros | `Page<ReservationSummary>` | Proyección segura obligatoria |
| `getReservation` | id + principal | `ReservationSummary` o `ReservationDetailAuthorized` | PII solo admin |
| `getEditionMetrics` | `eventId`, `includeWaitlist` | `EditionFinancialMetrics` | Llama a `computeEditionMetrics()` |
| `compareEditions` | dos `eventId` | `EditionComparison` | `metricDifference()`; mismo tipo por defecto |

`compareEditions` debe validar que ambas ediciones pertenecen al mismo tipo o exigir una opción explícita. La regla existente “ediciones de tipos diferentes no se comparan por defecto” se mantiene. Si una métrica es `null` (por ejemplo, recibido histórico incompleto), la diferencia correspondiente también es `null`; **nunca** se sustituye por cero.

### 6.5 Matriz de autorización

| Operación | Sin identidad | Operator | Admin |
|---|---|---|---|
| Listar tipos | Denegado | Permitido | Permitido |
| Listar ediciones | Denegado | Permitido | Permitido |
| Detalle de edición | Denegado | Permitido | Permitido |
| Métricas de edición | Denegado | Permitido (agregado) | Permitido |
| Listar reservas | Denegado | Permitido (sin datos sensibles) | Permitido (sin datos sensibles) |
| Detalle de reserva | Denegado | Permitido (sin datos sensibles) | Permitido (con datos sensibles) |
| Comparar ediciones | Denegado | Permitido | Permitido |
| Cualquier escritura | Denegado | Denegado | Denegado en Ficha 01 |

La autorización se evalúa **después** de autenticar y **antes** de consultar datos sensibles. El repositorio recibe `projection: 'detail'` solo cuando el servicio ya determinó que el principal es admin.

---

## 7. Autenticación y autorización para MCP

### 7.1 MCP remoto: OAuth 2.1 con Supabase Auth

Arquitectura recomendada:

- **Authorization Server:** Supabase Auth (OAuth 2.1 / OIDC).
- **Resource Server:** endpoint MCP de la aplicación (`/api/mcp`).
- **Cliente:** cliente MCP compatible con OAuth 2.1 y descubrimiento de metadata.
- **Identidad:** el `sub` del access token, que corresponde a `auth.uid()`.
- **Rol:** consulta a `public.user_roles` con el token del usuario; sin fila = operator.

Flujo:

1. El cliente descubre `/.well-known/oauth-protected-resource` y `/.well-known/oauth-authorization-server`.
2. El cliente obtiene un access token de Supabase Auth para el usuario.
3. El cliente llama a `/api/mcp` con `Authorization: Bearer <token>`.
4. El servidor valida firma, `iss`, `aud`, `exp`, `nbf` y, cuando aplique, `client_id`/`resource`.
5. El servidor construye un `Principal` por request y consulta el rol.
6. El handler MCP recibe `authInfo` y ejecuta la herramienta con ese principal.
7. La respuesta se redacta según rol.

### 7.2 Validación del token

- Obtener JWKS de `https://<project>.supabase.co/auth/v1/.well-known/jwks.json`.
- Cachear JWKS en memoria con TTL y refresco ante `kid` desconocido.
- Validar `iss = https://<project>.supabase.co/auth/v1`.
- Validar `aud` esperado. Los tokens de Supabase suelen usar `aud: authenticated`; si se exige un audience específico de MCP, configurar un custom access token claim o una política de resource indicator.
- Validar `exp` y `nbf` con tolerancia mínima (por ejemplo, 60 s).
- Validar que el token no sea de un cliente no permitido, si el proyecto lo requiere.
- No aceptar tokens de la anon key como identidad de usuario.
- No aceptar cookies del navegador en el endpoint MCP remoto.
- No aceptar `x-user-id`, `x-role`, `x-actor-id` ni headers equivalentes como identidad.
- No usar service role para resolver el rol ni para leer datos.

### 7.3 Resolución de rol

Se reutiliza la lógica de `getRequestSession()`/`fetchRequestRole()`:

1. Consultar `user_roles` filtrando por `user_id = auth.uid()`.
2. Si la consulta falla, devolver `operator` (fallo cerrado).
3. Si la fila tiene `role = 'admin'`, elevar a admin; cualquier otro valor, operator.

La consulta debe usar el token del usuario para que RLS limite la lectura a su propia fila. Si se usa un token de servicio, se rompe el modelo.

### 7.4 MCP local por STDIO

- No reutilizar el PIN de demostración ni cookies del navegador.
- Usar OAuth con redirect a loopback (`http://127.0.0.1:<puerto>/callback`) o un token dedicado de corta vida almacenado en el keychain del sistema.
- El token debe tener el mismo `sub` y los mismos permisos que el usuario; no debe ser un token de service role.
- El modo JSON/demo solo se permite fuera de producción y debe mostrar una advertencia explícita.
- Si no hay un flujo local seguro, la Ficha 01 debe limitarse a MCP remoto.

### 7.5 Construcción por request y aislamiento

- El handler devuelto por `createMcpHandler` se invoca por request HTTP mediante `handler.fetch(request, { authInfo })`; no se crea un servidor global con identidad fija.
- El `Principal` y el repositorio se construyen dentro del handler, nunca en un módulo singleton.
- No se guardan tokens en variables globales, cachés de identidad ni closures compartidos.
- Los tests deben ejecutar requests concurrentes con identidades distintas y verificar que no haya fuga.

### 7.6 Errores y logging

| Situación | HTTP | Error MCP | Log |
|---|---|---|---|
| Sin `Authorization` | 401 + `WWW-Authenticate` | `AUTH_REQUIRED` | `auth.missing` sin token |
| Token inválido/expirado | 401 | `AUTH_INVALID` | motivo, `requestId`, sin token |
| Rol insuficiente | 403 | `FORBIDDEN` | `authz.denied` |
| Recurso inexistente | 200 con error de herramienta | `NOT_FOUND` | sin PII |
| Fallo Supabase | 503 | `UPSTREAM_UNAVAILABLE` | estado, latencia, sin datos |
| Métricas excesivas | 200 con error de herramienta | `RESULT_TOO_LARGE` | edición y conteo |

Nunca registrar `phone`, `notes`, `sourceRaw`, tokens ni cookies. El `requestId` debe correlacionar logs de aplicación y de seguridad.

---

## 8. SDK MCP y transporte recomendado

### 8.1 Comparativa

| Criterio | v2 estable | v1 mantenimiento |
|---|---|---|
| Paquete | `@modelcontextprotocol/server@2.5.0` | `@modelcontextprotocol/sdk@1.32.2` |
| Especificación | 2026-07-28 | hasta 2025-11-25 |
| Node | `>=20` | `>=18` |
| Zod | `^4.2.0` | `^3.25 || ^4.0` |
| Handler web | `createMcpHandler` | adaptadores propios |
| Estado por defecto | Stateless | Configurable |
| Autenticación | Pass-through de `authInfo` | Pass-through manual |
| Soporte de seguridad | Activo | Hasta ~enero 2027 |
| Recomendación | **Sí** | Solo si no se puede actualizar Zod |

### 8.2 Recomendación

Adoptar **`@modelcontextprotocol/server@2.5.0`** con:

- `createMcpHandler` en un route handler de Next.js;
- transporte **Streamable HTTP** en `app/api/mcp/route.ts`;
- modo stateless por defecto;
- `authInfo` inyectado por request;
- `@modelcontextprotocol/client` solo como dependencia de desarrollo/pruebas;
- `jose` para validación JWT/JWKS si no se usa una librería equivalente;
- **no** instalar `@modelcontextprotocol/node`, porque el handler web estándar es suficiente en Next.js.

La Ficha 01 no debe implementar MCP hasta completar la Fase 0 (Zod 4 + Node 20). Si la actualización de Zod se bloquea, la alternativa es v1 con Zod `^3.25`, asumiendo deuda de seguridad y migración posterior; no se recomienda.

### 8.3 Transporte

- **Remoto:** Streamable HTTP en `/api/mcp`, sin sesiones de servidor persistentes. Cada request lleva su token y su identidad.
- **SSE:** no se usa como transporte principal; el handler moderno ya soporta streaming cuando corresponde.
- **STDIO:** queda para una fase posterior y solo con un flujo de token dedicado.
- **Runtime:** `export const runtime = 'nodejs'` y `export const dynamic = 'force-dynamic'` en la ruta MCP.
- **Body limit:** aplicar el mismo límite de body que la API actual, o uno más estricto.
- **Rate limit:** aplicar por `sub`/IP, reutilizando la infraestructura existente cuando sea posible.
- **CORS:** solo orígenes permitidos; no `*` con credenciales.
- **Cache:** `no-store` en respuestas y metadata.

### 8.4 Metadata OAuth

Exponer:

- `/.well-known/oauth-protected-resource` con `resource`, `authorization_servers`, `scopes_supported` y métodos.
- `/.well-known/oauth-authorization-server` o el documento equivalente de Supabase, según el flujo soportado.
- `401` con `WWW-Authenticate: Bearer resource_metadata="..."`.

La metadata debe ser coherente con el `resource` que se valida en el token. Si Supabase no emite un claim de resource adecuado, usar un custom access token hook o una política explícita de clientes permitidos, documentando la decisión.

---

## 9. Arquitectura objetivo

### 9.1 Vista de capas

```text
Cliente MCP
   │  OAuth 2.1 / Bearer
   ▼
app/api/mcp/route.ts
   │  handler.fetch(request, { authInfo })
   ▼
lib/mcp/
   │  herramientas, validación de argumentos, errores MCP
   ▼
lib/application/events/
   │  autorización, DTOs, redacción, cursor, servicios
   ▼
EventReadRepository (puerto)
   ├── SupabaseEventReadRepository ──► Supabase REST (token del usuario, RLS)
   └── JsonEventReadRepository ─────► JSON local (solo desarrollo)
   │
   └── lib/domain/  (reglas puras: métricas, estado, comparación)
```

### 9.2 Flujo de una consulta

1. Llega `POST /api/mcp` con `Authorization: Bearer`.
2. Se valida el token y se construye `Principal { userId, role }`.
3. El handler MCP valida el nombre de la herramienta y los argumentos con Zod.
4. El servicio de aplicación comprueba autorización.
5. El servicio pide al repositorio la proyección adecuada.
6. El repositorio consulta Supabase con el token del usuario.
7. El servicio aplica redacción y, si corresponde, `computeEditionMetrics()`.
8. El handler serializa el DTO y devuelve el resultado MCP.
9. Se registra `requestId`, herramienta, duración y resultado, sin PII.

### 9.3 Límites de responsabilidad

| Capa | Puede | No puede |
|---|---|---|
| `lib/domain` | Reglas puras, cálculos, comparaciones | Conocer HTTP, MCP, Supabase |
| `lib/application/events` | Autorizar, redactar, mapear DTOs, paginar | Importar SDK MCP; escribir en DB |
| `EventReadRepository` | Leer y proyectar datos | Decidir roles; calcular métricas |
| `lib/mcp` | Traducir herramientas y errores | Duplicar reglas de negocio; usar service role |
| `app/api/mcp` | Transporte, auth, rate limit | Lógica de dominio |

### 9.4 Compatibilidad JSON/Supabase

- La interfaz `EventReadRepository` es única.
- `JsonEventReadRepository` implementa las mismas proyecciones y el mismo cursor.
- Las pruebas de contrato se ejecutan contra ambos adaptadores con fixtures equivalentes.
- La selección se hace con la misma lógica que `getStore()`: Supabase si está configurado; JSON solo fuera de producción y con demo permitido.
- No se introduce un tercer store ni se cambia el formato del JSON.

### 9.5 Superficie MCP inicial (Ficha 01)

Herramientas de solo lectura:

| Herramienta | Servicio | Datos sensibles |
|---|---|---|
| `list_event_types` | `listEventTypes` | No |
| `list_event_editions` | `listEventEditions` | No |
| `get_event_edition` | `getEventEdition` | No |
| `get_edition_metrics` | `getEditionMetrics` | No (agregado) |
| `compare_editions` | `compareEditions` | No (agregado) |
| `list_reservations` | `listReservations` | No |
| `get_reservation` | `getReservation` | Solo admin |

No se exponen herramientas de escritura, importación, auditoría, empleados ni información interna en la Ficha 01.

---

## 10. Matriz de pruebas

### 10.1 Pruebas de contrato y seguridad

| ID | Escenario | Identidad / setup | Resultado esperado | Nivel |
|---|---|---|---|---|
| T-01 | Request MCP sin token | Sin `Authorization` | 401, `AUTH_REQUIRED`, sin herramientas ejecutadas | Integración |
| T-02 | Token inválido o expirado | Firma/`exp` incorrectos | 401, `AUTH_INVALID`, sin acceso a datos | Integración |
| T-03 | Operator lista ediciones | Token operator | 200, solo campos de `EventEditionSummary` | Servicio |
| T-04 | Operator lista reservas | Token operator | 200, sin `phone`, `notes`, `sourceRaw`, provenance ni override reason | Seguridad |
| T-05 | Operator pide detalle de reserva | Token operator | 200, proyección segura; sin datos sensibles | Seguridad |
| T-06 | Admin pide detalle de reserva | Token admin | 200, incluye datos sensibles y provenance autorizados | Servicio |
| T-07 | Admin lista reservas | Token admin | 200, **sin** datos sensibles (la lista siempre es segura) | Seguridad |
| T-08 | Reserva inexistente | UUID válido no existente | `NOT_FOUND`; sin filtración de datos | Servicio |
| T-09 | Edición inexistente | UUID válido no existente | `NOT_FOUND` | Servicio |
| T-10 | Edición archivada | `status = archived` | `isHistorical = true`; métricas históricas; `receivedCents`/`pendingCents` null si la fuente es incompleta | Dominio |
| T-11 | Datos históricos incompletos | Flags de calidad / legado parcial | `financialQuality` `partial`/`unknown`; no se inventa saldo | Dominio |
| T-12 | Canceladas y lista de espera | Mezcla de reservas | Canceladas siempre excluidas; lista de espera excluida por defecto; `includeWaitlist` la incluye | Dominio |
| T-13 | Paginación inválida | `limit = 0`, `101`, decimal o string | `INVALID_INPUT` antes de consultar | Validación |
| T-14 | Cursor inválido | Base64 corrupto, versión desconocida | `INVALID_CURSOR` | Contrato |
| T-15 | Cursor de otro filtro | Cursor válido con fingerprint distinto | `INVALID_CURSOR`; no se mezclan resultados | Contrato |
| T-16 | Intento de PII por argumentos | Operator envía `includePhone: true` o campos extra | Argumento rechazado o ignorado; nunca eleva permisos | Seguridad |
| T-17 | Intento de identidad por header | `x-user-id`, `x-role`, `x-actor-id` | Ignorados; la identidad solo viene del token | Seguridad |
| T-18 | Aislamiento concurrente | Admin y operator en paralelo | Cada respuesta usa su propio principal; sin fuga cruzada | Concurrencia |
| T-19 | Supabase 401/403 | REST responde 401/403 | `AUTH_EXPIRED`/`FORBIDDEN`; sin fallback a service role | Integración |
| T-20 | Supabase 5xx/timeout | REST falla o tarda | `UPSTREAM_UNAVAILABLE`; sin datos parciales | Integración |
| T-21 | Métricas demasiado grandes | Edición supera el límite de escaneo | `RESULT_TOO_LARGE`; no se devuelve métrica truncada | Servicio |
| T-22 | Paridad de métricas | Fixtures de `computeEditionMetrics` | Mismo resultado exacto que la función de dominio | Regresión |
| T-23 | Paridad JSON/Supabase | Mismos fixtures en ambos adaptadores | Mismos DTOs, orden y cursores | Contrato |
| T-24 | Token local STDIO inválido | Token expirado o de otro usuario | Denegado; sin modo demo en producción | Integración |

### 10.2 Pruebas de regresión existentes

- `tests/analytics.test.ts`: métricas históricas, calidad financiera, comparación.
- `tests/security.test.ts`: autenticación, autorización, CSRF, headers.
- `tests/historical-*.test.ts`: protección de datos históricos.
- `tests/store.test.ts`, `tests/supabase-rest.test.ts`: stores y REST.
- `npm run typecheck` después de cada fase.

### 10.3 Criterios de aceptación

1. Todos los tests existentes siguen pasando.
2. Los nuevos tests de contrato pasan en JSON y Supabase (con stubs/fixtures).
3. Ningún test de usuario autenticado usa `SUPABASE_SERVICE_ROLE_KEY`.
4. Un operator no puede obtener datos sensibles por ninguna herramienta ni argumento.
5. Las métricas MCP son idénticas a `computeEditionMetrics()`.
6. Un cursor manipulado no devuelve datos de otra edición ni de otro usuario.
7. Los errores externos no revelan detalles internos ni PII.
8. `npm run typecheck` está limpio.

---

## 11. Plan de implementación y cambios propuestos

### 11.1 Fases

| Fase | Objetivo | Entregable | Bloquea a |
|---|---|---|---|
| 0 | Plataforma compatible | Node `>=20`, Zod `^4.2.0`, lockfile, typecheck y tests verdes | Ficha 01 |
| 1 | Contrato de lectura | `EventReadRepository`, adaptadores JSON/Supabase, cursores, errores | Ficha 01 |
| 2 | Servicios y DTOs | `lib/application/events/*`, autorización, redacción, métricas | Ficha 01 |
| 3 | MCP Core | `app/api/mcp/route.ts`, `lib/mcp/*`, herramientas de lectura, tests | Ficha 02 |
| 4 | Auth remota completa | OAuth metadata, validación JWT/JWKS, roles, rate limit | Producción |
| 5 | Local/STDIO opcional | Token dedicado, loopback, documentación | Opcional |

La Ficha 01 debe cubrir Fases 0–3. La Fase 4 puede desarrollarse en paralelo si la Ficha 01 usa un `Principal` inyectable y pruebas con tokens simulados. La Fase 5 no es requisito.

### 11.2 Tabla de cambios propuestos

> Ninguno de estos cambios se aplicó en la Ficha 00. La tabla es una propuesta para las fases indicadas.

| Ruta | Motivo | Cambio propuesto | Impacto | Riesgos |
|---|---|---|---|---|
| `package.json` | SDK v2 exige Node 20 y Zod 4 | Añadir `"engines": { "node": ">=20" }`; subir `zod` a `^4.2.0` en Fase 0; añadir deps MCP en Fase 3 | Habilita SDK v2 | Romper validaciones por cambios de Zod 4 |
| `pnpm-lock.yaml` | Consistencia de dependencias | Regenerar tras actualizar Zod/Node | Build reproducible | Deriva de versiones transitivas |
| `lib/api.ts` | Posible cambio de tipos Zod 4 | Revisar `ZodTypeAny`/`z.output`; ajustar el genérico de `readJson` si es necesario | Tipado estable | Errores de compilación |
| `lib/validation.ts` | Compatibilidad Zod 4 | Verificar `.strict()`, enums, `preprocess` y mensajes; migrar a `z.strictObject` solo si aporta claridad | Validación equivalente | Cambios sutiles en mensajes/errores |
| `lib/application/events/ports.ts` | Contrato de lectura | Crear interfaz, inputs, read models y `CursorPage` | Base de toda la lectura MCP | Diseño demasiado amplio |
| `lib/application/events/errors.ts` | Errores tipados | Crear `ReadErrorCode` y `ReadError` | Traducción consistente a MCP | Mapeo incorrecto a HTTP |
| `lib/application/events/cursor.ts` | Paginación opaca | Codificar/decodificar/validar cursor y fingerprint | Evita `OFFSET` y cursores cruzados | Cursores manipulables si no se valida |
| `lib/application/events/dto.ts` | Contratos de salida | Definir DTOs y `Page<T>` | Superficie MCP estable | Incluir campos sensibles por error |
| `lib/application/events/authorization.ts` | Reglas por rol | `Principal`, `requireRole`, política por operación | 401/403 consistentes | Duplicar la lógica de `lib/auth.ts` |
| `lib/application/events/redaction.ts` | PII | Proyección operator/admin y lista segura | Cumple RLS + redacción | Fuga por un campo nuevo |
| `lib/application/events/event-read-service.ts` | Casos de uso | Listar tipos/ediciones, detalle | Reutilizable por API/MCP | Lógica de negocio fuera del dominio |
| `lib/application/events/reservation-read-service.ts` | Casos de uso | Listar/detalle con autorización | PII solo admin | Filtros inconsistentes |
| `lib/application/events/metrics-service.ts` | Métricas | Cargar fuente y llamar a `computeEditionMetrics()` | Cifras únicas | Duplicar fórmula o truncar datos |
| `lib/supabase/read-repository.ts` | Adaptador Supabase | Consultas dirigidas con token de usuario | Menos over-fetch | Errores de RLS/mapeo |
| `lib/store/json-read-repository.ts` | Compatibilidad local | Misma interfaz sobre JSON | Paridad de desarrollo | Divergencia con Supabase |
| `lib/store/read-repository.ts` | Selección de adaptador | Fábrica por request, sin service role | Inyección simple | Fallback accidental a JSON en producción |
| `app/api/mcp/route.ts` | Transporte MCP | `createMcpHandler`, `runtime = 'nodejs'`, auth | Endpoint operativo | Exposición sin rate limit |
| `lib/mcp/server.ts` | Registro de herramientas | Herramientas de solo lectura | Superficie controlada | Herramientas de más |
| `lib/mcp/auth.ts` | Identidad MCP | Validar bearer/JWT y construir `Principal` | Auth estándar | Aceptar token equivocado |
| `lib/mcp/errors.ts` | Errores MCP | Traducir `ReadError` a errores de herramienta | Respuestas claras | Filtrar detalles internos |
| `app/.well-known/oauth-protected-resource/route.ts` | Descubrimiento | Metadata de resource server | Clientes OAuth compatibles | Metadata incoherente |
| `tests/read-repository.test.ts` | Contrato | Casos de paginación, filtros, proyecciones | Cobertura temprana | Fixtures poco realistas |
| `tests/application-events.test.ts` | Servicios/DTOs | Autorización, redacción, métricas | Seguridad verificada | Mocks que ocultan RLS |
| `tests/mcp-auth.test.ts` | Auth MCP | 401/403, headers, aislamiento | Frontera de seguridad | Dependencia de red |
| `tests/mcp-tools.test.ts` | Herramientas | Listas, detalle, errores | Contrato MCP estable | Duplicar tests de servicio |

### 11.3 Orden recomendado dentro de Ficha 01

1. Fase 0: actualizar Zod/Node, regenerar lockfile, ejecutar tests y typecheck.
2. Crear `ports.ts`, `errors.ts`, `cursor.ts` y tests de cursor.
3. Implementar `JsonEventReadRepository` con fixtures; usarlo como contrato de referencia.
4. Implementar `SupabaseEventReadRepository` con consultas dirigidas y stubs REST.
5. Crear DTOs, autorización y redacción; tests de operator/admin.
6. Crear servicios y conectar `computeEditionMetrics()`.
7. Crear el handler MCP y las herramientas de solo lectura.
8. Añadir metadata OAuth y validación de token.
9. Ejecutar matriz completa y revisión de seguridad.

---

## 12. Riesgos, decisiones abiertas y conclusión de readiness

### 12.1 Registro de riesgos

| ID | Riesgo | Prob. | Impacto | Mitigación |
|---|---|---|---|---|
| R-01 | Zod 4 rompe validaciones o tipos | Media | Alto | Fase 0 aislada, typecheck, tests de contrato, revisión de `.strict()` y `ZodTypeAny` |
| R-02 | Runtime Node <20 en producción | Media | Alto | `engines`, verificación en CI/hosting, documentar requisito |
| R-03 | Fuga de PII por DTO o log | Media | Crítico | Lista segura por defecto, tests de redacción, revisión de campos |
| R-04 | Uso accidental de service role | Baja | Crítico | Fábrica sin service role, lint/grep en CI, tests que lo prohíben |
| R-05 | Divergencia de métricas | Media | Alto | Llamada obligatoria a `computeEditionMetrics()`, tests de paridad |
| R-06 | Validación OAuth incompleta | Media | Crítico | Validar firma, `iss`, `aud`, `exp`, `nbf`, cliente/recurso; tests negativos |
| R-07 | Cursor manipulado o reutilizado | Media | Medio | Fingerprint de filtro, validación estricta, sin confianza en el cursor |
| R-08 | Over-fetch o timeouts | Media | Medio | Consultas dirigidas, límites, `RESULT_TOO_LARGE`, timeouts |
| R-09 | Deriva de especificación MCP | Media | Medio | Fijar versión del SDK y revisar changelog antes de actualizar |
| R-10 | Herramientas de escritura prematuras | Baja | Alto | Ficha 01 solo lectura; revisión de superficie |

### 12.2 Decisiones abiertas

| ID | Decisión | Recomendación |
|---|---|---|
| D-01 | SDK v2 vs v1 | v2 `@modelcontextprotocol/server@2.5.0`; v1 solo como contingencia |
| D-02 | Audience/resource del token | Validar `aud` de Supabase y añadir claim de resource o política de clientes si es necesario |
| D-03 | ¿Operator puede ver `bookingCode`? | Sí, es necesario para operación; no es PII sensible |
| D-04 | ¿Pagos individuales en detalle admin? | No en Ficha 01; solo agregados. Reevaluar en Ficha 02 |
| D-05 | ¿Soporte STDIO? | Opcional, posterior, con token dedicado; nunca PIN/cookies |
| D-06 | Límite de escaneo de métricas | Configurable; comenzar en 5.000 reservas por edición y devolver `RESULT_TOO_LARGE` |
| D-07 | Comparación entre tipos | Denegar por defecto; exigir opción explícita si el producto la necesita |

### 12.3 Checklist de readiness para Ficha 01

- [x] Dominio y reglas críticas identificados.
- [x] Contrato de lectura diseñado.
- [x] DTOs y reglas de redacción definidos.
- [x] Modelo de autenticación remota definido.
- [x] SDK y transporte recomendados.
- [x] Matriz de pruebas definida.
- [x] Tabla de cambios propuestos sin aplicar.
- [x] Línea base de tests y typecheck registrada.
- [ ] Fase 0: Node 20 y Zod 4.2+ actualizados y verificados.
- [ ] Ficha 01: implementación de lectura y MCP Core.

### 12.4 Conclusión

La arquitectura actual permite añadir MCP sin romper el dominio ni duplicar reglas. El punto crítico no es MCP en sí, sino **crear una frontera de lectura segura**: proyecciones mínimas, paginación, autorización por rol y redacción de PII. Esa frontera debe construirse antes de exponer herramientas.

La recomendación es iniciar la Ficha 01 con la Fase 0 de plataforma y continuar con `EventReadRepository`, servicios de aplicación y DTOs. Solo después se conecta el handler MCP v2. Con esas condiciones, la Ficha 00 se considera **completada y la Ficha 01 queda habilitada**.

---

### Anexo A — Evidencia de no modificación

- No se editó ningún archivo bajo `lib/`, `app/`, `components/`, `supabase/`, `tests/`, `scripts/` ni configuración.
- No se ejecutaron migraciones ni comandos de escritura en base de datos.
- No se instalaron paquetes.
- El único archivo creado es `docs/FICHA_00_MCP_AUDIT.md`.

### Anexo B — Comandos de verificación de la línea base

```bash
npm test
npm run typecheck
```

Resultado registrado: 135 tests, 130 pass, 0 fail, 5 skipped; typecheck sin errores.
