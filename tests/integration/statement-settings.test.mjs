import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Statement-settings-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  client;
async function api(method, path, body, cookie = adminCookie) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.arrayBuffer();
  const text = Buffer.from(raw).toString('utf8');
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data, type: response.headers.get('content-type'), bytes: Buffer.from(raw) };
}
async function ok(method, path, body, cookie = adminCookie) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 300)}`,
  );
  return result.data;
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

before(async () => {
  company = await db.company.create({
    data: { name: `Statement settings verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Statement settings isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, outsider] = await Promise.all([
    user('ss-admin', 'ADMIN'),
    user('ss-office', 'OFFICE'),
    user('ss-field', 'FIELD'),
    user('ss-outsider', 'ADMIN', foreign.id),
  ]);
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
    if (server.exitCode !== null) throw new Error(`Statement settings API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Statement settings API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', { name: `Statement client ${suffix}`, email: `ss-${suffix}@example.invalid` });
  // Two invoices sent a day apart and a payment on the first, so the lines have a clear time order.
  const sent = async (title, unitPriceCents, issuedAt) => {
    const invoice = await ok('POST', '/invoices', {
      clientId: client.id,
      title,
      lineItems: [{ name: title, quantity: 1, unitPriceCents }],
    });
    await ok('POST', `/invoices/${invoice.id}/mark-sent`, {});
    await db.invoice.update({ where: { id: invoice.id }, data: { issuedAt: new Date(issuedAt) } });
    return invoice;
  };
  const first = await sent('First', 10000, '2026-10-01T06:00:00Z');
  await sent('Second', 5000, '2026-10-02T06:00:00Z');
  await ok('POST', `/invoices/${first.id}/payments`, {
    amountCents: 4000,
    method: 'CASH',
    idempotencyKey: randomUUID(),
  });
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

test('statement settings', async (t) => {
  await t.test('statements list the newest first by default, each line keeping its balance after it', async () => {
    assert.deepEqual(await ok('GET', '/statement-settings', undefined, officeCookie), {
      order: 'NEWEST_FIRST',
      disclaimer: null,
    });
    const statement = await ok('GET', `/clients/${client.id}/statement?range=LIFETIME`);
    assert.deepEqual([statement.order, statement.disclaimer], ['NEWEST_FIRST', null]);
    assert.deepEqual(
      statement.lines.map((line) => [line.kind, line.chargeCents, line.creditCents, line.balanceCents]),
      [
        ['PAYMENT', 0, 4000, 11000],
        ['INVOICE', 5000, 0, 15000],
        ['INVOICE', 10000, 0, 10000],
      ],
    );
    assert.equal(statement.closingCents, 11000);
  });

  await t.test('administrators choose oldest first and a disclaimer; the statement and its PDF follow', async () => {
    const saved = await ok('PUT', '/statement-settings', {
      order: 'OLDEST_FIRST',
      disclaimer: '  Payments are due within 30 days.\nThank you for your business.  ',
    });
    assert.deepEqual(saved, {
      order: 'OLDEST_FIRST',
      disclaimer: 'Payments are due within 30 days.\nThank you for your business.',
    });
    const statement = await ok('GET', `/clients/${client.id}/statement?range=LIFETIME`);
    assert.deepEqual(
      statement.lines.map((line) => line.balanceCents),
      [10000, 15000, 11000],
    );
    assert.equal(statement.disclaimer, 'Payments are due within 30 days.\nThank you for your business.');
    for (const order of ['OLDEST_FIRST', 'NEWEST_FIRST']) {
      await ok('PUT', '/statement-settings', { order, disclaimer: 'Payments are due within 30 days.' });
      const pdf = await api('GET', `/clients/${client.id}/statement/pdf?range=SINCE_ZERO`);
      assert.deepEqual(
        [pdf.status, pdf.type, pdf.bytes.subarray(0, 5).toString()],
        [200, 'application/pdf', '%PDF-'],
        order,
      );
    }
    assert.deepEqual(
      await ok('PUT', '/statement-settings', { order: 'NEWEST_FIRST', disclaimer: '   ' }),
      { order: 'NEWEST_FIRST', disclaimer: null },
      'a blank disclaimer removes it',
    );
    const audits = await db.auditLog.count({ where: { companyId: company.id, action: 'statement_settings.updated' } });
    assert.equal(audits, 4);
  });

  await t.test('only administrators change them; another company keeps its own', async () => {
    for (const body of [
      { order: 'BY_AMOUNT', disclaimer: null },
      { order: 'NEWEST_FIRST', disclaimer: 'x'.repeat(5001) },
      { order: 'NEWEST_FIRST' },
    ])
      assert.equal((await api('PUT', '/statement-settings', body)).status, 400, JSON.stringify(body).slice(0, 60));
    assert.equal(
      (await api('PUT', '/statement-settings', { order: 'OLDEST_FIRST', disclaimer: null }, officeCookie)).status,
      403,
    );
    assert.equal((await api('GET', '/statement-settings', undefined, fieldCookie)).status, 403);
    assert.equal((await api('GET', '/statement-settings', undefined, null)).status, 401);
    await ok('PUT', '/statement-settings', { order: 'OLDEST_FIRST', disclaimer: 'Foreign terms.' }, foreignCookie);
    assert.deepEqual(await ok('GET', '/statement-settings'), { order: 'NEWEST_FIRST', disclaimer: null });
  });
});
