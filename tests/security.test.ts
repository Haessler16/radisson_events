import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as XLSX from 'xlsx';
import {
  assertTrustedOrigin,
  csrfTokenForSession,
  isAllowedOrigin,
  verifyCsrfToken,
} from '../lib/security/csrf.ts';
import {
  getSessionSecret,
  validateSecurityConfig,
  normalizeOrigin,
} from '../lib/security/config.ts';
import {
  assertJsonContentType,
  readBodyWithLimit,
  hasControlCharacters,
} from '../lib/security/request.ts';
import {
  buildContentSecurityPolicy,
  staticSecurityHeaders,
} from '../lib/security/headers.ts';
import {
  escapeCsvCell,
  neutralizeSpreadsheetFormula,
  safeDownloadFileName,
} from '../lib/security/sanitize.ts';
import { authorizationFailure, resolveActor } from '../lib/api.ts';
import {
  createReservationSchema,
  importCommitSchema,
  paymentSchema,
  reservationStateSchema,
} from '../lib/validation.ts';
import { consumeRateLimit } from '../lib/security/rate-limit.ts';
import { parseImportSheet, buildExistingImportIndex } from '../lib/import/parse.ts';
import { JsonStore } from '../lib/store/json-store.ts';

const STRONG_SECRET = 'c0f4a9d8e2b7g1h6j3k5m8n2p4q7s9t1u3v5w7x9y2z4A6B8C0D2E4F6G8H0';

/** Executa um bloco com variáveis de ambiente temporárias. */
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

test('segredo de sessão: exige entropia real e rejeita valores previsíveis', async () => {
  await withEnv({ APP_SESSION_SECRET: undefined, NODE_ENV: 'development' }, () => {
    assert.throws(() => getSessionSecret(), /APP_SESSION_SECRET/);
  });
  await withEnv({ APP_SESSION_SECRET: 'radisson-session-demo' }, () => {
    // Curto demais (21 caracteres) e previsível: recusado.
    assert.throws(() => getSessionSecret(), /APP_SESSION_SECRET/);
  });
  await withEnv({ APP_SESSION_SECRET: 'radisson-session-demo-'.repeat(3) }, () => {
    assert.throws(() => getSessionSecret(), /previsível/);
  });
  await withEnv({ APP_SESSION_SECRET: 'a'.repeat(64) }, () => {
    assert.throws(() => getSessionSecret(), /previsível/);
  });
  await withEnv({ APP_SESSION_SECRET: STRONG_SECRET }, () => {
    assert.equal(getSessionSecret(), STRONG_SECRET);
  });
});

test('configuração: segredo público/chave de serviço exposta é bloqueante', async () => {
  await withEnv(
    {
      NODE_ENV: 'production',
      APP_SESSION_SECRET: STRONG_SECRET,
      APP_ALLOWED_ORIGINS: 'https://app.example.com',
      NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_example',
      NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY: 'service-role-value',
    },
    () => {
      const findings = validateSecurityConfig();
      const codes = findings.map((finding) => finding.code);
      assert.ok(codes.includes('public_secret_prefix'));
      assert.ok(codes.includes('service_role_public'));
      assert.ok(findings.some((finding) => finding.code === 'service_role_public' && finding.blocking));
    },
  );
});

