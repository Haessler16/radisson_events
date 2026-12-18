#!/usr/bin/env node
/**
 * PoC Ficha 07 — flujo OAuth 2.1 real contra Supabase local.
 *
 * Requiere variables de entorno (nunca hardcodear secretos):
 *   POC_SUPABASE_URL, POC_PUBLISHABLE_KEY, POC_EMAIL, POC_PASSWORD,
 *   POC_RESOURCE, opcionalmente POC_REDIRECT_URI, POC_CLIENT_ID,
 *   POC_REQUEST_RESOURCE, POC_TOKENS_OUT, POC_REVOKE=1.
 *
 * - Sin POC_CLIENT_ID: registra un cliente público por DCR.
 * - Con POC_CLIENT_ID: usa un cliente pre-registrado (público, PKCE).
 * - Imprime solo un resumen sin tokens ni datos sensibles.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import {
  createRemoteJWKSet,
  decodeProtectedHeader,
  jwtVerify,
} from 'jose';

const BASE = process.env.POC_SUPABASE_URL ?? 'http://127.0.0.1:54321';
const PUBLISHABLE = process.env.POC_PUBLISHABLE_KEY;
const EMAIL = process.env.POC_EMAIL;
const PASSWORD = process.env.POC_PASSWORD;
const RESOURCE = process.env.POC_RESOURCE ?? 'http://127.0.0.1:3000/api/mcp';
const REQUESTED_RESOURCE = process.env.POC_REQUEST_RESOURCE ?? RESOURCE;
const REDIRECT = process.env.POC_REDIRECT_URI ?? 'http://127.0.0.1:3999/callback';
const FIXED_CLIENT_ID = process.env.POC_CLIENT_ID;
const TOKENS_OUT = process.env.POC_TOKENS_OUT;
const REVOKE = process.env.POC_REVOKE === '1';

if (!PUBLISHABLE || !EMAIL || !PASSWORD) {
  throw new Error('POC_PUBLISHABLE_KEY, POC_EMAIL y POC_PASSWORD son obligatorios');
}

const log = {};
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const verifier = b64url(crypto.randomBytes(32));
const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
const state = b64url(crypto.randomBytes(16));

async function registerClient() {
  const res = await fetch(`${BASE}/auth/v1/oauth/clients/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Radisson PoC Client',
      redirect_uris: [REDIRECT],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'openid profile email offline_access',
    }),
  });
  if (!res.ok) throw new Error(`DCR ${res.status}: ${await res.text()}`);
  const body = await res.json();
  log.registration = {
    mode: 'dcr',
    status: res.status,
    client_id: body.client_id,
    client_type: body.client_type,
    registration_type: body.registration_type,
    redirect_uris: body.redirect_uris,
    token_endpoint_auth_method: body.token_endpoint_auth_method,
  };
  return body.client_id;
}

const clientId = FIXED_CLIENT_ID || (await registerClient());
if (FIXED_CLIENT_ID) {
  log.registration = { mode: 'pre_registered', client_id: clientId };
}

// Autorização (simula ChatGPT enviando resource, PKCE S256 e state).
const authUrl = new URL(`${BASE}/auth/v1/oauth/authorize`);
for (const [k, v] of Object.entries({
  response_type: 'code',
  client_id: clientId,
  redirect_uri: REDIRECT,
  scope: 'openid profile email offline_access',
  state,
  code_challenge: challenge,
  code_challenge_method: 'S256',
  resource: REQUESTED_RESOURCE,
})) authUrl.searchParams.set(k, v);
const authRes = await fetch(authUrl, { redirect: 'manual' });
const consentLoc = authRes.headers.get('location') ?? '';
const authorizationId = new URL(consentLoc, BASE).searchParams.get('authorization_id');
log.authorize = {
  status: authRes.status,
  redirected_to_consent: !!authorizationId,
  requested_resource: REQUESTED_RESOURCE,
};
if (!authorizationId) throw new Error('autorización sin authorization_id');

// Sesión Supabase existente del usuario (simula la sesión de la pantalla de consentimiento).
const loginRes = await fetch(`${BASE}/auth/v1/token?grant_type=password`, {
  method: 'POST',
  headers: { apikey: PUBLISHABLE, 'content-type': 'application/json' },
  body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
});
if (!loginRes.ok) throw new Error(`login ${loginRes.status}: ${await loginRes.text()}`);
const session = await loginRes.json();
const userToken = session.access_token;
const userJwt = await jwtVerify(
  userToken,
  createRemoteJWKSet(new URL(`${BASE}/auth/v1/.well-known/jwks.json`)),
  { issuer: `${BASE}/auth/v1` },
);
log.session_token = {
  aud: userJwt.payload.aud,
  has_client_id: typeof userJwt.payload.client_id === 'string',
  role: userJwt.payload.role,
};

// Detalle de consentimiento.
const detailsRes = await fetch(`${BASE}/auth/v1/oauth/authorizations/${authorizationId}`, {
  headers: { apikey: PUBLISHABLE, Authorization: `Bearer ${userToken}` },
});
const details = await detailsRes.json();
log.consent_details = {
  status: detailsRes.status,
  keys: Object.keys(details),
  client: details.client,
  scope: details.scope,
  resource_present: Object.prototype.hasOwnProperty.call(details, 'resource'),
  resource: details.resource ?? null,
  already_authorized: !!details.redirect_url,
};

let callback = null;
if (details.redirect_url) {
  // Consentimiento previo vigente: Supabase redirige directamente.
  callback = new URL(details.redirect_url);
  log.consent = { status: detailsRes.status, reused_existing_grant: true };
} else {
  // Aprobar consentimiento.
  const consentRes = await fetch(
    `${BASE}/auth/v1/oauth/authorizations/${authorizationId}/consent`,
    {
      method: 'POST',
      headers: {
        apikey: PUBLISHABLE,
        Authorization: `Bearer ${userToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ action: 'approve' }),
    },
  );
  const consent = await consentRes.json();
  callback = consent.redirect_url ? new URL(consent.redirect_url) : null;
  log.consent = {
    status: consentRes.status,
    reused_existing_grant: false,
  };
}
log.consent = {
  ...log.consent,
  state_matches: callback?.searchParams.get('state') === state,
  has_code: !!callback?.searchParams.get('code'),
  iss: callback?.searchParams.get('iss') ?? null,
  error: callback?.searchParams.get('error') ?? null,
};
const code = callback?.searchParams.get('code');
if (!code) throw new Error('consentimiento sin code');

// Grants del usuario.
const grantsRes = await fetch(`${BASE}/auth/v1/user/oauth/grants`, {
  headers: { apikey: PUBLISHABLE, Authorization: `Bearer ${userToken}` },
});
const grants = await grantsRes.json();
log.grants = {
  status: grantsRes.status,
  count: Array.isArray(grants) ? grants.length : null,
  scopes: Array.isArray(grants) ? grants[0]?.scopes : null,
};

// Intercambio de código + PKCE.
const tokenRes = await fetch(`${BASE}/auth/v1/oauth/token`, {
  method: 'POST',
  headers: { apikey: PUBLISHABLE, 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT,
    client_id: clientId,
    code_verifier: verifier,
  }),
});
const tokenBody = await tokenRes.json();
log.token_exchange = {
  status: tokenRes.status,
  error: tokenBody.error ?? null,
  token_type: tokenBody.token_type ?? null,
  expires_in: tokenBody.expires_in ?? null,
  has_refresh_token: !!tokenBody.refresh_token,
  has_id_token: !!tokenBody.id_token,
};
if (!tokenRes.ok) {
  log.token_exchange.error_description = tokenBody.error_description ?? null;
  console.log(JSON.stringify(log, null, 2));
  process.exit(2);
}

const jwks = createRemoteJWKSet(new URL(`${BASE}/auth/v1/.well-known/jwks.json`));
async function inspectToken(token) {
  const header = decodeProtectedHeader(token);
  const { payload } = await jwtVerify(token, jwks, {
    issuer: `${BASE}/auth/v1`,
    clockTolerance: 5,
  });
  return {
    header: { alg: header.alg, typ: header.typ },
    claims: {
      iss: payload.iss,
      sub: payload.sub,
      aud: payload.aud,
      role: payload.role,
      client_id: payload.client_id ?? null,
      scope: payload.scope ?? null,
      exp: payload.exp,
      iat: payload.iat,
      session_id: payload.session_id,
      amr: payload.amr,
    },
  };
}
log.access_token = await inspectToken(tokenBody.access_token);
if (tokenBody.id_token) {
  const id = await jwtVerify(tokenBody.id_token, jwks, { issuer: `${BASE}/auth/v1` });
  log.id_token = {
    aud: id.payload.aud,
    sub: id.payload.sub,
    client_id: id.payload.client_id,
  };
}

// Refresh.
const refreshRes = await fetch(`${BASE}/auth/v1/oauth/token`, {
  method: 'POST',
  headers: { apikey: PUBLISHABLE, 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: tokenBody.refresh_token,
    client_id: clientId,
  }),
});
const refreshBody = await refreshRes.json();
log.refresh = {
  status: refreshRes.status,
  error: refreshBody.error ?? null,
  has_new_refresh_token:
    !!refreshBody.refresh_token && refreshBody.refresh_token !== tokenBody.refresh_token,
};
let refreshedAccess = tokenBody.access_token;
if (refreshRes.ok) {
  refreshedAccess = refreshBody.access_token;
  log.refreshed_access_token = await inspectToken(refreshBody.access_token);
}

const tokensToSave = {
  client_id: clientId,
  access_token: tokenBody.access_token,
  refreshed_access_token: refreshedAccess,
  refresh_token: refreshBody.refresh_token ?? tokenBody.refresh_token,
  user_access_token: userToken,
};
if (TOKENS_OUT) {
  fs.writeFileSync(TOKENS_OUT, JSON.stringify(tokensToSave), { mode: 0o600 });
}

if (REVOKE) {
  const revokeRes = await fetch(
    `${BASE}/auth/v1/user/oauth/grants?client_id=${encodeURIComponent(clientId)}`,
    { method: 'DELETE', headers: { apikey: PUBLISHABLE, Authorization: `Bearer ${userToken}` } },
  );
  log.revoke = { status: revokeRes.status };
  const afterRes = await fetch(`${BASE}/auth/v1/oauth/token`, {
    method: 'POST',
    headers: { apikey: PUBLISHABLE, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tokensToSave.refresh_token,
      client_id: clientId,
    }),
  });
  const after = await afterRes.json();
  log.refresh_after_revoke = {
    status: afterRes.status,
    error: after.error ?? null,
  };
  const afterVerify = await jwtVerify(refreshedAccess, jwks, {
    issuer: `${BASE}/auth/v1`,
    clockTolerance: 5,
  });
  log.access_token_after_revoke = {
    still_valid_until_exp: true,
    seconds_left: Math.max(0, Number(afterVerify.payload.exp) - Math.floor(Date.now() / 1000)),
  };
}

console.log(JSON.stringify(log, null, 2));
