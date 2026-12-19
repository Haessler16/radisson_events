import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { RequestIdentity } from '../lib/auth.ts';
import { passwordChangeRequired } from '../lib/api.ts';
import {
  changeOwnPassword,
  completeOwnPasswordChange,
  createUserAccount,
  getRolePermissionsMatrix,
  listUsers,
  saveRolePermissions,
  updateUserActive,
  updateUserRole,
} from '../lib/api/user-admin.ts';
import { defaultRolePermissionMap } from '../lib/security/permissions.ts';
import { AppError } from '../lib/security/errors.ts';

const ENV = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
} as const;

const owner: RequestIdentity = {
  method: 'supabase',
  userId: 'owner-1',
  sessionId: 'owner-1',
  role: 'owner',
  permissions: ['users.manage', 'users.manage_owner'],
  mustChangePassword: false,
  accessToken: 'user-token',
};

const temporaryUser: RequestIdentity = {
  method: 'supabase',
  userId: 'new-user-1',
  sessionId: 'new-user-1',
  role: 'operator',
  permissions: ['dashboard.view', 'reservations.view'],
  mustChangePassword: true,
  accessToken: 'temporary-user-token',
};

async function withAdminEnv<T>(
  run: () => Promise<T>,
  env: Record<keyof typeof ENV, string | undefined> = ENV,
): Promise<T> {
  const previous: Record<string, string | undefined> = {};
  for (const key of Object.keys(ENV)) previous[key] = process.env[key];
  try {
    for (const key of Object.keys(ENV)) {
      const value = env[key as keyof typeof ENV];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const key of Object.keys(previous)) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

type MockCall = {
  url: string;
  method: string;
  authorization: string | null;
  apikey: string | null;
  body: unknown;
};

async function withMockFetch<T>(
  handler: (call: MockCall, index: number) => Response | Promise<Response>,
  run: (calls: MockCall[]) => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch;
  const calls: MockCall[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const headers = new Headers(init?.headers);
    let body: unknown;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call: MockCall = {
      url,
      method: init?.method ?? 'GET',
      authorization: headers.get('authorization'),
      apikey: headers.get('apikey'),
      body,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('admin: listUsers usa token do ator e valida linhas retornadas', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      () =>
        jsonResponse([
          {
            userId: 'u-1',
            email: 'admin@example.com',
            role: 'admin',
            active: true,
            mustChangePassword: false,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: null,
            disabledAt: null,
            lastSignInAt: '2026-02-01T00:00:00Z',
          },
          { userId: 'u-bad', role: 'superuser' },
        ]),
      async (calls) => {
        const users = await listUsers(owner);
        assert.equal(users.length, 1);
        assert.equal(users[0].userId, 'u-1');
        assert.equal(users[0].role, 'admin');
        assert.equal(users[0].active, true);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].url, `${ENV.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/admin_list_users`);
        assert.equal(calls[0].method, 'POST');
        assert.equal(calls[0].authorization, 'Bearer user-token');
        assert.equal(calls[0].apikey, 'publishable-key');
      },
    ),
  );
});

test('admin: sem access token a camada falha fechada em 503', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      () => jsonResponse({}),
      async (calls) => {
        await assert.rejects(
          () => listUsers({ ...owner, accessToken: null }),
          (error: unknown) => error instanceof AppError && error.status === 503,
        );
        assert.equal(calls.length, 0);
      },
    ),
  );
});

test('admin: criação auto-confirma no Auth, registra no banco e audita via RPC', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      (call) => {
        if (call.url.endsWith('/auth/v1/admin/users')) {
          return jsonResponse({ id: 'new-user', email: 'novo@example.com' }, 201);
        }
        if (call.url.endsWith('/rest/v1/rpc/admin_register_user')) {
          return jsonResponse({ ok: true });
        }
        return jsonResponse({}, 500);
      },
      async (calls) => {
        const result = await createUserAccount(
          owner,
          {
            email: 'novo@example.com',
            temporaryPassword: 'temporaria-123',
            role: 'operator',
          },
          'req-create',
        );
        assert.equal(result.user.userId, 'new-user');
        assert.equal(result.user.role, 'operator');
        assert.equal(result.user.mustChangePassword, true);
        assert.equal(result.user.active, true);
        assert.equal(calls.length, 2);

        assert.equal(calls[0].method, 'POST');
        assert.equal(calls[0].authorization, 'Bearer service-role-key');
        assert.deepEqual(calls[0].body, {
          email: 'novo@example.com',
          password: 'temporaria-123',
          email_confirm: true,
        });

        assert.equal(calls[1].url, `${ENV.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/admin_register_user`);
        assert.equal(calls[1].authorization, 'Bearer service-role-key');
        assert.deepEqual(calls[1].body, {
          p_user_id: 'new-user',
          p_role: 'operator',
          p_must_change_password: true,
          p_actor_user_id: 'owner-1',
          p_request_id: 'req-create',
        });
      },
    ),
  );
});