test('allowlist de origem: compara exatamente e nega origens desconhecidas', async () => {
  await withEnv(
    {
      NODE_ENV: 'production',
      APP_ALLOWED_ORIGINS: 'https://app.example.com,https://admin.example.com',
    },
    async () => {
      assert.equal(normalizeOrigin('HTTPS://App.Example.com/'), 'https://app.example.com');
      assert.equal(isAllowedOrigin('https://app.example.com'), true);
      assert.equal(isAllowedOrigin('https://evil.example.com'), false);
      // Subdomínio não é aceito automaticamente.
      assert.equal(isAllowedOrigin('https://sub.app.example.com'), false);
      // Localhost nunca é aceito em produção.
      assert.equal(isAllowedOrigin('http://localhost:3000'), false);

      assertTrustedOrigin(
        new Request('https://app.example.com/api/state', {
          method: 'POST',
          headers: { origin: 'https://app.example.com' },
        }),
      );

      assert.throws(
        () =>
          assertTrustedOrigin(
            new Request('https://app.example.com/api/state', {
              method: 'POST',
              headers: { origin: 'https://evil.example.com' },
            }),
          ),
        /Origem/,
      );

      // Produção sem Origin não é aceita (falha fechada).
      assert.throws(
        () =>
          assertTrustedOrigin(
            new Request('https://app.example.com/api/state', { method: 'POST' }),
          ),
        /Origem/,
      );

      // Sec-Fetch-Site cross-site é recusado mesmo com Origin válido.
      assert.throws(
        () =>
          assertTrustedOrigin(
            new Request('https://app.example.com/api/state', {
              method: 'POST',
              headers: {
                origin: 'https://app.example.com',
                'sec-fetch-site': 'cross-site',
              },
            }),
          ),
        /Origem/,
      );

      // GET não é validado por origem (não deve modificar dados).
      assertTrustedOrigin(
        new Request('https://app.example.com/api/state', {
          method: 'GET',
          headers: { origin: 'https://evil.example.com' },
        }),
      );
    },
  );
});

test('desenvolvimento: localhost é permitido, sem liberar outros hosts', async () => {
  await withEnv({ NODE_ENV: 'development', APP_ALLOWED_ORIGINS: undefined }, () => {
    assert.equal(isAllowedOrigin('http://localhost:3000'), true);
    assert.equal(isAllowedOrigin('http://127.0.0.1:3001'), true);
    assert.equal(isAllowedOrigin('http://192.168.0.10:3000'), false);
    assert.equal(isAllowedOrigin('https://evil.example.com'), false);
  });
});

test('CSRF: token vinculado à sessão, double submit obrigatório', async () => {
  await withEnv({ APP_SESSION_SECRET: STRONG_SECRET, NODE_ENV: 'development' }, async () => {
    const token = await csrfTokenForSession('user-123');
    const otherToken = await csrfTokenForSession('user-456');
    assert.notEqual(token, otherToken);

    const valid = new Request('http://localhost:3000/api/reservations', {
      method: 'POST',
      headers: {
        cookie: `radisson_csrf=${encodeURIComponent(token)}`,
        'x-csrf-token': token,
      },
    });
    assert.equal(await verifyCsrfToken(valid, 'user-123'), true);
    // Token de outra sessão não serve.
    assert.equal(await verifyCsrfToken(valid, 'user-456'), false);

    const missingHeader = new Request('http://localhost:3000/api/reservations', {
      method: 'POST',
      headers: { cookie: `radisson_csrf=${encodeURIComponent(token)}` },
    });
    assert.equal(await verifyCsrfToken(missingHeader, 'user-123'), false);

    const mismatch = new Request('http://localhost:3000/api/reservations', {
      method: 'POST',
      headers: {
        cookie: `radisson_csrf=${encodeURIComponent(otherToken)}`,
        'x-csrf-token': token,
      },
    });
    assert.equal(await verifyCsrfToken(mismatch, 'user-123'), false);
  });
});

test('corpo da requisição: Content-Type estrito e limite de tamanho', async () => {
  const textRequest = new Request('http://localhost:3000/api/import', {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'x',
  });
  assert.throws(() => assertJsonContentType(textRequest), /application\/json/);

  const jsonRequest = new Request('http://localhost:3000/api/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ ok: true }),
  });
  assert.doesNotThrow(() => assertJsonContentType(jsonRequest));

  await assert.rejects(
    readBodyWithLimit(
      new Request('http://localhost:3000/api/import', {
        method: 'POST',
        body: 'x'.repeat(200),
      }),
      16,
    ),
    /muito grande/,
  );

  assert.equal(hasControlCharacters('nome\u0000malicioso'), true);
  assert.equal(hasControlCharacters('Nome Normal'), false);
});

