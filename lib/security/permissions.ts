/**
 * Fonte única de verdade para papéis e permissões.
 *
 * Nenhum componente, rota ou serviço deve comparar `role === 'admin'` para
 * decidir autorização. Toda decisão passa por `hasPermission` (matriz padrão)
 * ou pela lista efetiva de permissões resolvida no servidor/banco
 * (`session.permissions` / `get_my_access`). A matriz abaixo define os padrões
 * de fábrica e metadados; o owner pode ajustar admin/eventos/operator no banco
 * (tabela `role_permissions`), mas as permissões protegidas e dependências
 * continuam validadas no servidor e no PostgreSQL.
 *
 * Regras de produto:
 * - `owner` é fixo e possui todas as permissões; não é editável.
 * - `users.manage_owner` é exclusiva do owner.
 * - `users.manage` é permanente para admin e proibida para eventos/operator.
 * - `eventos` opera reservas e mesas, sem Analytics.
 * - `operator` opera reservas, sem Analytics e sem mesas.
 * - `information.manage` controla a edição de Informações (padrão admin).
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
  | 'information.manage'
  | 'users.manage'
  | 'users.manage_owner';

/** Ordem estável para exibição e testes. */
export const APP_ROLES: readonly AppRole[] = ['owner', 'admin', 'eventos', 'operator'];

/** Papéis cujas permissões podem ser configuradas pelo owner. */
export type ManagedRole = 'admin' | 'eventos' | 'operator';
export const MANAGED_ROLES: readonly ManagedRole[] = ['admin', 'eventos', 'operator'];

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
  'information.manage',
  'users.manage',
  'users.manage_owner',
];

export type PermissionMeta = {
  permission: Permission;
  label: string;
  description: string;
  section: string;
  /** true = imutável: não editável na matriz (owner-only ou regra fixa). */
  protected: boolean;
  /** Permissões que precisam estar concedidas para esta valer. */
  dependsOn: readonly Permission[];
};

export const PERMISSION_DEPENDENCIES: Readonly<Partial<Record<Permission, readonly Permission[]>>> =
  Object.freeze({
    'reservations.manage': Object.freeze(['reservations.view'] as Permission[]),
    'reservations.view_sensitive': Object.freeze(['reservations.view'] as Permission[]),
    'tables.manage': Object.freeze(['tables.view'] as Permission[]),
    'events.manage': Object.freeze(['events.view'] as Permission[]),
    'employees.manage': Object.freeze(['employees.view'] as Permission[]),
    'information.manage': Object.freeze(['information.view'] as Permission[]),
  });