test('admin: falha no registro compensa banindo e excluindo o usuário do Auth', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      (call, index) => {
        if (index === 0) return jsonResponse({ id: 'orphan-user' }, 201);
        if (index === 1) {
          return jsonResponse({ code: '23505', message: 'Usuário já registrado.' }, 409);
        }
        return jsonResponse({});
      },
      async (calls) => {
        await assert.rejects(
          () =>
            createUserAccount(
              owner,
              {
                email: 'duplicado@example.com',
                temporaryPassword: 'temporaria-123',
                role: 'eventos',
              },
              'req-fail',
            ),
          (error: unknown) =>
            error instanceof AppError &&
            error.status === 409 &&
            error.message === 'Usuário já registrado.',
        );
        assert.equal(calls.length, 4);
        assert.equal(calls[2].method, 'PUT');
        assert.equal(
          calls[2].url,
          `${ENV.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/admin/users/orphan-user`,
        );
        assert.deepEqual(calls[2].body, { ban_duration: '876000h' });
        assert.equal(calls[3].method, 'DELETE');
        assert.equal(
          calls[3].url,
          `${ENV.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/admin/users/orphan-user`,
        );
      },
    ),
  );
});

test('admin: desativar altera o banco antes do ban no Auth; reativar faz o inverso', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      () => jsonResponse({}),
      async (calls) => {
        await updateUserActive(owner, 'target-1', false, 'req-off');
        assert.equal(calls.length, 2);
        assert.equal(calls[0].url, `${ENV.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/admin_set_user_active`);
        assert.equal(calls[0].authorization, 'Bearer user-token');
        assert.deepEqual(calls[0].body, {
          p_user_id: 'target-1',
          p_active: false,
          p_request_id: 'req-off',
        });
        assert.equal(calls[1].method, 'PUT');
        assert.equal(calls[1].authorization, 'Bearer service-role-key');
        assert.deepEqual(calls[1].body, { ban_duration: '876000h' });
      },
    ),
  );

  await withAdminEnv(() =>
    withMockFetch(
      () => jsonResponse({}),
      async (calls) => {
        await updateUserActive(owner, 'target-1', true, 'req-on');
        assert.equal(calls.length, 3);
        assert.equal(calls[0].url, `${ENV.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/admin_assert_user_manageable`);
        assert.equal(calls[0].authorization, 'Bearer user-token');
        assert.deepEqual(calls[0].body, { p_user_id: 'target-1' });
        assert.equal(calls[1].method, 'PUT');
        assert.equal(calls[1].authorization, 'Bearer service-role-key');
        assert.deepEqual(calls[1].body, { ban_duration: 'none' });
        assert.equal(calls[2].url, `${ENV.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/admin_set_user_active`);
        assert.equal(calls[2].authorization, 'Bearer user-token');
        assert.deepEqual(calls[2].body, {
          p_user_id: 'target-1',
          p_active: true,
          p_request_id: 'req-on',
        });
      },
    ),
  );
});

test('admin: falha ao banir no Auth após desativar informa estado parcial', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      (call) => {
        if (call.url.includes('/rest/v1/rpc/admin_set_user_active')) return jsonResponse({});
        return jsonResponse({ message: 'falha' }, 500);
      },
      async (calls) => {
        await assert.rejects(
          () => updateUserActive(owner, 'target-1', false, 'req-fail'),
          (error: unknown) =>
            error instanceof AppError &&
            error.status === 502 &&
            /desativado no sistema/.test(error.message),
        );
        assert.ok(
          calls.some((call) => call.url.endsWith('/rest/v1/rpc/admin_set_user_active')),
        );
      },
    ),
  );
});