test('validação: schemas estritos, limites e payloads maliciosos', () => {
  const base = {
    eventId: '11111111-1111-4111-8111-111111111111',
    employeeId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
    guestName: 'Hóspede Teste',
    phone: '',
    bookingCode: '',
    stay: false,
    adults: 2,
    children: 0,
    courtesy: 0,
    notes: '',
    initialPaymentCents: 0,
    paymentMethod: 'pix',
    paidAt: '2026-12-01',
    statusOverride: null,
    statusOverrideReason: null,
  };

  assert.equal(createReservationSchema.safeParse(base).success, true);

  // Campos desconhecidos (mass assignment) são recusados.
  assert.equal(
    createReservationSchema.safeParse({ ...base, totalCents: 1, employee_id: 'x' }).success,
    false,
  );

  // Caracteres de controle são recusados.
  assert.equal(
    createReservationSchema.safeParse({ ...base, guestName: 'Nome\u0000Injetado' }).success,
    false,
  );

  // Textos excessivos são recusados.
  assert.equal(
    createReservationSchema.safeParse({ ...base, notes: 'a'.repeat(2001) }).success,
    false,
  );

  // Payloads XSS são tratados como texto: não são rejeitados nem interpretados.
  const xss = createReservationSchema.safeParse({
    ...base,
    guestName: '<script>alert(1)</script>',
    notes: '<img src=x onerror=alert(1)>',
  });
  assert.equal(xss.success, true);
  if (xss.success) {
    assert.equal(typeof xss.data.guestName, 'string');
  }

  // Valores monetários negativos/fora de faixa.
  assert.equal(
    paymentSchema.safeParse({ amountCents: -100, method: 'pix', paidAt: '2026-12-01', note: '' })
      .success,
    false,
  );
  assert.equal(
    paymentSchema.safeParse({
      amountCents: 500,
      method: 'pix',
      paidAt: '2026-13-45',
      note: '',
    }).success,
    false,
  );

  // Estado administrativo arbitrário é recusado.
  assert.equal(
    reservationStateSchema.safeParse({ reason: 'motivo válido', statusOverride: 'Pago total' })
      .success,
    false,
  );

  // Importação exige idempotencyKey e limita linhas.
  const row = {
    rowNumber: 1,
    sheetName: 'Natal',
    guestName: 'Hóspede',
    phone: '',
    bookingCode: '',
    employeeName: '',
    stay: false,
    adults: 1,
    children: 0,
    courtesy: 0,
    totalCents: 1000,
    paidCents: null,
    legacyDueCents: null,
    notes: '',
    waitlist: false,
    flags: [],
  };
  const commitBase = {
    fileName: 'planilha.xlsx',
    eventId: '11111111-1111-4111-8111-111111111111',
    rows: [row],
    skippedRows: 0,
    reviewRows: 0,
    errors: [],
  };
  assert.equal(importCommitSchema.safeParse(commitBase).success, false);
  assert.equal(
    importCommitSchema.safeParse({
      ...commitBase,
      idempotencyKey: '99999999-9999-4999-8999-999999999999',
    }).success,
    true,
  );
});

test('atribuição: headers do cliente não definem identidade nem label', () => {
  const request = new Request('http://localhost:3000/api/reservations', {
    method: 'POST',
    headers: {
      'x-actor-id': 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
      'x-actor-label': 'Administrador%20Falso',
    },
  });
  const actor = resolveActor(request, {
    method: 'supabase',
    userId: 'user-real',
    sessionId: 'user-real',
    role: 'operator',
  });
  // Identidade vem da sessão.
  assert.equal(actor.userId, 'user-real');
  // Label do cliente é descartado (resolvido no banco).
  assert.equal(actor.label, '');
  // Id inválido não é aceito.
  const invalid = resolveActor(
    new Request('http://localhost:3000/api/reservations', {
      method: 'POST',
      headers: { 'x-actor-id': '../../etc/passwd' },
    }),
    null,
  );
  assert.equal(invalid.employeeId, null);
});

test('rate limiting: janela e limite são aplicados', async () => {
  const bucket = `test:${Date.now()}`;
  const rule = { bucket, limit: 2, windowSeconds: 60 };
  const first = await consumeRateLimit(rule, 'ip:1.2.3.4');
  const second = await consumeRateLimit(rule, 'ip:1.2.3.4');
  const third = await consumeRateLimit(rule, 'ip:1.2.3.4');
  assert.equal(first.allowed, true);
  assert.equal(second.allowed, true);
  assert.equal(third.allowed, false);
  assert.equal(third.remaining, 0);
  // Outro identificador tem sua própria cota.
  const other = await consumeRateLimit(rule, 'ip:5.6.7.8');
  assert.equal(other.allowed, true);
});

