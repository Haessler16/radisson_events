import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_PERMISSIONS,
  APP_ROLES,
  ROLE_PERMISSIONS,
  hasPermission,
  isAppRole,
  permissionsFor,
  type AppRole,
  type Permission,
} from '../lib/security/permissions.ts';
import {
  createPrincipal,
  normalizePrincipal,
  principalHasPermission,
} from '../lib/application/access/principal.ts';
import {
  EventReadError,
  assertCanViewAnalytics,
  canViewAnalytics,
  createEventApplicationServices,
} from '../lib/application/events/index.ts';
import { JsonEventReadRepository } from '../lib/store/json-read-repository.ts';
import { buildSnapshot, createSeedData } from '../lib/store/seed.ts';
import { adminSetUserRoleSchema, appRoleSchema } from '../lib/validation.ts';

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
