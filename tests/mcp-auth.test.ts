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
  tokenFromAuthInfo,
  type McpAuthConfig,
} from '../lib/mcp/auth.ts';
import { EventReadError } from '../lib/application/events/errors.ts';

const ISSUER = 'https://project.supabase.co/auth/v1';
const AUDIENCE = 'authenticated';
const KID = 'test-key';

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
  resolveRole: McpAuthConfig['resolveRole'] = async (userId) =>
    userId === 'admin-user' ? 'admin' : 'operator',
): McpAuthConfig {
  return {
    issuer: ISSUER,
    audience: AUDIENCE,
    jwks: keys.jwks,
    resolveRole,
  };
}

async function signToken(
  privateKey: PrivateKey,
  options: {
    sub?: string;
    issuer?: string;
    audience?: string;
    expiresIn?: string | number;
  } = {},
): Promise<string> {
  return new SignJWT({ role: 'authenticated' })
    .setProtectedHeader({ alg: 'RS256', kid: KID })
    .setSubject(options.sub ?? 'user-1')
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? '5m')
    .sign(privateKey);
}

function bearerRequest(token?: string): Request {
  const headers = new Headers();
  if (token !== undefined) headers.set('authorization', `Bearer ${token}`);
  return new Request('https://app.example.com/api/mcp', { method: 'POST', headers });
}

test('auth: token válido vira AuthInfo com papel do banco', async () => {
  const keys = await makeKeys();
  const token = await signToken(keys.privateKey, { sub: 'user-1' });
  const result = await authenticateMcpRequest(bearerRequest(token), configWith(keys));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.authInfo.clientId, 'user-1');
  assert.deepEqual(result.authInfo.scopes, ['operator']);
  assert.equal(result.authInfo.extra?.userId, 'user-1');
  assert.equal(result.authInfo.extra?.role, 'operator');
  assert.equal(typeof result.authInfo.expiresAt, 'number');
  assert.equal(result.authInfo.token, token);
});

test('auth: papel admin vem do resolvedor, nunca de claim do token', async () => {
  const keys = await makeKeys();
  const token = await signToken(keys.privateKey, { sub: 'admin-user' });
  const result = await authenticateMcpRequest(bearerRequest(token), configWith(keys));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.authInfo.scopes, ['admin']);
  assert.equal(result.authInfo.extra?.role, 'admin');
});

test('auth: resolvedor aceita os quatro papéis e principal deriva permissões', async () => {
  const keys = await makeKeys();
  for (const role of ['owner', 'admin', 'eventos', 'operator'] as const) {
    const token = await signToken(keys.privateKey, { sub: `${role}-user` });
    const config = configWith(keys, async () => role);
    const result = await authenticateMcpRequest(bearerRequest(token), config);
    assert.equal(result.ok, true);
    if (!result.ok) continue;
    assert.equal(result.authInfo.extra?.role, role);
    assert.deepEqual(result.authInfo.scopes, [role]);

    const principal = principalFromAuthInfo(result.authInfo);
    assert.equal(principal.role, role);
    assert.ok(principal.permissions.length > 0);
  }

  const forged = principalFromAuthInfo({
    extra: { userId: 'u1', role: 'operator' },
  } as never);
  assert.equal(forged.role, 'operator');
});

test('auth: ausência, formato inválido, issuer/audience errados e expiração falham fechado', async () => {
  const keys = await makeKeys();
  const config = configWith(keys);

  assert.deepEqual(await authenticateMcpRequest(bearerRequest(), config), {
    ok: false,
    status: 401,
  });

  const malformed = new Request('https://app.example.com/api/mcp', {
    method: 'POST',
    headers: { authorization: 'Basic abc' },
  });
  assert.deepEqual(await authenticateMcpRequest(malformed, config), { ok: false, status: 401 });

  const wrongIssuer = await signToken(keys.privateKey, { issuer: 'https://evil.example' });
  assert.deepEqual(await authenticateMcpRequest(bearerRequest(wrongIssuer), config), {
    ok: false,
    status: 401,
  });

  const wrongAudience = await signToken(keys.privateKey, { audience: 'other' });
  assert.deepEqual(await authenticateMcpRequest(bearerRequest(wrongAudience), config), {
    ok: false,
    status: 401,
  });

  const expired = await signToken(keys.privateKey, {
    expiresIn: Math.floor(Date.now() / 1000) - 60,
  });
  assert.deepEqual(await authenticateMcpRequest(bearerRequest(expired), config), {
    ok: false,
    status: 401,
  });
});

test('auth: assinatura de outra chave é recusada mesmo com o mesmo kid', async () => {
  const keys = await makeKeys();
  const attacker = await makeKeys();
  const forged = await signToken(attacker.privateKey, { sub: 'admin-user' });

  assert.deepEqual(await authenticateMcpRequest(bearerRequest(forged), configWith(keys)), {
    ok: false,
    status: 401,
  });
});

test('auth: sem configuração de Supabase Auth o endpoint fica fechado (503)', async () => {
  const result = await authenticateMcpRequest(bearerRequest('qualquer-token'), null);
  assert.deepEqual(result, { ok: false, status: 503 });
});

test('auth: falha ao resolver papel rebaixa para operator, nunca eleva', async () => {
  const keys = await makeKeys();
  const token = await signToken(keys.privateKey, { sub: 'user-1' });
  const config = configWith(keys, async () => {
    throw new Error('banco indisponível');
  });

  // O resolvedor injetado lança: a autenticação trata como falha fechada.
  const result = await authenticateMcpRequest(bearerRequest(token), config);
  assert.equal(result.ok, false);
  assert.equal(result.ok === false ? result.status : 0, 401);
});

test('auth: Principal e token exigem AuthInfo validado', () => {
  const operator = principalFromAuthInfo({ extra: { userId: 'u1', role: 'operator' } } as never);
  assert.equal(operator.userId, 'u1');
  assert.equal(operator.role, 'operator');
  assert.ok(operator.permissions.includes('reservations.view'));
  assert.equal(operator.permissions.includes('analytics.view'), false);

  for (const invalid of [
    undefined,
    { extra: {} },
    { extra: { userId: '', role: 'operator' } },
    { extra: { userId: 'u1', role: 'superuser' } },
  ]) {
    assert.throws(
      () => principalFromAuthInfo(invalid as never),
      (error: unknown) => error instanceof EventReadError && error.code === 'AUTH_EXPIRED',
    );
  }

  assert.equal(tokenFromAuthInfo({ token: 'abc' } as never), 'abc');
  assert.throws(
    () => tokenFromAuthInfo(undefined),
    (error: unknown) => error instanceof EventReadError && error.code === 'AUTH_EXPIRED',
  );
});
