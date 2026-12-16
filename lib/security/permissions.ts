/**
 * Fonte única de verdade para papéis e permissões.
 *
 * Nenhum componente, rota ou serviço deve comparar `role === 'admin'` para
 * decidir autorização. Toda decisão passa por `hasPermission`. A matriz abaixo
 * é a única definição; o cliente pode receber a lista para renderizar a
 * interface, mas a autoridade continua sendo o servidor/RLS.
 *
 * Regras de produto (Ficha 02):
 * - `owner` está acima de `admin` e herda todas as capacidades administrativas.
 * - `admin` administra papéis comuns, mas nunca concede/revoga `owner`.
 * - `eventos` opera reservas e mesas, sem Analytics.
 * - `operator` opera reservas, sem Analytics e sem mesas.
 * - Funcionários, Importar, Sincronização, Auditoria e Informação estão
 *   disponíveis para os quatro papéis.
 */
export type AppRole = 'owner' | 'admin' | 'eventos' | 'operator';

export type Permission =
  | 'dashboard.view'
  | 'reservations.view'
  | 'reservations.manage'
  | 'reservations.view_sensitive'
  | 'tables.view'
  | 'tables.manage'
  | 'analytics.view'
  | 'events.view'
  | 'events.manage'
  | 'employees.view'
  | 'employees.manage'
  | 'import.use'
  | 'sync.use'
  | 'audit.view'
  | 'information.view'
  | 'users.manage'
  | 'users.manage_owner';

/** Ordem estável para exibição e testes. */
export const APP_ROLES: readonly AppRole[] = ['owner', 'admin', 'eventos', 'operator'];

export const ALL_PERMISSIONS: readonly Permission[] = [
  'dashboard.view',
  'reservations.view',
  'reservations.manage',
  'reservations.view_sensitive',
  'tables.view',
  'tables.manage',
  'analytics.view',
  'events.view',
  'events.manage',
  'employees.view',
  'employees.manage',
  'import.use',
  'sync.use',
  'audit.view',
  'information.view',
  'users.manage',
  'users.manage_owner',
];

/**
 * Base operacional compartilhada pelos quatro papéis. Leitura de edições é
 * necessária para reservas/dashboard; a *administração* de eventos é separada
 * em `events.manage`.
 */
const OPERATIONAL_PERMISSIONS: readonly Permission[] = [
  'dashboard.view',
  'reservations.view',
  'reservations.manage',
  'events.view',
  'employees.view',
  'employees.manage',
  'import.use',
  'sync.use',
  'audit.view',
  'information.view',
];

/** Eventos soma mesas (sem Analytics e sem administração de eventos). */
const EVENTOS_PERMISSIONS: readonly Permission[] = [
  ...OPERATIONAL_PERMISSIONS,
  'tables.view',
  'tables.manage',
];

/** Admin herda tudo de owner, exceto a autoridade exclusiva sobre o papel owner. */
const ADMIN_PERMISSIONS: readonly Permission[] = ALL_PERMISSIONS.filter(
  (permission) => permission !== 'users.manage_owner',
);

export const ROLE_PERMISSIONS: Readonly<Record<AppRole, readonly Permission[]>> = Object.freeze({
  owner: Object.freeze([...ALL_PERMISSIONS]),
  admin: Object.freeze([...ADMIN_PERMISSIONS]),
  eventos: Object.freeze([...EVENTOS_PERMISSIONS]),
  operator: Object.freeze([...OPERATIONAL_PERMISSIONS]),
});

const ROLE_PERMISSION_SETS: Readonly<Record<AppRole, ReadonlySet<Permission>>> = Object.freeze({
  owner: new Set(ROLE_PERMISSIONS.owner),
  admin: new Set(ROLE_PERMISSIONS.admin),
  eventos: new Set(ROLE_PERMISSIONS.eventos),
  operator: new Set(ROLE_PERMISSIONS.operator),
});

export function isAppRole(value: unknown): value is AppRole {
  return typeof value === 'string' && (APP_ROLES as readonly string[]).includes(value);
}

/** Cópia imutável dos permisos do papel, na ordem da matriz. */
export function permissionsFor(role: AppRole): Permission[] {
  return [...ROLE_PERMISSIONS[role]];
}

/**
 * Checagem central. Papel ausente/inválido nunca recebe permissão: falha
 * fechada para o menor privilégio.
 */
export function hasPermission(
  role: AppRole | null | undefined,
  permission: Permission,
): boolean {
  if (!isAppRole(role)) return false;
  return ROLE_PERMISSION_SETS[role].has(permission);
}