test('admin: updateUserRole chama RPC com token do ator e mapeia erro seguro', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      (call) => {
        if (call.url.endsWith('/rpc/admin_set_user_role')) {
          return jsonResponse({ ok: true, changed: true, role: 'eventos' });
        }
        return jsonResponse({}, 500);
      },
      async (calls) => {
        const result = await updateUserRole(owner, 'target-1', 'eventos', 'req-role');
        assert.equal(result.ok, true);
        assert.deepEqual(calls[0].body, {
          p_user_id: 'target-1',
          p_role: 'eventos',
          p_request_id: 'req-role',
        });
        assert.equal(calls[0].authorization, 'Bearer user-token');
      },
    ),
  );

  await withAdminEnv(() =>
    withMockFetch(
      () => jsonResponse({ code: '42501', message: 'O owner é fixo e não pode ser alterado.' }, 403),
      async () => {
        await assert.rejects(
          () => updateUserRole(owner, 'owner-row', 'operator', 'req-owner'),
          (error: unknown) =>
            error instanceof AppError &&
            error.status === 403 &&
            error.message === 'O owner é fixo e não pode ser alterado.',
        );
      },
    ),
  );
});

test('matriz: exclusiva do owner, valida invariantes e persiste/recarrega via RPC', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      () => jsonResponse({}),
      async (calls) => {
        await assert.rejects(
          () =>
            saveRolePermissions(
              owner,
              'eventos',
              { 'dashboard.view': true },
              'req-invalid',
            ),
          (error: unknown) => error instanceof AppError && error.status === 422,
        );
        assert.equal(calls.length, 0);
      },
    ),
  );

  const matrix = defaultRolePermissionMap('admin');
  const stored = { admin: { ...matrix }, eventos: {}, operator: {} };
  await withAdminEnv(() =>
    withMockFetch(
      (call) => {
        if (call.url.endsWith('/rpc/owner_set_role_permissions')) return jsonResponse({ ok: true });
        if (call.url.endsWith('/rpc/owner_get_role_permissions')) return jsonResponse(stored);
        return jsonResponse({}, 500);
      },
      async (calls) => {
        const saved = await saveRolePermissions(owner, 'admin', matrix, 'req-matrix');
        assert.equal(saved.admin['audit.view'], true);
        assert.equal(saved.admin['users.manage_owner'], false);
        assert.equal(saved.admin['users.manage'], true);
        assert.equal(saved.eventos['dashboard.view'], false);
        assert.equal(calls.length, 2);
        assert.equal(calls[0].url, `${ENV.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/owner_set_role_permissions`);
        assert.equal(calls[0].authorization, 'Bearer user-token');
        assert.deepEqual(calls[0].body, {
          p_role: 'admin',
          p_permissions: matrix,
          p_request_id: 'req-matrix',
        });

        const loaded = await getRolePermissionsMatrix(owner);
        assert.equal(loaded.admin['audit.view'], true);
        assert.equal(loaded.operator['users.manage_owner'], false);
      },
    ),
  );
});

test('senha: troca própria exige senha atual, atualiza Auth e conclui no banco', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      (call) => {
        if (call.url.includes('/auth/v1/admin/users/owner-1') && call.method === 'GET') {
          return jsonResponse({ id: 'owner-1', email: 'owner@example.com' });
        }
        if (call.url.includes('/auth/v1/token') && call.method === 'POST') {
          return jsonResponse({ access_token: 'current-session' });
        }
        if (call.url.includes('/auth/v1/admin/users/owner-1') && call.method === 'PUT') {
          return jsonResponse({});
        }
        if (call.url.endsWith('/rpc/complete_password_change')) {
          return jsonResponse({ ok: true });
        }
        return jsonResponse({}, 500);
      },
      async (calls) => {
        await changeOwnPassword(
          owner,
          { currentPassword: 'senha-atual', newPassword: 'nova-senha-123' },
          'req-password',
        );
        assert.equal(calls.length, 4);
        assert.equal(calls[0].method, 'GET');
        assert.equal(calls[0].authorization, 'Bearer service-role-key');
        assert.equal(calls[1].url, `${ENV.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/token?grant_type=password`);
        assert.equal(calls[1].apikey, 'publishable-key');
        assert.deepEqual(calls[1].body, {
          email: 'owner@example.com',
          password: 'senha-atual',
        });
        assert.deepEqual(calls[2].body, { password: 'nova-senha-123' });
        assert.equal(calls[3].url, `${ENV.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/complete_password_change`);
        assert.equal(calls[3].authorization, 'Bearer user-token');
        assert.deepEqual(calls[3].body, { p_request_id: 'req-password' });
      },
    ),
  );
});

