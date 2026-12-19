import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_PERMISSIONS,
  APP_ROLES,
  MANAGED_ROLES,
  PERMISSION_CATALOG,
  PERMISSION_DEPENDENCIES,
  ROLE_PERMISSIONS,
  defaultRolePermissionMap,
  filterValidPermissions,
  hasPermission,
  isAppRole,
  isManagedRole,
  isPermission,
  permissionsFor,
  toggleRolePermission,
  validateRolePermissionMap,
  type AppRole,
  type Permission,
} from '../lib/security/permissions.ts';
import {
  createPrincipal,
  createResolvedPrincipal,
  normalizePrincipal,
  principalHasPermission,
} from '../lib/application/access/principal.ts';
import { fetchMyAccess } from '../lib/supabase/access.ts';
import { filterSnapshotByPermissions } from '../lib/store/snapshot-access.ts';
import { sessionHasPermission } from '../lib/security/session-permissions.ts';
import {
  authorizationFailure,
  identityHasPermission,
  identityPermissions,
} from '../lib/api.ts';
import {
  EventReadError,
  assertCanViewAnalytics,
  canViewAnalytics,
  createEventApplicationServices,
} from '../lib/application/events/index.ts';
import { JsonEventReadRepository } from '../lib/store/json-read-repository.ts';
import { buildSnapshot, createSeedData } from '../lib/store/seed.ts';
import {
  adminSetUserRoleSchema,
  appRoleSchema,
  rolePermissionsSchema,
  userCreateSchema,
  userPasswordChangeSchema,
} from '../lib/validation.ts';

const NATAL_2026 = '11111111-1111-4111-8111-111111111111';

function expectPermissions(role: AppRole, expected: Permission[]) {
  const actual = permissionsFor(role);
  assert.deepEqual([...actual].sort(), [...expected].sort(), `matriz divergente para ${role}`);
  for (const permission of ALL_PERMISSIONS) {
    assert.equal(
      hasPermission(role, permission),
      expected.includes(permission),
      `${role} × ${permission}`,
    );
  }
}

test('permissões: owner tem todos os permisos, inclusive users.manage_owner', () => {
  expectPermissions('owner', [...ALL_PERMISSIONS]);
});

test('permissões: admin herda tudo de owner, exceto autoridade sobre owner', () => {
  const expected = ALL_PERMISSIONS.filter((permission) => permission !== 'users.manage_owner');
  expectPermissions('admin', expected);
  assert.equal(hasPermission('admin', 'users.manage'), true);
  assert.equal(hasPermission('admin', 'users.manage_owner'), false);
  assert.equal(hasPermission('admin', 'analytics.view'), true);
  assert.equal(hasPermission('admin', 'tables.manage'), true);
});

test('permissões: eventos opera reservas/mesas/funcionários sem Analytics nem admin de eventos', () => {
  expectPermissions('eventos', [
    'dashboard.view',
    'reservations.view',
    'reservations.manage',
    'tables.view',
    'tables.manage',
    'events.view',
    'employees.view',
    'employees.manage',
    'import.use',
    'sync.use',
    'audit.view',
    'information.view',
  ]);
  assert.equal(hasPermission('eventos', 'analytics.view'), false);
  assert.equal(hasPermission('eventos', 'events.manage'), false);
  assert.equal(hasPermission('eventos', 'users.manage'), false);
  assert.equal(hasPermission('eventos', 'reservations.view_sensitive'), false);
});

test('permissões: operator opera reservas e funcionários, sem Analytics nem Mesas', () => {
  expectPermissions('operator', [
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
  ]);
  assert.equal(hasPermission('operator', 'tables.view'), false);
  assert.equal(hasPermission('operator', 'tables.manage'), false);
  assert.equal(hasPermission('operator', 'analytics.view'), false);
  assert.equal(hasPermission('operator', 'events.manage'), false);
  assert.equal(hasPermission('operator', 'users.manage'), false);
  assert.equal(hasPermission('operator', 'reservations.view_sensitive'), false);
});

