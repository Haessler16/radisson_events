import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SignJWT,
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JWK,
} from 'jose';
import {
  authenticateMcpRequest,
  principalFromAuthInfo,
  type McpAuthConfig,
} from '../lib/mcp/auth.ts';
import { ALL_PERMISSIONS, type Permission } from '../lib/security/permissions.ts';
import type { ResolvedAccess } from '../lib/supabase/access.ts';
import {
  buildProtectedResourceMetadata,
  getMcpAuthorizationServer,
  getMcpResourceUrl,
  protectedResourceMetadataUrl,
  wwwAuthenticateHeader,
} from '../lib/mcp/oauth.ts';
import { GET as getProtectedResourceMetadata } from '../app/.well-known/oauth-protected-resource/route.ts';

const ISSUER = 'https://project.supabase.co/auth/v1';
const AUDIENCE = 'authenticated';
const RESOURCE = 'https://app.example.com/api/mcp';
const KID = 'test-oauth-key';

type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
type Keys = { privateKey: PrivateKey; jwks: ReturnType<typeof createLocalJWKSet> };

async function makeKeys(): Promise<Keys> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = (await exportJWK(publicKey)) as JWK;
  const jwks = createLocalJWKSet({
    keys: [{ ...jwk, kid: KID, alg: 'RS256', use: 'sig' }],
  });
  return { privateKey, jwks };
}

function configWith(
  keys: Keys,
  options: { resource?: string | null; resolveRole?: McpAuthConfig['resolveRole'] } = {},
): McpAuthConfig {
  return {
    issuer: ISSUER,
    audience: AUDIENCE,
    resource: options.resource === undefined ? RESOURCE : options.resource,
    jwks: keys.jwks,
    resolveRole:
      options.resolveRole ??
      (async (userId) => (userId === 'admin-user' ? 'admin' : 'operator')),
  };
}