test('senha: senha atual incorreta não altera Auth; falta de Admin API retorna 503', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      (call) => {
        if (call.method === 'GET') {
          return jsonResponse({ id: 'owner-1', email: 'owner@example.com' });
        }
        return jsonResponse({ error: 'invalid_grant' }, 400);
      },
      async (calls) => {
        await assert.rejects(
          () =>
            changeOwnPassword(
              owner,
              { currentPassword: 'errada', newPassword: 'nova-senha-123' },
              'req-wrong',
            ),
          (error: unknown) =>
            error instanceof AppError &&
            error.status === 400 &&
            error.message === 'Senha atual incorreta.',
        );
        assert.equal(calls.length, 2);
        assert.ok(!calls.some((call) => call.method === 'PUT'));
      },
    ),
  );

  await withAdminEnv(
    () =>
      withMockFetch(
        () => jsonResponse({}),
        async (calls) => {
          await assert.rejects(
            () =>
              changeOwnPassword(
                owner,
                { currentPassword: 'atual', newPassword: 'nova-senha-123' },
                'req-no-admin',
              ),
            (error: unknown) => error instanceof AppError && error.status === 503,
          );
          assert.equal(calls.length, 0);
        },
      ),
    {
      NEXT_PUBLIC_SUPABASE_URL: ENV.NEXT_PUBLIC_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: ENV.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      SUPABASE_SERVICE_ROLE_KEY: undefined,
    },
  );
});


test('senha obrigatória: conclusão normal atualiza Auth com marca, conclui RPC e limpa a marca', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      (call) => {
        if (call.url.includes('/auth/v1/admin/users/new-user-1') && call.method === 'GET') {
          return jsonResponse({
            id: 'new-user-1',
            email: 'novo@example.com',
            app_metadata: { provider: 'email' },
          });
        }
        if (call.url.includes('/auth/v1/token') && call.method === 'POST') {
          return jsonResponse({ access_token: 'current-session' });
        }
        if (call.url.includes('/auth/v1/admin/users/new-user-1') && call.method === 'PUT') {
          return jsonResponse({});
        }
        if (call.url.endsWith('/rpc/complete_password_change')) {
          return jsonResponse({ ok: true, changed: true });
        }
        return jsonResponse({}, 500);
      },
      async (calls) => {
        await changeOwnPassword(
          temporaryUser,
          { currentPassword: 'temporaria-123', newPassword: 'nova-senha-123' },
          'req-normal',
        );
        assert.equal(calls.length, 5);
        assert.deepEqual(calls[2].body, {
          password: 'nova-senha-123',
          app_metadata: { radisson_password_change_pending: true },
        });
        assert.equal(calls[3].url, `${ENV.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/complete_password_change`);
        assert.equal(calls[3].authorization, 'Bearer temporary-user-token');
        assert.equal(calls[4].method, 'PUT');
        assert.deepEqual(calls[4].body, {
          app_metadata: { radisson_password_change_pending: null },
        });
        assert.ok(!calls.some((call) => call.url.endsWith('/rest/v1/audit_logs')));
      },
    ),
  );
});