test('CSP e headers: política restritiva com nonce', async () => {
  await withEnv({ NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co' }, () => {
    const csp = buildContentSecurityPolicy('nonce-abc', { development: false });
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /base-uri 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /form-action 'self'/);
    assert.match(csp, /'nonce-nonce-abc'/);
    assert.match(csp, /connect-src 'self' https:\/\/example\.supabase\.co/);
    assert.doesNotMatch(csp, /'unsafe-eval'/);
    assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
    assert.match(csp, /upgrade-insecure-requests/);

    const devCsp = buildContentSecurityPolicy('n', { development: true });
    assert.match(devCsp, /'unsafe-eval'/);
    assert.doesNotMatch(devCsp, /upgrade-insecure-requests/);

    const headers = staticSecurityHeaders(true);
    assert.equal(headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(headers['X-Frame-Options'], 'DENY');
    assert.equal(headers['Referrer-Policy'], 'strict-origin-when-cross-origin');
    assert.match(headers['Strict-Transport-Security'] ?? '', /max-age=31536000/);
    assert.match(headers['Permissions-Policy'] ?? '', /geolocation=\(\)/);
    assert.equal(staticSecurityHeaders(false)['Strict-Transport-Security'], undefined);
  });
});

test('exportação: neutraliza fórmulas e nomes de arquivo', () => {
  assert.equal(neutralizeSpreadsheetFormula('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(neutralizeSpreadsheetFormula('+1+1'), "'+1+1");
  assert.equal(neutralizeSpreadsheetFormula('-2+3'), "'-2+3");
  assert.equal(neutralizeSpreadsheetFormula('@cmd'), "'@cmd");
  assert.equal(neutralizeSpreadsheetFormula('Nome normal'), 'Nome normal');
  assert.equal(escapeCsvCell('a"b'), '"a""b"');
  assert.equal(escapeCsvCell(12), '"12"');
  assert.equal(safeDownloadFileName('../../etc/passwd.csv'), '..-..-etc-passwd.csv');
  assert.equal(safeDownloadFileName(''), 'arquivo');
});

test('importação: limites de arquivo, abas e linhas', async () => {
  const index = buildExistingImportIndex([], []);
  assert.throws(
    () => parseImportSheet(new ArrayBuffer(0), 'vazio.xlsx', index),
    /vazio/,
  );

  const workbook = XLSX.utils.book_new();
  for (const name of ['A', 'B', 'C', 'D']) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Nome'], ['X']]), name);
  }
  const buffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  assert.throws(() => parseImportSheet(buffer, 'muitas-abas.xlsx', index), /abas demais/);
});

test('atribuição no store: funcionário inexistente/inativo é recusado', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-security-'));
  process.env.DATA_FILE = path.join(directory, 'db.json');
  try {
    const store = new JsonStore();
    const snapshot = await store.snapshot();
    const event = snapshot.events.find((item) => item.name === 'Natal');
    const employee = snapshot.employees.find((item) => item.name === 'Leandro');
    assert.ok(event && employee);

    const input = {
      eventId: event.id,
      employeeId: employee.id,
      guestName: 'Teste de atribuição',
      phone: '',
      bookingCode: '',
      stay: false,
      adults: 1,
      children: 0,
      courtesy: 0,
      notes: '',
      initialPaymentCents: 0,
      paymentMethod: 'pix' as const,
      paidAt: '2026-12-01',
      statusOverride: null,
      statusOverrideReason: null,
    };

    // Header forjado com funcionário inexistente não autoriza a operação.
    await assert.rejects(
      store.createReservation(input, {
        employeeId: 'aaaaaaaa-aaaa-4aaa-8aaa-999999999999',
        label: 'Invasor',
        userId: 'user-1',
      }),
      /não encontrado/,
    );

    // O label de auditoria vem do cadastro, nunca do cliente.
    const created = await store.createReservation(input, {
      employeeId: employee.id,
      label: 'Nome Falso do Cliente',
      userId: 'user-1',
      requestId: 'req-1',
    });
    const after = await store.snapshot();
    const audit = after.auditLogs.find(
      (log) => log.action === 'reserva_criada' && log.entityId === created.id,
    );
    assert.ok(audit);
    assert.equal(audit.actorLabel, employee.name);
    assert.equal(audit.actorUserId, 'user-1');
    assert.equal(audit.requestId, 'req-1');

    // Reserva pertence ao funcionário ativo informado.
    await store.updateEmployee(employee.id, { active: false }, {
      employeeId: employee.id,
      label: 'x',
    });
    await assert.rejects(
      store.createReservation(
        { ...input, guestName: 'Teste inativo' },
        { employeeId: employee.id, label: 'x' },
      ),
      /inativo/,
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.DATA_FILE;
  }
});

test('importação idempotente no store local', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'radisson-idem-'));
  process.env.DATA_FILE = path.join(directory, 'db.json');
  try {
    const store = new JsonStore();
    const snapshot = await store.snapshot();
    const event = snapshot.events.find((item) => item.name === 'Natal');
    assert.ok(event);
    const actor = { employeeId: null, label: '', userId: 'user-9' };
    const payload = {
      fileName: 'lote.xlsx',
      eventId: event.id,
      idempotencyKey: '12345678-1234-4234-8234-123456789012',
      skippedRows: 0,
      reviewRows: 0,
      errors: [],
      rows: [
        {
          rowNumber: 2,
          sheetName: 'Natal',
          guestName: 'Cliente Idempotente',
          phone: '',
          bookingCode: '',
          employeeName: '',
          stay: false,
          adults: 1,
          children: 0,
          courtesy: 0,
          totalCents: 100000,
          paidCents: null,
          legacyDueCents: null,
          notes: '',
          waitlist: false,
          flags: [],
        },
      ],
    };

    const first = await store.commitImport(payload, actor);
    assert.equal(first.imported, 1);
    assert.equal(first.replayed, false);

    const replay = await store.commitImport(payload, actor);
    assert.equal(replay.replayed, true);
    assert.equal(replay.imported, 1);

    const reservations = (await store.snapshot()).reservations.filter(
      (item) => item.guestName === 'Cliente Idempotente',
    );
    assert.equal(reservations.length, 1);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.DATA_FILE;
  }
});