async function signToken(
  privateKey: PrivateKey,
  options: {
    sub?: string;
    audience?: string | string[];
    clientId?: string;
    scope?: string;
    extra?: Record<string, unknown>;
  } = {},
): Promise<string> {
  const payload: Record<string, unknown> = {
    role: 'authenticated',
    ...options.extra,
  };
  if (options.clientId !== undefined) payload.client_id = options.clientId;
  if (options.scope !== undefined) payload.scope = options.scope;
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', kid: KID })
    .setSubject(options.sub ?? 'user-1')
    .setIssuer(ISSUER)
    .setAudience(options.audience ?? AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
}

function bearerRequest(token?: string): Request {
  const headers = new Headers();
  if (token !== undefined) headers.set('authorization', `Bearer ${token}`);
  return new Request(`${RESOURCE}`, { method: 'POST', headers });
}

async function withEnv<T>(
  values: Record<string, string | undefined>,
  run: () => Promise<T> | T,
): Promise<T> {
  const previous: Record<string, string | undefined> = {};
  for (const key of Object.keys(values)) previous[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('OAuth: aceita token com client_id, resource canônico em aud e escopos permitidos', async () => {
  const keys = await makeKeys();
  let resolved: { userId: string; token: string } | null = null;
  const token = await signToken(keys.privateKey, {
    sub: 'admin-user',
    audience: [AUDIENCE, RESOURCE],
    clientId: 'client-123',
    scope: 'openid profile email offline_access',
  });

  const result = await authenticateMcpRequest(
    bearerRequest(token),
    configWith(keys, {
      resolveRole: async (userId, receivedToken) => {
        resolved = { userId, token: receivedToken };
        return 'admin';
      },
    }),
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.authInfo.extra?.userId, 'admin-user');
  assert.equal(result.authInfo.extra?.role, 'admin');
  assert.equal(result.authInfo.extra?.oauthClientId, 'client-123');
  assert.deepEqual(result.authInfo.scopes, ['admin']);
  assert.deepEqual(resolved, { userId: 'admin-user', token });
});

test('OAuth: recusa token com client_id sem o resource canônico em aud (ex.: DCR sem allowlist)', async () => {
  const keys = await makeKeys();
  let resolveCalls = 0;
  const resolveRole: McpAuthConfig['resolveRole'] = async () => {
    resolveCalls += 1;
    return 'admin';
  };

  for (const audience of [AUDIENCE, [AUDIENCE], ['authenticated', 'https://other.example/mcp']]) {
    const token = await signToken(keys.privateKey, {
      sub: 'admin-user',
      audience,
      clientId: 'dcr-client',
      scope: 'openid profile email offline_access',
    });
    const result = await authenticateMcpRequest(
      bearerRequest(token),
      configWith(keys, { resolveRole }),
    );
    assert.deepEqual(result, { ok: false, status: 401 });
  }

  // `aud` de outro resource, mesmo com o usuário admin, não pode autenticar.
  const wrongResource = await signToken(keys.privateKey, {
    sub: 'admin-user',
    audience: [AUDIENCE, 'https://evil.example/api/mcp'],
    clientId: 'client-123',
    scope: 'openid profile email offline_access',
  });
  assert.deepEqual(
    await authenticateMcpRequest(
      bearerRequest(wrongResource),
      configWith(keys, { resolveRole }),
    ),
    { ok: false, status: 401 },
  );
  assert.equal(resolveCalls, 0);
});

test('OAuth: recusa escopos ausentes ou fora da lista permitida', async () => {
  const keys = await makeKeys();

  for (const scope of [undefined, '', '   ', 'openid evil', 'openid profile http://evil']) {
    const token = await signToken(keys.privateKey, {
      sub: 'admin-user',
      audience: [AUDIENCE, RESOURCE],
      clientId: 'client-123',
      scope,
    });
    const result = await authenticateMcpRequest(bearerRequest(token), configWith(keys));
    assert.deepEqual(result, { ok: false, status: 401 });
  }

  const allowed = await signToken(keys.privateKey, {
    sub: 'admin-user',
    audience: [AUDIENCE, RESOURCE],
    clientId: 'client-123',
    scope: 'openid profile email offline_access',
  });
  const result = await authenticateMcpRequest(bearerRequest(allowed), configWith(keys));
  assert.equal(result.ok, true);
});

test('OAuth: sem resource configurado, token com client_id é recusado (falha fechada)', async () => {
  const keys = await makeKeys();
  const token = await signToken(keys.privateKey, {
    sub: 'admin-user',
    audience: [AUDIENCE, RESOURCE],
    clientId: 'client-123',
    scope: 'openid profile email offline_access',
  });

  for (const resource of [null, undefined]) {
    const config: McpAuthConfig = {
      ...configWith(keys),
      resource,
    };
    assert.deepEqual(await authenticateMcpRequest(bearerRequest(token), config), {
      ok: false,
      status: 401,
    });
  }
});

test('legado: token de sessão sem client_id continua aceito e não exige resource em aud', async () => {
  const keys = await makeKeys();
  const stringAud = await signToken(keys.privateKey, {
    sub: 'admin-user',
    audience: AUDIENCE,
  });
  const arrayAud = await signToken(keys.privateKey, {
    sub: 'user-1',
    audience: [AUDIENCE],
  });

  for (const token of [stringAud, arrayAud]) {
    const result = await authenticateMcpRequest(bearerRequest(token), configWith(keys));
    assert.equal(result.ok, true);
    if (!result.ok) continue;
    assert.equal(result.authInfo.extra?.oauthClientId, undefined);
    assert.equal(typeof result.authInfo.extra?.role, 'string');
  }
});

test('PRM: metadados seguem resource canônico, AS do Supabase e cache no-store', async () => {
  await withEnv(
    {
      NODE_ENV: 'production',
      MCP_RESOURCE_URL: 'https://app.example.com/api/mcp/',
      NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co/',
    },
    async () => {
      assert.equal(getMcpResourceUrl(), RESOURCE);
      assert.equal(getMcpAuthorizationServer(), ISSUER);
      assert.deepEqual(buildProtectedResourceMetadata(), {
        resource: RESOURCE,
        authorization_servers: [ISSUER],
        scopes_supported: ['openid', 'profile', 'email', 'offline_access'],
        bearer_methods_supported: ['header'],
      });
      assert.equal(
        protectedResourceMetadataUrl(),
        'https://app.example.com/.well-known/oauth-protected-resource',
      );
      assert.equal(
        wwwAuthenticateHeader(),
        'Bearer realm="mcp", resource_metadata="https://app.example.com/.well-known/oauth-protected-resource"',
      );

      const response = await getProtectedResourceMetadata();
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.deepEqual(await response.json(), buildProtectedResourceMetadata());
    },
  );
});

test('PRM: configuração ausente ou HTTP em produção falha fechado (503)', async () => {
  await withEnv(
    {
      NODE_ENV: 'production',
      MCP_RESOURCE_URL: 'http://app.example.com/api/mcp',
      NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co',
    },
    async () => {
      assert.equal(getMcpResourceUrl(), null);
      assert.equal(getMcpAuthorizationServer(), ISSUER);
      assert.equal(buildProtectedResourceMetadata(), null);
      assert.equal(protectedResourceMetadataUrl(), null);
      assert.equal(wwwAuthenticateHeader(), 'Bearer realm="mcp"');
      const response = await getProtectedResourceMetadata();
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    },
  );

  await withEnv(
    {
      NODE_ENV: 'development',
      MCP_RESOURCE_URL: 'http://127.0.0.1:3000/api/mcp',
      NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
    },
    () => {
      assert.equal(getMcpResourceUrl(), 'http://127.0.0.1:3000/api/mcp');
      assert.equal(getMcpAuthorizationServer(), 'http://127.0.0.1:54321/auth/v1');
    },
  );

  await withEnv(
    {
      NODE_ENV: 'development',
      MCP_RESOURCE_URL: undefined,
      NEXT_PUBLIC_SUPABASE_URL: undefined,
    },
    () => {
      assert.equal(getMcpResourceUrl(), null);
      assert.equal(getMcpAuthorizationServer(), null);
    },
  );
});

test('PRM: MCP_RESOURCE_URL fora de /api/mcp ou com query/credenciais é inválida', async () => {
  await withEnv(
    {
      NODE_ENV: 'production',
      NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co',
    },
    () => {
      for (const value of [
        'https://app.example.com/',
        'https://app.example.com/api/other',
        'https://app.example.com/api/mcp?x=1',
        'https://app.example.com/api/mcp#frag',
        'https://user:pass@app.example.com/api/mcp',
        'not-a-url',
      ]) {
        process.env.MCP_RESOURCE_URL = value;
        assert.equal(getMcpResourceUrl(), null, value);
        assert.equal(buildProtectedResourceMetadata(), null, value);
      }
    },
  );
});

function configWithAccess(
  keys: Keys,
  resolveAccess: McpAuthConfig['resolveAccess'],
  resource: string | null = RESOURCE,
): McpAuthConfig {
  return {
    issuer: ISSUER,
    audience: AUDIENCE,
    resource,
    jwks: keys.jwks,
    resolveAccess,
  };
}

function accessFor(role: ResolvedAccess['role'], permissions: readonly Permission[]): ResolvedAccess {
  return { userId: 'user-1', role, permissions, mustChangePassword: false };
}

test('OAuth + resolveAccess: token com client_id, aud correta e scopes permitidos preserva permissões dinâmicas', async () => {
  const keys = await makeKeys();
  const token = await signToken(keys.privateKey, {
    sub: 'user-1',
    audience: [AUDIENCE, RESOURCE],
    clientId: 'client-123',
    scope: 'openid profile email offline_access',
  });
  let received: { userId: string; token: string } | null = null;
  const result = await authenticateMcpRequest(
    bearerRequest(token),
    configWithAccess(keys, async (userId, receivedToken) => {
      received = { userId, token: receivedToken };
      return accessFor('operator', ['dashboard.view', 'reservations.view']);
    }),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(received, { userId: 'user-1', token });
  assert.equal(result.authInfo.extra?.oauthClientId, 'client-123');
  const principal = principalFromAuthInfo(result.authInfo);
  assert.equal(principal.role, 'operator');
  assert.deepEqual([...principal.permissions], ['dashboard.view', 'reservations.view']);
});

test('OAuth + resolveAccess: JWT sem client_id (sessão normal) continua aceito', async () => {
  const keys = await makeKeys();
  const token = await signToken(keys.privateKey, { sub: 'user-1', audience: AUDIENCE });
  for (const resource of [RESOURCE, null]) {
    const result = await authenticateMcpRequest(
      bearerRequest(token),
      configWithAccess(keys, async () => accessFor('operator', ['reservations.view']), resource),
    );
    assert.equal(result.ok, true);
    if (!result.ok) continue;
    assert.equal(result.authInfo.extra?.oauthClientId, undefined);
    assert.deepEqual([...principalFromAuthInfo(result.authInfo).permissions], ['reservations.view']);
  }
});

test('OAuth + resolveAccess: token expirado, issuer/audience errados falham fechado sem consultar o banco', async () => {
  const keys = await makeKeys();
  let calls = 0;
  const resolveAccess = async (): Promise<ResolvedAccess> => {
    calls += 1;
    return accessFor('owner', ALL_PERMISSIONS);
  };
  const config = configWithAccess(keys, resolveAccess);

  const expired = await new SignJWT({ role: 'authenticated' })
    .setProtectedHeader({ alg: 'RS256', kid: KID })
    .setSubject('user-1')
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(Math.floor(Date.now() / 1000) - 600)
    .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
    .sign(keys.privateKey);
  const wrongIssuer = await new SignJWT({ role: 'authenticated' })
    .setProtectedHeader({ alg: 'RS256', kid: KID })
    .setSubject('user-1')
    .setIssuer('https://evil.example/auth/v1')
    .setAudience(AUDIENCE)
    .setExpirationTime('5m')
    .sign(keys.privateKey);
  const wrongAudience = await new SignJWT({ role: 'authenticated' })
    .setProtectedHeader({ alg: 'RS256', kid: KID })
    .setSubject('user-1')
    .setIssuer(ISSUER)
    .setAudience('other')
    .setExpirationTime('5m')
    .sign(keys.privateKey);

  for (const token of [expired, wrongIssuer, wrongAudience]) {
    assert.deepEqual(await authenticateMcpRequest(bearerRequest(token), config), {
      ok: false,
      status: 401,
    });
  }
  assert.equal(calls, 0);
});

test('OAuth + resolveAccess: token OAuth sem resource canônico, scopes inválidos ou sem MCP_RESOURCE_URL é recusado', async () => {
  const keys = await makeKeys();
  let calls = 0;
  const resolveAccess = async (): Promise<ResolvedAccess> => {
    calls += 1;
    return accessFor('owner', ALL_PERMISSIONS);
  };

  const cases: Array<{ audience: string | string[]; scope: string | undefined; resource: string | null }> = [
    { audience: AUDIENCE, scope: 'openid', resource: RESOURCE },
    { audience: [AUDIENCE, 'https://other.example/api/mcp'], scope: 'openid', resource: RESOURCE },
    { audience: [AUDIENCE, RESOURCE], scope: 'openid evil', resource: RESOURCE },
    { audience: [AUDIENCE, RESOURCE], scope: undefined, resource: RESOURCE },
    { audience: [AUDIENCE, RESOURCE], scope: 'openid', resource: null },
  ];
  for (const item of cases) {
    const token = await signToken(keys.privateKey, {
      sub: 'user-1',
      audience: item.audience,
      clientId: 'client-123',
      scope: item.scope,
    });
    const result = await authenticateMcpRequest(
      bearerRequest(token),
      configWithAccess(keys, resolveAccess, item.resource),
    );
    assert.deepEqual(result, { ok: false, status: 401 });
  }
  assert.equal(calls, 0);
});

test('resolveAccess: owner, admin, eventos, operator e usuário sem fila explícita recebem permissões do banco', async () => {
  const keys = await makeKeys();
  const token = await signToken(keys.privateKey, { sub: 'user-1' });

  const scenarios: Array<{ name: string; access: ResolvedAccess; check: (p: readonly Permission[]) => void }> = [
    {
      name: 'owner',
      access: accessFor('owner', ALL_PERMISSIONS),
      check: (p) => {
        assert.equal(p.length, ALL_PERMISSIONS.length);
        assert.ok(p.includes('users.manage_owner'));
      },
    },
    {
      name: 'admin',
      access: accessFor('admin', ['dashboard.view', 'users.manage', 'users.manage_owner']),
      check: (p) => {
        assert.equal(p.includes('users.manage'), true);
        assert.equal(p.includes('users.manage_owner'), false);
        assert.equal(p.includes('analytics.view'), false);
        assert.equal(p.includes('dashboard.view'), true);
      },
    },
    {
      name: 'eventos',
      access: accessFor('eventos', ['dashboard.view', 'tables.view', 'tables.manage', 'users.manage']),
      check: (p) => {
        assert.equal(p.includes('tables.manage'), true);
        assert.equal(p.includes('tables.view'), true);
        assert.equal(p.includes('users.manage'), false);
        assert.equal(p.includes('analytics.view'), false);
      },
    },
    {
      name: 'operator',
      access: accessFor('operator', ['dashboard.view', 'reservations.view']),
      check: (p) => {
        assert.deepEqual([...p], ['dashboard.view', 'reservations.view']);
      },
    },
    {
      name: 'sem fila explícita (RPC devolve operator ativo)',
      access: accessFor('operator', ['dashboard.view', 'reservations.view', 'events.view']),
      check: (p) => {
        assert.equal(p.includes('events.view'), true);
        assert.equal(p.includes('tables.manage'), false);
      },
    },
  ];

  for (const scenario of scenarios) {
    const result = await authenticateMcpRequest(
      bearerRequest(token),
      configWithAccess(keys, async () => scenario.access),
    );
    assert.equal(result.ok, true, scenario.name);
    if (!result.ok) continue;
    assert.equal(result.authInfo.extra?.role, scenario.access.role, scenario.name);
    scenario.check(principalFromAuthInfo(result.authInfo).permissions);
  }
});

test('resolveAccess: usuário desativado, banido, com senha temporária, erro do RPC ou userId divergente é recusado', async () => {
  const keys = await makeKeys();
  const token = await signToken(keys.privateKey, { sub: 'user-1' });

  const invalid: Array<{ name: string; resolveAccess: McpAuthConfig['resolveAccess'] }> = [
    { name: 'desativado (RPC retorna null)', resolveAccess: async () => null },
    { name: 'banido (RPC retorna null)', resolveAccess: async () => null },
    {
      name: 'senha temporária',
      resolveAccess: async () => ({
        userId: 'user-1',
        role: 'owner',
        permissions: ALL_PERMISSIONS,
        mustChangePassword: true,
      }),
    },
    {
      name: 'erro do RPC (lança)',
      resolveAccess: async () => {
        throw new Error('RPC get_my_access indisponível');
      },
    },
    {
      name: 'userId divergente do sub',
      resolveAccess: async () => ({
        userId: 'outro-usuario',
        role: 'owner',
        permissions: ALL_PERMISSIONS,
        mustChangePassword: false,
      }),
    },
  ];

  for (const item of invalid) {
    assert.deepEqual(
      await authenticateMcpRequest(bearerRequest(token), configWithAccess(keys, item.resolveAccess)),
      { ok: false, status: 401 },
      item.name,
    );
  }
});

test('principal: permissões dinâmicas só valem no AuthInfo confiável; AuthInfo plano usa a matriz estática', async () => {
  const keys = await makeKeys();
  const token = await signToken(keys.privateKey, { sub: 'user-1' });
  const result = await authenticateMcpRequest(
    bearerRequest(token),
    configWithAccess(keys, async () => accessFor('operator', ['dashboard.view'])),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const trusted = principalFromAuthInfo(result.authInfo);
  assert.deepEqual([...trusted.permissions], ['dashboard.view']);

  // Cópia plana com as mesmas claims não é confiável: perde o recorte dinâmico
  // e recebe apenas a matriz padrão do papel, nunca permissões extras.
  const untrusted = principalFromAuthInfo({
    ...result.authInfo,
    extra: {
      ...result.authInfo.extra,
      role: 'operator',
      permissions: ['analytics.view', 'users.manage_owner'],
    },
  } as never);
  assert.equal(untrusted.permissions.includes('analytics.view'), false);
  assert.equal(untrusted.permissions.includes('users.manage_owner'), false);
  assert.equal(untrusted.permissions.includes('reservations.view'), true);
});