test('senha obrigatória: fallo del RPC tras actualizar Auth no revierte la contraseña y audita el fallo', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      (call) => {
        if (call.url.includes('/auth/v1/admin/users/new-user-1') && call.method === 'GET') {
          return jsonResponse({ id: 'new-user-1', email: 'novo@example.com' });
        }
        if (call.url.includes('/auth/v1/token') && call.method === 'POST') {
          return jsonResponse({ access_token: 'current-session' });
        }
        if (call.url.includes('/auth/v1/admin/users/new-user-1') && call.method === 'PUT') {
          return jsonResponse({});
        }
        if (call.url.endsWith('/rpc/complete_password_change')) {
          return jsonResponse({ message: 'temporary failure' }, 500);
        }
        if (call.url.endsWith('/rest/v1/audit_logs') && call.method === 'POST') {
          return jsonResponse({}, 201);
        }
        return jsonResponse({}, 500);
      },
      async (calls) => {
        await assert.rejects(
          () =>
            changeOwnPassword(
              temporaryUser,
              { currentPassword: 'temporaria-123', newPassword: 'nova-senha-123' },
              'req-fail-rpc',
            ),
          (error: unknown) =>
            error instanceof AppError &&
            error.status === 503 &&
            error.publicDetails === true &&
            (error.details as { code?: string } | undefined)?.code === 'PASSWORD_CHANGE_PENDING' &&
            /não é necessário informar a senha anterior/i.test(error.message),
        );

        // GET usuario, POST token, PUT contraseña+marca, POST RPC fallido, POST auditoría.
        assert.equal(calls.length, 5);
        const passwordPuts = calls.filter(
          (call) =>
            call.method === 'PUT' &&
            typeof call.body === 'object' &&
            call.body !== null &&
            'password' in (call.body as Record<string, unknown>),
        );
        assert.equal(passwordPuts.length, 1);
        assert.deepEqual(passwordPuts[0].body, {
          password: 'nova-senha-123',
          app_metadata: { radisson_password_change_pending: true },
        });
        // No se intenta limpiar la marca ni revertir la contraseña:
        assert.ok(!calls.some((call) => call.method === 'PUT' && call !== passwordPuts[0]));

        const audit = calls[4];
        assert.equal(audit.url, `${ENV.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/audit_logs`);
        assert.equal(audit.authorization, 'Bearer temporary-user-token');
        const auditBody = audit.body as Record<string, unknown>;
        assert.equal(auditBody.action, 'senha_alteracao_falha');
        assert.equal(auditBody.actor_user_id, 'new-user-1');
        assert.equal(auditBody.request_id, 'req-fail-rpc');
        assert.deepEqual(auditBody.metadata, {
          stage: 'complete_password_change',
          passwordChanged: true,
          mandatoryChange: true,
          recoverable: true,
          failureStatus: 503,
        });
        const serialized = JSON.stringify(auditBody);
        assert.ok(!serialized.includes('temporaria-123'));
        assert.ok(!serialized.includes('nova-senha-123'));
        assert.ok(!serialized.includes('temporary-user-token'));
      },
    ),
  );
});

test('senha obrigatória: reintento de finalización exitoso no pide contraseña anterior y audita recuperación', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      (call) => {
        if (call.url.includes('/auth/v1/admin/users/new-user-1') && call.method === 'GET') {
          return jsonResponse({
            id: 'new-user-1',
            email: 'novo@example.com',
            app_metadata: { radisson_password_change_pending: true },
          });
        }
        if (call.url.includes('/auth/v1/admin/users/new-user-1') && call.method === 'PUT') {
          return jsonResponse({});
        }
        if (call.url.endsWith('/rpc/complete_password_change')) {
          return jsonResponse({ ok: true, changed: true });
        }
        if (call.url.endsWith('/rest/v1/audit_logs') && call.method === 'POST') {
          return jsonResponse({}, 201);
        }
        return jsonResponse({}, 500);
      },
      async (calls) => {
        const result = await completeOwnPasswordChange(temporaryUser, 'req-retry');
        assert.deepEqual(result, { ok: true, changed: true });
        assert.equal(calls.length, 4);

        assert.equal(calls[0].method, 'GET');
        assert.equal(calls[0].url, `${ENV.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/admin/users/new-user-1`);
        assert.equal(calls[0].authorization, 'Bearer service-role-key');

        assert.equal(calls[1].url, `${ENV.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/complete_password_change`);
        assert.equal(calls[1].authorization, 'Bearer temporary-user-token');
        assert.deepEqual(calls[1].body, { p_request_id: 'req-retry' });

        assert.equal(calls[2].method, 'PUT');
        assert.deepEqual(calls[2].body, {
          app_metadata: { radisson_password_change_pending: null },
        });

        const auditBody = calls[3].body as Record<string, unknown>;
        assert.equal(calls[3].authorization, 'Bearer temporary-user-token');
        assert.equal(auditBody.action, 'senha_alteracao_recuperada');
        assert.deepEqual(auditBody.metadata, { stage: 'complete_password_change' });

        // No se verifica ni envía ninguna contraseña en el reintento.
        assert.ok(!calls.some((call) => call.url.includes('/auth/v1/token')));
        for (const call of calls) {
          const serialized = JSON.stringify(call.body ?? null);
          assert.ok(!serialized.includes('temporaria-123'));
          assert.ok(!serialized.includes('nova-senha-123'));
          assert.ok(!serialized.includes('temporary-user-token'));
        }
      },
    ),
  );
});