export const PERMISSION_CATALOG: readonly PermissionMeta[] = Object.freeze([
  {
    permission: 'dashboard.view',
    label: 'Dashboard',
    description: 'Acessar o painel inicial e seus indicadores.',
    section: 'Dashboard',
    protected: false,
    dependsOn: [],
  },
  {
    permission: 'reservations.view',
    label: 'Reservas — visualizar',
    description: 'Consultar e carregar as reservas.',
    section: 'Reservas',
    protected: false,
    dependsOn: [],
  },
  {
    permission: 'reservations.manage',
    label: 'Reservas — editar',
    description: 'Criar, alterar, cancelar e lançar pagamentos em reservas.',
    section: 'Reservas',
    protected: false,
    dependsOn: ['reservations.view'],
  },
  {
    permission: 'reservations.view_sensitive',
    label: 'Reservas — dados sensíveis',
    description: 'Ver telefone, observações e proveniência da reserva.',
    section: 'Reservas',
    protected: false,
    dependsOn: ['reservations.view'],
  },
  {
    permission: 'tables.view',
    label: 'Mesas — visualizar',
    description: 'Acessar o mapa e a listagem de mesas.',
    section: 'Mesas',
    protected: false,
    dependsOn: [],
  },
  {
    permission: 'tables.manage',
    label: 'Mesas — editar',
    description: 'Criar, editar, excluir mesas e atribuir reservas.',
    section: 'Mesas',
    protected: false,
    dependsOn: ['tables.view'],
  },
  {
    permission: 'analytics.view',
    label: 'Análise de eventos',
    description: 'Consultar métricas comparativas e snapshots.',
    section: 'Análise de eventos',
    protected: false,
    dependsOn: [],
  },
  {
    permission: 'events.view',
    label: 'Eventos — visualizar',
    description: 'Carregar tipos de evento e edições nos seletores.',
    section: 'Eventos',
    protected: false,
    dependsOn: [],
  },
  {
    permission: 'events.manage',
    label: 'Eventos — editar',
    description: 'Administrar tipos, edições, preços e período atual.',
    section: 'Eventos',
    protected: false,
    dependsOn: ['events.view'],
  },
  {
    permission: 'employees.view',
    label: 'Funcionários — visualizar',
    description: 'Acessar a lista e o ranking de funcionários.',
    section: 'Funcionários',
    protected: false,
    dependsOn: [],
  },
  {
    permission: 'employees.manage',
    label: 'Funcionários — editar',
    description: 'Cadastrar e atualizar funcionários.',
    section: 'Funcionários',
    protected: false,
    dependsOn: ['employees.view'],
  },
  {
    permission: 'import.use',
    label: 'Importar planilhas',
    description: 'Importar e sincronizar reservas de planilhas.',
    section: 'Importar planilha',
    protected: false,
    dependsOn: [],
  },
  {
    permission: 'sync.use',
    label: 'Sincronização',
    description: 'Acessar a central de sincronização de arquivos.',
    section: 'Sincronização',
    protected: false,
    dependsOn: [],
  },
  {
    permission: 'audit.view',
    label: 'Auditoria',
    description: 'Consultar a trilha de auditoria.',
    section: 'Auditoria',
    protected: false,
    dependsOn: [],
  },
  {
    permission: 'information.view',
    label: 'Informações — visualizar',
    description: 'Consultar os blocos de informação operacional.',
    section: 'Informações',
    protected: false,
    dependsOn: [],
  },
  {
    permission: 'information.manage',
    label: 'Informações — editar',
    description: 'Criar, editar e excluir blocos de informação.',
    section: 'Informações',
    protected: false,
    dependsOn: ['information.view'],
  },
  {
    permission: 'users.manage',
    label: 'Administrar usuários',
    description: 'Listar, criar, alterar papel e ativar/desativar usuários.',
    section: 'Usuários',
    protected: true,
    dependsOn: [],
  },
  {
    permission: 'users.manage_owner',
    label: 'Administrar owner',
    description: 'Autoridade exclusiva do owner; nunca concedida a outro papel.',
    section: 'Usuários',
    protected: true,
    dependsOn: [],
  },
]);

const PERMISSION_SET_ALL = new Set<Permission>(ALL_PERMISSIONS);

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

export function isManagedRole(value: unknown): value is ManagedRole {
  return typeof value === 'string' && (MANAGED_ROLES as readonly string[]).includes(value);
}

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && PERMISSION_SET_ALL.has(value as Permission);
}

/** Cópia imutável dos permissos do papel, na ordem da matriz. */
export function permissionsFor(role: AppRole): Permission[] {
  return [...ROLE_PERMISSIONS[role]];
}

/**
 * Checagem central da matriz padrão. Papel ausente/inválido nunca recebe
 * permissão: falha fechada para o menor privilégio.
 */
export function hasPermission(
  role: AppRole | null | undefined,
  permission: Permission,
): boolean {
  if (!isAppRole(role)) return false;
  return ROLE_PERMISSION_SETS[role].has(permission);
}

export function isProtectedPermission(permission: Permission): boolean {
  return (
    permission === 'users.manage' ||
    permission === 'users.manage_owner' ||
    PERMISSION_CATALOG.find((item) => item.permission === permission)?.protected === true
  );
}

/** Valor obrigatório de uma permissão protegida para o papel (ou null se editável). */
export function fixedProtectedPermission(role: ManagedRole, permission: Permission): boolean | null {
  if (permission === 'users.manage_owner') return false;
  if (permission === 'users.manage') return role === 'admin';
  return null;
}

export type RolePermissionMap = Record<Permission, boolean>;

