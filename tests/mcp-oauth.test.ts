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
  type McpAuthConfig,
} from '../lib/mcp/auth.ts';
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