test('senha obrigatória: reintento repetido es idempotente y no vuelve a ejecutar el RPC', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      (call) => {
        if (call.url.includes('/auth/v1/admin/users/new-user-1') && call.method === 'GET') {
          return jsonResponse({
            id: 'new-user-1',
            email: 'novo@example.com',
            app_metadata: {},
          });
        }
        return jsonResponse({}, 500);
      },
      async (calls) => {
        const result = await completeOwnPasswordChange(
          { ...temporaryUser, mustChangePassword: false },
          'req-repeat',
        );
        assert.deepEqual(result, { ok: true, changed: false });
        assert.equal(calls.length, 1);
        assert.equal(calls[0].method, 'GET');
        assert.ok(!calls.some((call) => call.url.includes('/rpc/complete_password_change')));
        assert.ok(!calls.some((call) => call.url.endsWith('/rest/v1/audit_logs')));
      },
    ),
  );

  // Si la marca quedó residual tras un RPC ya concluido, se limpia sin tocar el RPC.
  await withAdminEnv(() =>
    withMockFetch(
      (call) => {
        if (call.url.includes('/auth/v1/admin/users/new-user-1') && call.method === 'GET') {
          return jsonResponse({
            id: 'new-user-1',
            email: 'novo@example.com',
            app_metadata: { radisson_password_change_pending: true },
          });
        }
        if (call.url.includes('/auth/v1/admin/users/new-user-1') && call.method === 'PUT') {
          return jsonResponse({});
        }
        return jsonResponse({}, 500);
      },
      async (calls) => {
        const result = await completeOwnPasswordChange(
          { ...temporaryUser, mustChangePassword: false },
          'req-repeat-clean',
        );
        assert.deepEqual(result, { ok: true, changed: false });
        assert.equal(calls.length, 2);
        assert.equal(calls[1].method, 'PUT');
        assert.deepEqual(calls[1].body, {
          app_metadata: { radisson_password_change_pending: null },
        });
        assert.ok(!calls.some((call) => call.url.includes('/rpc/complete_password_change')));
      },
    ),
  );

  // El propio RPC es idempotente: changed=false no genera nueva auditoría.
  await withAdminEnv(() =>
    withMockFetch(
      (call) => {
        if (call.url.includes('/auth/v1/admin/users/new-user-1') && call.method === 'GET') {
          return jsonResponse({
            id: 'new-user-1',
            email: 'novo@example.com',
            app_metadata: { radisson_password_change_pending: true },
          });
        }
        if (call.url.endsWith('/rpc/complete_password_change')) {
          return jsonResponse({ ok: true, changed: false });
        }
        if (call.url.includes('/auth/v1/admin/users/new-user-1') && call.method === 'PUT') {
          return jsonResponse({});
        }
        return jsonResponse({}, 500);
      },
      async (calls) => {
        const result = await completeOwnPasswordChange(temporaryUser, 'req-repeat-rpc');
        assert.deepEqual(result, { ok: true, changed: false });
        assert.equal(calls.length, 3);
        assert.ok(!calls.some((call) => call.url.endsWith('/rest/v1/audit_logs')));
      },
    ),
  );
});