export function defaultRolePermissionMap(role: ManagedRole): RolePermissionMap {
  const allowed = ROLE_PERMISSION_SETS[role];
  const map = {} as Record<Permission, boolean>;
  for (const permission of ALL_PERMISSIONS) {
    map[permission] = allowed.has(permission);
  }
  return map;
}

export function applyProtectedPermissionRules(
  role: ManagedRole,
  map: RolePermissionMap,
): RolePermissionMap {
  const next: RolePermissionMap = { ...map };
  for (const permission of ALL_PERMISSIONS) {
    const fixed = fixedProtectedPermission(role, permission);
    if (fixed !== null) next[permission] = fixed;
  }
  return next;
}

/** Fecha dependências: manage/view e view_sensitive/view. */
export function normalizeRolePermissionDependencies(map: RolePermissionMap): RolePermissionMap {
  const next: RolePermissionMap = { ...map };
  for (const permission of ALL_PERMISSIONS) {
    const deps = PERMISSION_DEPENDENCIES[permission];
    if (!deps) continue;
    if (next[permission]) {
      for (const dep of deps) next[dep] = true;
    } else {
      for (const other of ALL_PERMISSIONS) {
        const otherDeps = PERMISSION_DEPENDENCIES[other];
        if (otherDeps?.includes(permission)) next[other] = false;
      }
    }
  }
  return next;
}

export type RolePermissionValidation =
  | { ok: true; permissions: RolePermissionMap }
  | { ok: false; error: string };

/** Validação central da matriz (espelha o RPC owner_set_role_permissions). */
export function validateRolePermissionMap(
  role: ManagedRole,
  input: Record<string, unknown>,
): RolePermissionValidation {
  for (const permission of ALL_PERMISSIONS) {
    if (!(permission in input) || typeof input[permission] !== 'boolean') {
      return { ok: false, error: 'A matriz deve informar um booleano para cada permissão.' };
    }
  }
  for (const key of Object.keys(input)) {
    if (!isPermission(key)) return { ok: false, error: 'Permissão desconhecida na matriz.' };
  }

  const map = input as RolePermissionMap;
  for (const permission of ALL_PERMISSIONS) {
    const fixed = fixedProtectedPermission(role, permission);
    if (fixed !== null && map[permission] !== fixed) {
      return {
        ok: false,
        error:
          permission === 'users.manage_owner'
            ? 'users.manage_owner é exclusiva do owner.'
            : 'users.manage é fixa: true para admin e false para eventos/operator.',
      };
    }
  }
  for (const permission of ALL_PERMISSIONS) {
    const deps = PERMISSION_DEPENDENCIES[permission];
    if (map[permission] && deps) {
      for (const dep of deps) {
        if (!map[dep]) {
          return { ok: false, error: `A permissão ${permission} exige ${dep}.` };
        }
      }
    }
  }
  return { ok: true, permissions: { ...map } };
}

/** Alterna uma permissão na UI respeitando protegidas e dependências. */
export function toggleRolePermission(
  role: ManagedRole,
  current: RolePermissionMap,
  permission: Permission,
  value: boolean,
): RolePermissionMap {
  if (fixedProtectedPermission(role, permission) !== null) return { ...current };
  const next: RolePermissionMap = { ...current, [permission]: value };
  if (value) {
    // Ligar uma derivada liga suas bases.
    const deps = PERMISSION_DEPENDENCIES[permission];
    if (deps) for (const dep of deps) next[dep] = true;
  } else {
    // Desligar uma base desliga as derivadas que dependem dela.
    for (const other of ALL_PERMISSIONS) {
      if (PERMISSION_DEPENDENCIES[other]?.includes(permission)) next[other] = false;
    }
  }
  return applyProtectedPermissionRules(role, next);
}

/** Extrai somente permissões válidas de uma lista vinda do banco/sessão. */
export function filterValidPermissions(values: readonly unknown[]): Permission[] {
  const result: Permission[] = [];
  for (const value of values) {
    if (isPermission(value) && !result.includes(value)) result.push(value);
  }
  return result;
}

export function hasAnyPermission(
  permissions: readonly Permission[] | null | undefined,
  permission: Permission,
): boolean {
  return Array.isArray(permissions) && permissions.includes(permission);
}
