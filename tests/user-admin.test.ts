import test from 'node:test';
import assert from 'node:assert/strict';
import type { RequestIdentity } from '../lib/auth.ts';
import {
  changeOwnPassword,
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