test('permissões: seções abertas aos quatro papéis', () => {
  const shared: Permission[] = [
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
  for (const role of APP_ROLES) {
    for (const permission of shared) {
      assert.equal(hasPermission(role, permission), true, `${role} × ${permission}`);
    }
  }
});

test('permissões: papel ausente ou inválido falha fechado', () => {
  for (const role of [null, undefined, '', 'superuser', 'OWNER', 42] as unknown[]) {
    assert.equal(hasPermission(role as never, 'dashboard.view'), false);
  }
  assert.equal(isAppRole('owner'), true);
  assert.equal(isAppRole('superuser'), false);
  assert.deepEqual([...APP_ROLES], ['owner', 'admin', 'eventos', 'operator']);
});

test('permissões: permissionsFor devolve cópia (não muta a matriz)', () => {
  const copy = permissionsFor('operator');
  copy.push('users.manage_owner');
  assert.equal(hasPermission('operator', 'users.manage_owner'), false);
  assert.equal(ROLE_PERMISSIONS.operator.includes('users.manage_owner'), false);
});

test('validação: schema Zod de papéis cobre os quatro papéis e rejeita o resto', () => {
  for (const role of APP_ROLES) {
    assert.equal(appRoleSchema.parse(role), role);
  }
  assert.throws(() => appRoleSchema.parse('superuser'));
  assert.equal(
    adminSetUserRoleSchema.parse({
      userId: '11111111-1111-4111-8111-111111111111',
      role: 'owner',
    }).role,
    'owner',
  );
  assert.throws(() =>
    adminSetUserRoleSchema.parse({
      userId: 'não-e-uuid',
      role: 'owner',
    }),
  );
  assert.throws(() =>
    adminSetUserRoleSchema.parse({
      userId: '11111111-1111-4111-8111-111111111111',
      role: 'admin',
      extra: true,
    }),
  );
});

test('principal: permissões são derivadas do papel e não aceitas de fora', () => {
  const forged = normalizePrincipal({
    userId: 'u1',
    role: 'operator',
    permissions: ['users.manage_owner', 'analytics.view'],
  } as never);
  assert.ok(forged);
  assert.equal(forged!.role, 'operator');
  assert.equal(principalHasPermission(forged!, 'analytics.view'), false);
  assert.equal(principalHasPermission(forged!, 'users.manage_owner'), false);
  assert.equal(principalHasPermission(forged!, 'reservations.view'), true);

  const owner = createPrincipal({ userId: 'u2', role: 'owner' });
  assert.equal(principalHasPermission(owner, 'users.manage_owner'), true);

  for (const invalid of [
    null,
    undefined,
    { userId: '', role: 'operator' },
    { userId: '   ', role: 'operator' },
    { userId: 'u1', role: 'superuser' },
  ]) {
    assert.equal(normalizePrincipal(invalid as never), null);
  }
  assert.throws(() => createPrincipal({ userId: '', role: 'operator' }));
  assert.throws(() => createPrincipal({ userId: 'u1', role: 'superuser' as never }));
});

test('analytics: só owner/admin passam pela autorização de serviço', () => {
  for (const role of ['eventos', 'operator'] as const) {
    const principal = createPrincipal({ userId: `u-${role}`, role });
    assert.equal(canViewAnalytics(principal), false);
    assert.throws(
      () => assertCanViewAnalytics(principal),
      (error: unknown) => error instanceof EventReadError && error.code === 'FORBIDDEN',
    );
  }
  for (const role of ['owner', 'admin'] as const) {
    const principal = createPrincipal({ userId: `u-${role}`, role });
    assert.equal(canViewAnalytics(principal), true);
    assert.equal(assertCanViewAnalytics(principal).role, role);
  }
});

test('analytics: MetricsService nega eventos/operator e libera owner/admin', async () => {
  const snapshot = buildSnapshot(createSeedData());
  const repository = new JsonEventReadRepository({ snapshot: async () => snapshot });

  for (const role of ['eventos', 'operator'] as const) {
    const services = createEventApplicationServices(
      repository,
      createPrincipal({ userId: `u-${role}`, role }),
    );
    await assert.rejects(
      () => services.metrics.getEditionMetrics({ eventId: NATAL_2026 }),
      (error: unknown) => error instanceof EventReadError && error.code === 'FORBIDDEN',
    );
    await assert.rejects(
      () =>
        services.metrics.compareEditions({
          referenceEventId: NATAL_2026,
          comparisonEventId: '66666666-6666-4666-8666-000000000001',
        }),
      (error: unknown) => error instanceof EventReadError && error.code === 'FORBIDDEN',
    );
  }

  for (const role of ['owner', 'admin'] as const) {
    const services = createEventApplicationServices(
      repository,
      createPrincipal({ userId: `u-${role}`, role }),
    );
    const metrics = await services.metrics.getEditionMetrics({ eventId: NATAL_2026 });
    assert.equal(metrics.reservations, 3);
  }
});


test('permissões: catálogo tem 18 permissões únicas e metadados coerentes', () => {
  assert.equal(ALL_PERMISSIONS.length, 18);
  assert.equal(new Set(ALL_PERMISSIONS).size, 18);
  assert.equal(PERMISSION_CATALOG.length, 18);
  assert.deepEqual(
    PERMISSION_CATALOG.map((item) => item.permission).sort(),
    [...ALL_PERMISSIONS].sort(),
  );
  assert.equal(isPermission('information.manage'), true);
  assert.equal(isPermission('users.manage_owner'), true);
  assert.equal(isPermission('desconhecida'), false);
  assert.equal(isManagedRole('admin'), true);
  assert.equal(isManagedRole('owner'), false);
  assert.deepEqual([...MANAGED_ROLES], ['admin', 'eventos', 'operator']);
  assert.deepEqual(
    filterValidPermissions(['audit.view', 'falsa', 'audit.view', 42, 'users.manage']),
    ['audit.view', 'users.manage'],
  );
  for (const permission of ALL_PERMISSIONS) {
    assert.equal(hasPermission('owner', permission), true);
  }
});

test('matriz: validação rejeita lacunas, chaves extras, protegidas e dependências quebradas', () => {
  const validAdmin = defaultRolePermissionMap('admin');
  const parsed = validateRolePermissionMap('admin', validAdmin);
  assert.equal(parsed.ok, true);

  const missing = { ...validAdmin } as Record<string, boolean>;
  delete missing['audit.view'];
  assert.equal(validateRolePermissionMap('admin', missing).ok, false);

  const extra = { ...validAdmin, extra: true };
  assert.equal(validateRolePermissionMap('admin', extra).ok, false);

  const ownerGranted = { ...validAdmin, 'users.manage_owner': true };
  assert.equal(validateRolePermissionMap('admin', ownerGranted).ok, false);

  const operatorManage = { ...defaultRolePermissionMap('operator'), 'users.manage': true };
  assert.equal(validateRolePermissionMap('operator', operatorManage).ok, false);
  const adminManageOff = { ...validAdmin, 'users.manage': false };
  assert.equal(validateRolePermissionMap('admin', adminManageOff).ok, false);

  for (const [derived, deps] of Object.entries(PERMISSION_DEPENDENCIES)) {
    for (const dep of deps ?? []) {
      const broken = {
        ...validAdmin,
        [derived]: true,
        [dep]: false,
      } as Record<string, boolean>;
      const result = validateRolePermissionMap('admin', broken);
      assert.equal(result.ok, false, `${derived} sem ${dep} deveria falhar`);
    }
  }

  const infoManageWithoutView = {
    ...defaultRolePermissionMap('eventos'),
    'information.manage': true,
    'information.view': false,
  };
  assert.equal(validateRolePermissionMap('eventos', infoManageWithoutView).ok, false);
});

test('matriz: alternar permissão respeita protegidas e liga/desliga dependências', () => {
  const operator = defaultRolePermissionMap('operator');
  assert.equal(toggleRolePermission('operator', operator, 'users.manage', true)['users.manage'], false);
  assert.equal(
    toggleRolePermission('operator', operator, 'users.manage_owner', true)['users.manage_owner'],
    false,
  );

  const eventsOff = toggleRolePermission('admin', operator, 'events.manage', false);
  assert.equal(eventsOff['events.manage'], false);
  const eventsOn = toggleRolePermission('eventos', eventsOff, 'events.manage', true);
  assert.equal(eventsOn['events.manage'], true);
  assert.equal(eventsOn['events.view'], true);

  const base = defaultRolePermissionMap('admin');
  base['events.manage'] = false;
  base['events.view'] = true;
  const viewOff = toggleRolePermission('admin', base, 'events.view', false);
  assert.equal(viewOff['events.view'], false);
  assert.equal(viewOff['events.manage'], false);

  const infoOn = toggleRolePermission(
    'operator',
    { ...operator, 'information.view': false },
    'information.manage',
    true,
  );
  assert.equal(infoOn['information.manage'], true);
  assert.equal(infoOn['information.view'], true);
});

test('principal dinâmico: aplica invariantes protegidas e dependências', () => {
  const crafted = createResolvedPrincipal({
    userId: 'u-admin',
    role: 'admin',
    permissions: [
      'users.manage_owner',
      'users.manage',
      'events.manage',
      'audit.view',
    ],
  });
  assert.equal(principalHasPermission(crafted, 'users.manage_owner'), false);
  assert.equal(principalHasPermission(crafted, 'users.manage'), true);
  assert.equal(principalHasPermission(crafted, 'events.manage'), true);
  assert.equal(principalHasPermission(crafted, 'events.view'), true);
  assert.equal(principalHasPermission(crafted, 'analytics.view'), false);

  const operator = createResolvedPrincipal({
    userId: 'u-op',
    role: 'operator',
    permissions: ['users.manage', 'users.manage_owner', 'information.manage'],
  });
  assert.equal(principalHasPermission(operator, 'users.manage'), false);
  assert.equal(principalHasPermission(operator, 'users.manage_owner'), false);
  assert.equal(principalHasPermission(operator, 'information.manage'), true);
  assert.equal(principalHasPermission(operator, 'information.view'), true);
  assert.equal(principalHasPermission(operator, 'tables.view'), false);

  const owner = createResolvedPrincipal({
    userId: 'u-owner',
    role: 'owner',
    permissions: [],
  });
  assert.deepEqual([...owner.permissions].sort(), [...ALL_PERMISSIONS].sort());

  // Objeto plano com permissões forjadas é rebaixado para a matriz estática.
  const forged = normalizePrincipal({
    userId: 'u-forged',
    role: 'operator',
    permissions: ['users.manage_owner', 'analytics.view', 'tables.manage'],
  });
  assert.ok(forged);
  assert.equal(principalHasPermission(forged!, 'users.manage_owner'), false);
  assert.equal(principalHasPermission(forged!, 'analytics.view'), false);
  assert.equal(principalHasPermission(forged!, 'tables.manage'), false);
  assert.equal(principalHasPermission(forged!, 'reservations.view'), true);
});

test('sessão/UI: usa lista dinâmica quando presente e fallback estático sem ela', () => {
  const dynamic = {
    permissions: ['dashboard.view'] as Permission[],
    role: 'admin' as AppRole,
  };
  assert.equal(sessionHasPermission(dynamic, 'dashboard.view'), true);
  assert.equal(sessionHasPermission(dynamic, 'analytics.view'), false);
  assert.equal(sessionHasPermission({ role: 'admin' }, 'analytics.view'), true);
  assert.equal(sessionHasPermission({ role: 'operator' }, 'analytics.view'), false);
  assert.equal(sessionHasPermission(null, 'analytics.view'), false);
});

test('snapshot: seções sem permissão retornam vazias em /api/state', () => {
  const snapshot = buildSnapshot(createSeedData());
  const filtered = filterSnapshotByPermissions(snapshot, ['reservations.view']);
  assert.deepEqual(filtered.reservations, snapshot.reservations);
  assert.deepEqual(filtered.payments, snapshot.payments);
  assert.deepEqual(filtered.legacyFinancials, snapshot.legacyFinancials);
  assert.deepEqual(filtered.events, []);
  assert.deepEqual(filtered.eventTypes, []);
  assert.deepEqual(filtered.employees, []);
  assert.deepEqual(filtered.infoBlocks, []);
  assert.deepEqual(filtered.auditLogs, []);
  assert.deepEqual(filtered.importBatches, []);
  assert.deepEqual(filtered.metricSnapshots, []);

  const analytics = filterSnapshotByPermissions(snapshot, ['analytics.view']);
  assert.deepEqual(analytics.metricSnapshots, snapshot.metricSnapshots);
  assert.deepEqual(analytics.legacyFinancials, snapshot.legacyFinancials);
  assert.deepEqual(analytics.reservations, []);
  assert.deepEqual(analytics.auditLogs, []);
});

test('fetchMyAccess: valida resposta, usuário esperado e falha fechado', async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  try {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/rpc/get_my_access')) {
        return new Response(
          JSON.stringify({
            active: true,
            userId: 'user-1',
            role: 'admin',
            permissions: [
              'dashboard.view',
              'users.manage_owner',
              'users.manage',
              'events.manage',
            ],
            mustChangePassword: true,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 500 });
    }) as typeof fetch;

    const access = await fetchMyAccess('https://project.supabase.co', 'pub-key', 'tok', 'user-1');
    assert.ok(access);
    assert.equal(access!.userId, 'user-1');
    assert.equal(access!.role, 'admin');
    assert.equal(access!.mustChangePassword, true);
    assert.equal(access!.permissions.includes('users.manage_owner'), false);
    assert.equal(access!.permissions.includes('users.manage'), true);
    assert.equal(access!.permissions.includes('events.view'), true);
    assert.equal(access!.permissions.includes('events.manage'), true);
    assert.equal(access!.permissions.includes('audit.view'), false);
    assert.ok(calls[0].endsWith('/rpc/get_my_access'));

    // Usuário diferente do token => rejeitado.
    assert.equal(
      await fetchMyAccess('https://project.supabase.co', 'pub-key', 'tok', 'user-2'),
      null,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Inativo, erro HTTP e payload malformado => null.
  for (const response of [
    new Response(JSON.stringify({ active: false }), { status: 200 }),
    new Response('no', { status: 403 }),
    new Response(JSON.stringify({ active: true, userId: 'u', role: 'superuser', permissions: [] }), {
      status: 200,
    }),
    new Response(
      JSON.stringify({ active: true, userId: 'u', role: 'operator', permissions: 'all' }),
      { status: 200 },
    ),
  ]) {
    globalThis.fetch = (async () => response.clone()) as typeof fetch;
    try {
      assert.equal(
        await fetchMyAccess('https://project.supabase.co', 'pub-key', 'tok', 'u'),
        null,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
});

test('validação: schemas de administração de usuários e senha', () => {
  const created = userCreateSchema.parse({
    email: 'Pessoa@Example.com',
    temporaryPassword: 'temporaria123',
    role: 'operator',
  });
  assert.equal(created.email, 'pessoa@example.com');
  assert.equal(userCreateSchema.safeParse({ ...created, role: 'owner' }).success, false);
  assert.equal(userCreateSchema.safeParse({ ...created, role: 'superuser' }).success, false);
  assert.equal(
    userCreateSchema.safeParse({ ...created, temporaryPassword: 'curta' }).success,
    false,
  );
  assert.equal(userCreateSchema.safeParse({ ...created, extra: true }).success, false);

  assert.equal(
    userPasswordChangeSchema.safeParse({
      currentPassword: 'atual',
      newPassword: 'outra-senha',
    }).success,
    true,
  );
  assert.equal(
    userPasswordChangeSchema.safeParse({
      currentPassword: 'mesma-senha',
      newPassword: 'mesma-senha',
    }).success,
    false,
  );

  const matrix = defaultRolePermissionMap('eventos');
  assert.equal(rolePermissionsSchema.safeParse({ role: 'eventos', permissions: matrix }).success, true);
  assert.equal(
    rolePermissionsSchema.safeParse({ role: 'owner', permissions: matrix }).success,
    false,
  );
  const incomplete = { ...matrix } as Record<string, boolean>;
  delete incomplete['audit.view'];
  assert.equal(
    rolePermissionsSchema.safeParse({ role: 'eventos', permissions: incomplete }).success,
    false,
  );
});


test('API: autorização de rota usa permissões dinâmicas do servidor', () => {
  const identity = {
    method: 'supabase' as const,
    userId: 'user-dyn',
    sessionId: 'user-dyn',
    role: 'operator' as const,
    permissions: ['dashboard.view', 'reservations.view'] as Permission[],
    mustChangePassword: false,
  };
  assert.deepEqual(identityPermissions(identity), ['dashboard.view', 'reservations.view']);
  assert.equal(identityHasPermission(identity, 'reservations.view'), true);
  assert.equal(identityHasPermission(identity, 'reservations.manage'), false);
  assert.equal(identityHasPermission(identity, 'audit.view'), false);
  assert.equal(
    authorizationFailure(identity, { permission: 'reservations.view' }),
    null,
  );
  assert.equal(
    authorizationFailure(identity, { permission: 'audit.view' })?.status,
    403,
  );
  assert.deepEqual(identityPermissions(null), []);
  assert.equal(identityHasPermission(null, 'dashboard.view'), false);
});
