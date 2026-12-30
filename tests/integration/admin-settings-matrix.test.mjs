import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Admin-matrix-verification-${randomUUID()}`;
const root = `http://127.0.0.1:${process.env.PORT}`,
  base = `${root}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  cookies = {};
async function call(method, path, body, cookie) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, message: typeof data === 'object' && data ? data.message : null };
}
async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}
const fakeId = () => `c${randomUUID().replaceAll('-', '').slice(0, 24)}`;
const ADMIN_ONLY = 'Administrator permission required';

before(async () => {
  company = await db.company.create({ data: { name: `Admin settings matrix ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const users = { admin: await user('am-admin', 'ADMIN'), manager: await user('am-manager', 'OFFICE') };
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  server.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  server.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });
  let ready = false;
  for (let attempt = 0; attempt < 240 && !ready; attempt++) {
    if (server.exitCode !== null) throw new Error(`Admin matrix API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Admin matrix API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
  // The Manager preset: every record area at Delete, everyone's schedule, every switch. Only administrator
  // settings stay out of reach.
  const preset = await call('PUT', `/users/${users.manager.id}/permissions`, { preset: 'MANAGER' }, cookies.admin);
  assert.equal(preset.status, 200);
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: company.id, status: 'PENDING' },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

// The operations an office user on the
// Manager preset is refused as administrator-only, and that administrators pass the same guard. Conditional checks inside
// otherwise-open routes (for example archiving clients) are covered by their own suites.
const expectedAdminOnly = [
  // Online payment settings and reconciliation.
  'GET /online-payments/settings',
  'PUT /online-payments/settings',
  'POST /online-payments/reconcile',
  // Legal documents are managed by administrators.
  'GET /legal-documents',
  'GET /legal-documents/{id}',
  'GET /legal-documents/{id}/acknowledgments',
  'POST /legal-documents',
  'PATCH /legal-documents/{id}',
  'DELETE /legal-documents/{id}',
  'POST /legal-documents/{id}/publish',
  // Suppressed addresses after bounces and complaints, and lifting one.
  'GET /email-deliverability',
  'POST /email-deliverability/suppressions/{id}/lift',
  'DELETE /chemicals/{id}',
  'DELETE /custom-fields/{id}',
  'DELETE /email-templates/{kind}',
  'DELETE /payment-terms/{id}',
  'DELETE /quote-templates/{id}',
  'DELETE /request-forms/{id}',
  'DELETE /revenue-goals/{year}',
  'DELETE /settings/logo',
  'DELETE /tank-mixtures/{id}',
  'GET /audit',
  'GET /automations',
  'GET /automations/{id}/runs',
  'GET /booking/settings',
  'GET /client-exports/csv',
  'GET /client-exports/vcard',
  'GET /outbox',
  'GET /payroll-batches',
  'GET /payroll-batches/{id}',
  'GET /request-forms',
  'GET /request-forms/{id}',
  'GET /users',
  'GET /users/{id}/permissions',
  'PATCH /automations/{id}',
  'PATCH /checklist-templates/{id}',
  'PATCH /chemicals/{id}',
  'PATCH /custom-fields/{id}',
  'PATCH /expense-codes/{id}',
  'PATCH /invoicing-settings',
  'PATCH /quote-templates/{id}',
  'PATCH /reminder-settings',
  'PATCH /request-forms/{id}',
  'PATCH /settings',
  'PATCH /tank-mixtures/{id}',
  'PATCH /taxes/{id}',
  'PATCH /users/{id}',
  'POST /automations',
  'POST /automations/{id}/activate',
  'POST /automations/{id}/deactivate',
  'POST /checklist-templates',
  'POST /chemicals',
  'POST /client-imports',
  'POST /client-imports/preview',
  'POST /custom-fields',
  'POST /payment-terms',
  'POST /custom-fields/reorder',
  'POST /expense-codes',
  'POST /expenses/{id}/adjustments',
  'POST /quote-templates',
  'POST /request-forms',
  'POST /settings/client-hub/sign-in-link',
  'POST /settings/document-preview',
  'POST /settings/logo',
  'POST /settings/logo/{id}/complete',
  'POST /tank-mixtures',
  'POST /taxes',
  'POST /timesheets/confirm-payroll',
  'POST /users',
  'POST /users/{id}/mfa/remove',
  'POST /users/{id}/password-reset',
  'PUT /booking/members/{id}/hours',
  'PUT /booking/service-area',
  'PUT /chemical-tracking',
  'PUT /email-templates/{kind}',
  'PUT /email-reply-to/{itemType}',
  'PUT /job-follow-up-settings',
  'PUT /payment-terms/defaults',
  'PUT /statement-settings',
  'PUT /revenue-goals/{year}',
  'PUT /users/{id}/permissions',
];

test('administrator-only settings: Manager office users are refused, administrators pass', async () => {
  const document = await (await fetch(`${root}/api/docs-json`)).json();
  const operations = Object.entries(document.paths)
    .flatMap(([path, methods]) =>
      Object.keys(methods)
        .filter((method) => ['get', 'post', 'patch', 'put', 'delete'].includes(method))
        .map((method) => ({ method: method.toUpperCase(), template: path.replace(/^\/api\/v1/, '') })),
    )
    .filter(
      (operation) =>
        !['/auth/login', '/auth/logout'].includes(operation.template) &&
        !operation.template.startsWith('/public/') &&
        !operation.template.startsWith('/portal'),
    );
  const concrete = (template) =>
    template
      .split('/')
      .map((part) => (/^\{.+\}$/.test(part) ? (part === '{year}' ? '2031' : fakeId()) : part))
      .join('/');
  const refused = [],
    matrix = [];
  for (const operation of operations) {
    const path = concrete(operation.template);
    const manager = await call(operation.method, path, {}, cookies.manager);
    const key = `${operation.method} ${operation.template}`;
    if (manager.status === 403 && manager.message === ADMIN_ONLY) {
      refused.push(key);
      const admin = await call(operation.method, path, {}, cookies.admin);
      matrix.push({ operation: key, manager: manager.status, admin: admin.status });
      assert.notEqual(admin.message, ADMIN_ONLY, `${key}: administrators pass the guard`);
      assert.notEqual(admin.status, 403, `${key}: administrators are not refused`);
    }
  }
  mkdirSync(new URL('../../test-results/evidence/', import.meta.url), { recursive: true });
  writeFileSync(
    new URL('../../test-results/evidence/admin-settings-matrix.json', import.meta.url),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        command: 'pnpm test:integration (tests/integration/admin-settings-matrix.test.mjs)',
        operationsChecked: operations.length,
        adminOnly: matrix,
      },
      null,
      2,
    ) + '\n',
  );
  assert.deepEqual(refused.sort(), [...expectedAdminOnly].sort(), 'the administrator-only operations');
});