test('autorização separa 401 (sem sessão) de 403 (sem permissão)', () => {
  const operator = {
    method: 'supabase' as const,
    userId: 'user-1',
    sessionId: 'user-1',
    role: 'operator' as const,
  };
  const admin = { ...operator, role: 'admin' as const };
  const owner = { ...operator, role: 'owner' as const };
  const eventos = { ...operator, role: 'eventos' as const };

  assert.equal(authorizationFailure(null, { auth: 'required' })?.status, 401);
  assert.equal(authorizationFailure(null, { permission: 'events.manage' })?.status, 401);
  assert.equal(authorizationFailure(operator, { auth: 'required' }), null);
  assert.equal(authorizationFailure(operator, { auth: 'optional' }), null);
  assert.equal(authorizationFailure(operator, { permission: 'events.manage' })?.status, 403);
  assert.equal(authorizationFailure(eventos, { permission: 'analytics.view' })?.status, 403);
  assert.equal(authorizationFailure(operator, { permission: 'analytics.view' })?.status, 403);
  assert.equal(authorizationFailure(admin, { permission: 'events.manage' }), null);
  assert.equal(authorizationFailure(owner, { permission: 'events.manage' }), null);
  assert.equal(authorizationFailure(owner, { permission: 'users.manage_owner' }), null);
  assert.equal(authorizationFailure(admin, { permission: 'users.manage_owner' })?.status, 403);
  assert.equal(
    authorizationFailure(operator, { permission: 'events.manage' })?.message,
    'Você não tem permissão para executar esta operação.',
  );
});

test('autorização: auth optional com permission continua exigindo identidade e permissão', () => {
  const operator = {
    method: 'supabase' as const,
    userId: 'user-1',
    sessionId: 'user-1',
    role: 'operator' as const,
  };
  const admin = { ...operator, role: 'admin' as const };

  // 1. optional sem permission: anônimo continua permitido.
  assert.equal(authorizationFailure(null, { auth: 'optional' }), null);

  // 2. optional com permission e sem sessão: 401.
  assert.equal(
    authorizationFailure(null, { auth: 'optional', permission: 'analytics.view' })?.status,
    401,
  );
  assert.equal(
    authorizationFailure(null, { auth: 'optional', permission: 'analytics.view' })?.message,
    'Sessão expirada ou não autenticada.',
  );

  // 3. autenticado sem a permissão: 403.
  assert.equal(
    authorizationFailure(operator, { auth: 'optional', permission: 'analytics.view' })?.status,
    403,
  );

  // 4. autenticado com a permissão: continua.
  assert.equal(
    authorizationFailure(admin, { auth: 'optional', permission: 'analytics.view' }),
    null,
  );
});