test('senha obrigatória: sesión expirada no puede finalizar ni llama al RPC', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      () => jsonResponse({}, 500),
      async (calls) => {
        await assert.rejects(
          () => completeOwnPasswordChange({ ...temporaryUser, accessToken: null }, 'req-expired'),
          (error: unknown) =>
            error instanceof AppError &&
            error.status === 401 &&
            /Sessão expirada/i.test(error.message),
        );
        await assert.rejects(
          () => completeOwnPasswordChange(null, 'req-expired-2'),
          (error: unknown) => error instanceof AppError && error.status === 401,
        );
        assert.equal(calls.length, 0);
      },
    ),
  );
});

test('senha obrigatória: no permite finalizar la cuenta de otro usuario ni acepta userId del cliente', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      (call) => {
        if (call.url.includes('/auth/v1/admin/users/attacker-1') && call.method === 'GET') {
          return jsonResponse({
            id: 'attacker-1',
            email: 'attacker@example.com',
            app_metadata: { radisson_password_change_pending: true },
          });
        }
        if (call.url.endsWith('/rpc/complete_password_change')) {
          return jsonResponse({ ok: true, changed: true });
        }
        if (call.url.includes('/auth/v1/admin/users/attacker-1') && call.method === 'PUT') {
          return jsonResponse({});
        }
        if (call.url.endsWith('/rest/v1/audit_logs') && call.method === 'POST') {
          return jsonResponse({}, 201);
        }
        return jsonResponse({}, 500);
      },
      async (calls) => {
        const attacker: RequestIdentity = {
          ...temporaryUser,
          userId: 'attacker-1',
          sessionId: 'attacker-1',
          accessToken: 'attacker-token',
        };
        await completeOwnPasswordChange(
          { ...attacker, targetUserId: 'victim-1' } as RequestIdentity,
          'req-other',
        );
        assert.ok(calls.some((call) => call.url.includes('/auth/v1/admin/users/attacker-1')));
        assert.ok(!calls.some((call) => JSON.stringify(call).includes('victim-1')));
        const rpc = calls.find((call) => call.url.endsWith('/rpc/complete_password_change'));
        assert.ok(rpc);
        assert.equal(rpc!.authorization, 'Bearer attacker-token');
        assert.deepEqual(rpc!.body, { p_request_id: 'req-other' });
      },
    ),
  );

  const routeSource = await fs.readFile(
    path.resolve('app/api/account/password/complete/route.ts'),
    'utf8',
  );
  const routeCode = routeSource.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.doesNotMatch(routeSource, /readJson|searchParams|formData/);
  assert.doesNotMatch(routeCode, /\buserId\b/);
  assert.match(
    routeSource,
    /completeOwnPasswordChange\(identity,\s*requestId\)/,
  );
});

test('senha obrigatória: bloquea APIs normais hasta finalizar y respeta rutas explícitas', () => {
  assert.equal(passwordChangeRequired(temporaryUser), true);
  assert.equal(passwordChangeRequired(temporaryUser, { skipPasswordChangeGate: false }), true);
  assert.equal(passwordChangeRequired(temporaryUser, { skipPasswordChangeGate: true }), false);
  assert.equal(passwordChangeRequired({ ...temporaryUser, mustChangePassword: false }), false);
  assert.equal(passwordChangeRequired(null), false);
});

test('senha obrigatória: la marca ausente no permite saltarse el cambio con contraseña temporal', async () => {
  await withAdminEnv(() =>
    withMockFetch(
      (call) => {
        if (call.url.includes('/auth/v1/admin/users/new-user-1') && call.method === 'GET') {
          return jsonResponse({
            id: 'new-user-1',
            email: 'novo@example.com',
            app_metadata: { provider: 'email' },
          });
        }
        return jsonResponse({}, 500);
      },
      async (calls) => {
        await assert.rejects(
          () => completeOwnPasswordChange(temporaryUser, 'req-no-proof'),
          (error: unknown) =>
            error instanceof AppError &&
            error.status === 409 &&
            (error.details as { code?: string } | undefined)?.code === 'PASSWORD_CHANGE_NOT_PENDING',
        );
        assert.equal(calls.length, 1);
        assert.ok(!calls.some((call) => call.url.endsWith('/rpc/complete_password_change')));
      },
    ),
  );
});