test('migration 0013 define papéis, helpers, bootstrap, RPC e auditoria', async () => {
  const sql = await fs.readFile(
    path.resolve('supabase/migrations/0013_roles_and_permissions.sql'),
    'utf8',
  );

  // Papéis e compatibilidade: operator continua permitido.
  assert.match(sql, /check \(role in \('owner', 'admin', 'eventos', 'operator'\)\)/i);

  // is_admin inclui owner/admin; is_owner é exclusivo.
  assert.match(sql, /function public\.is_admin\(\)[\s\S]*?r\.role in \('owner', 'admin'\)/i);
  assert.match(sql, /function public\.is_owner\(\)[\s\S]*?r\.role = 'owner'/i);
  assert.match(sql, /function public\.can_manage_tables\(\)[\s\S]*?r\.role in \('owner', 'admin', 'eventos'\)/i);
  assert.match(sql, /function public\.can_view_analytics\(\)[\s\S]*?r\.role in \('owner', 'admin'\)/i);

  // Bootstrap restrito a service_role e com trava de concorrência.
  assert.match(sql, /function public\.bootstrap_owner\(p_email text\)/i);
  assert.match(sql, /revoke all on function public\.bootstrap_owner\(text\) from public/i);
  assert.match(sql, /revoke all on function public\.bootstrap_owner\(text\) from authenticated/i);
  assert.match(sql, /grant execute on function public\.bootstrap_owner\(text\) to service_role/i);
  assert.match(sql, /pg_advisory_xact_lock\(hashtext\('user_roles_admin'\)\)/i);

  // RPC de papel: autorização interna e regras de owner.
  assert.match(sql, /function public\.admin_set_user_role\(/i);
  assert.match(sql, /if not public\.is_admin\(\) then/i);
  assert.match(sql, /if p_role = 'owner' then[\s\S]*?Apenas o owner pode conceder/i);
  assert.match(sql, /if v_current_role = 'owner' then[\s\S]*?Apenas o owner pode alterar/i);
  assert.match(sql, /O sistema deve manter ao menos um owner/i);

  // Auditoria automática por trigger.
  assert.match(sql, /create trigger user_roles_audit[\s\S]*?after insert or update or delete on public\.user_roles/i);
  assert.match(sql, /v_action := 'papel_atribuido'/i);
  assert.match(sql, /v_action := 'papel_alterado'/i);
  assert.match(sql, /v_action := 'papel_removido'/i);
  assert.match(sql, /Serviço \(service_role\)/);

  // Employees: quatro papéis (authenticated) leem e escrevem.
  assert.match(sql, /create policy employees_select_authenticated[\s\S]*?using \(true\)/i);
  assert.match(sql, /create policy employees_insert_authenticated[\s\S]*?with check \(true\)/i);
  assert.match(sql, /create policy employees_update_authenticated[\s\S]*?using \(true\)[\s\S]*?with check \(true\)/i);
  assert.match(sql, /create policy employees_delete_authenticated[\s\S]*?using \(true\)/i);
});

test('migration 0012 mantém RLS de tipos e transação de estado serializada', async () => {
  const sql = await fs.readFile(
    path.resolve('supabase/migrations/0012_event_type_permissions_and_status_transition.sql'),
    'utf8',
  );
  assert.match(sql, /drop policy if exists authenticated_access_event_types/i);
  assert.match(sql, /create policy event_types_select_authenticated[\s\S]*?using \(true\)/i);
  assert.match(sql, /create policy event_types_insert_admin[\s\S]*?public\.is_admin\(\)/i);
  assert.match(sql, /create policy event_types_update_admin[\s\S]*?public\.is_admin\(\)/i);
  assert.match(sql, /create policy event_types_delete_admin[\s\S]*?public\.is_admin\(\)/i);
  assert.match(sql, /events_current_period_status_check/i);
  assert.match(sql, /pg_advisory_xact_lock\(hashtext\('set_current_period'\)\)/i);
  assert.match(sql, /last_current_edition/);
  assert.match(sql, /grant execute on function public\.change_event_edition_status/i);
});

test('migration 0012 normaliza o período e aborta se ele ficar vazio', async () => {
  const sql = await fs.readFile(
    path.resolve('supabase/migrations/0012_event_type_permissions_and_status_transition.sql'),
    'utf8',
  );

  const normalization = sql.search(
    /update public\.events\s+set is_current_period = false\s+where is_current_period = true\s+and status in \('closed', 'archived'\);/i,
  );
  const guard = sql.search(/do \$\$\s*begin\s*if not exists/i);
  const constraint = sql.search(/add constraint events_current_period_status_check/i);
  const finalCommit = sql.lastIndexOf('commit;');

  assert.ok(normalization >= 0, 'normalização de closed/archived deve existir');
  assert.ok(guard >= 0, 'guarda do período vazio deve existir');
  assert.ok(
    normalization < guard,
    'a checagem deve rodar DEPOIS da normalização',
  );
  assert.ok(guard < constraint, 'a guarda deve abortar antes de finalizar a migration');
  assert.ok(guard < finalCommit, 'a guarda deve estar dentro da transação');

  const guardBlock = sql.slice(guard, constraint);
  assert.match(
    guardBlock,
    /where is_current_period = true\s+and status not in \('closed', 'archived'\)/i,
    'a guarda exige ao menos uma edição válida no período',
  );
  assert.match(guardBlock, /raise exception/i);
  assert.match(guardBlock, /is_current_period = true/i);

  // A normalização só toca a flag derivada em events. Reservas, pagamentos e
  // valores históricos não podem aparecer em nenhuma escrita desta migration.
  assert.doesNotMatch(
    sql,
    /\b(insert into|update|delete from)\s+public\.(reservations|payments|reservation_legacy_financials)\b/i,
  );
  // Não pode haver commit intermediário antes da guarda.
  assert.doesNotMatch(sql.slice(0, guard), /\bcommit;/i);
});

test('modelo da invariante: período válido continua, período vazio aborta', () => {
  type Edition = {
    id: string;
    status: 'planning' | 'open' | 'closed' | 'archived';
    isCurrentPeriod: boolean;
  };

  // Espelha o contrato SQL da migration 0012: primeiro remove closed/archived
  // do período e depois exige ao menos uma edição válida. Em caso de falha, a
  // transação inteira é desfeita (nada é devolvido).
  function normalizeAndCheck(input: Edition[]): Edition[] {
    const normalized = input.map((edition) =>
      edition.isCurrentPeriod && ['closed', 'archived'].includes(edition.status)
        ? { ...edition, isCurrentPeriod: false }
        : { ...edition },
    );
    const hasValid = normalized.some(
      (edition) =>
        edition.isCurrentPeriod && !['closed', 'archived'].includes(edition.status),
    );
    if (!hasValid) throw new Error('período operacional vazio');
    return normalized;
  }

  const withValid = normalizeAndCheck([
    { id: 'a', status: 'open', isCurrentPeriod: true },
    { id: 'b', status: 'closed', isCurrentPeriod: true },
  ]);
  assert.deepEqual(
    withValid.filter((edition) => edition.isCurrentPeriod).map((edition) => edition.id),
    ['a'],
  );

  assert.throws(
    () =>
      normalizeAndCheck([
        { id: 'a', status: 'closed', isCurrentPeriod: true },
        { id: 'b', status: 'archived', isCurrentPeriod: true },
      ]),
    /vazio/,
  );

  const multiple = normalizeAndCheck([
    { id: 'a', status: 'open', isCurrentPeriod: true },
    { id: 'b', status: 'planning', isCurrentPeriod: true },
    { id: 'c', status: 'archived', isCurrentPeriod: true },
  ]);
  assert.deepEqual(
    multiple.filter((edition) => edition.isCurrentPeriod).map((edition) => edition.id),
    ['a', 'b'],
    'todas as edições válidas permanecem no período',
  );
});
