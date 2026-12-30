import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Staff correct a deposit's method,
// reference and date received; its amount, client and quote never change, and a voided deposit stays as it was.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Deposit-edit-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  cookies = {};
const key = () => randomUUID();
async function api(method, path, body, cookie = cookies.office) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, cookie) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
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
const newClient = (cookie) =>
  ok(
    'POST',
    '/clients',
    { name: `Deposit edit client ${key().slice(0, 8)}`, email: `deposit-edit-${key()}@example.invalid` },
    cookie,
  );
const deposit = (client, amountCents, extra = {}, cookie) =>
  ok(
    'POST',
    `/clients/${client.id}/deposits`,
    { amountCents, method: 'CASH', receivedAt: '2026-10-05T12:00:00+05:30', idempotencyKey: key(), ...extra },
    cookie,
  );

before(async () => {
  company = await db.company.create({
    data: { name: `Deposit edits ${suffix}`, timeZone: 'Asia/Kolkata', currency: 'INR' },
  });
  other = await db.company.create({ data: { name: `Deposit edits other ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const user = async (name, role, companyId = company.id) =>
    db.user.create({
      data: {
        name: `${name}-${suffix}`,
        role,
        companyId,
        active: true,
        passwordHash: await hashPassword(password),
        email: `deposit-edit-${name}-${suffix}@example.invalid`,
      },
    });
  const users = {
    office: await user('office', 'OFFICE'),
    field: await user('field', 'FIELD'),
    outsider: await user('outsider', 'ADMIN', other.id),
  };
  // Statement lines in time order.
  await db.invoicingSettings.upsert({
    where: { companyId: company.id },
    create: { companyId: company.id, statementOrder: 'OLDEST_FIRST' },
    update: { statementOrder: 'OLDEST_FIRST' },
  });
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled', MAPS_SWEEP_INTERVAL_MS: '0' },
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
    if (server.exitCode !== null) throw new Error(`Deposit edit API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Deposit edit API readiness failed: ${logs}`);
  for (const [name, row] of Object.entries(users)) cookies[name] = await login(row);
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.outboxEvent.deleteMany({ where: { companyId: { in: [company.id, other.id] } } });
  await db.$disconnect();
});

test("a deposit's method, details and date received are corrected; the amount never is", async () => {
  const client = await newClient();
  const recorded = await deposit(client, 25000, { reference: 'Cash at the door' });
  assert.equal(recorded.version, 1);
  const edited = await ok('PATCH', `/deposits/${recorded.id}`, {
    version: 1,
    method: 'CHECK',
    reference: ' Check 1042 ',
    receivedAt: '2026-10-03T12:00:00+05:30',
  });
  assert.deepEqual(
    [edited.method, edited.reference, edited.receivedAt, edited.version, edited.amountCents, edited.availableCents],
    ['CHECK', 'Check 1042', '2026-10-03T06:30:00.000Z', 2, 25000, 25000],
  );
  const audit = await db.auditLog.findFirstOrThrow({
    where: { companyId: company.id, entityId: recorded.id, action: 'deposit.edited' },
  });
  assert.deepEqual(audit.metadata.changed, ['method', 'reference', 'receivedAt']);
  assert.deepEqual(
    [
      audit.metadata.before.method,
      audit.metadata.before.reference,
      audit.metadata.after.reference,
      audit.metadata.amountCents,
    ],
    ['CASH', 'Cash at the door', 'Check 1042', 25000],
  );
  // The client's account and statement show the corrected deposit.
  const billing = await ok('GET', `/clients/${client.id}/billing`);
  assert.deepEqual([billing.creditCents, billing.deposits[0].method, billing.deposits[0].version], [25000, 'CHECK', 2]);
  const statement = await ok('GET', `/clients/${client.id}/statement`);
  const line = statement.lines.find((item) => item.kind === 'DEPOSIT');
  assert.ok(line && line.date.startsWith('2026-10-03') && line.creditCents === 25000, JSON.stringify(line));
  // A stale version, a change of nothing, a cleared reference.
  const stale = await api('PATCH', `/deposits/${recorded.id}`, { version: 1, method: 'CARD' });
  assert.deepEqual([stale.status, stale.data.message], [409, 'This deposit changed; refresh and try again']);
  const same = await ok('PATCH', `/deposits/${recorded.id}`, { version: 2, method: 'CHECK' });
  assert.equal(same.version, 2, 'nothing changed, nothing saved');
  assert.equal(await db.auditLog.count({ where: { entityId: recorded.id, action: 'deposit.edited' } }), 1);
  const cleared = await ok('PATCH', `/deposits/${recorded.id}`, { version: 2, reference: null });
  assert.deepEqual([cleared.reference, cleared.version], [null, 3]);
  // What cannot change: the amount, the client or quote, a date ahead, an unknown method, nothing at all.
  for (const body of [
    { version: 3, amountCents: 100 },
    { version: 3, clientId: client.id },
    { version: 3, quoteId: null },
    { version: 3, method: 'CRYPTO' },
    { version: 3 },
    { version: 3, receivedAt: 'yesterday' },
  ])
    assert.equal((await api('PATCH', `/deposits/${recorded.id}`, body)).status, 400, JSON.stringify(body));
  const ahead = await api('PATCH', `/deposits/${recorded.id}`, {
    version: 3,
    receivedAt: new Date(Date.now() + 3 * 86400_000).toISOString(),
  });
  assert.deepEqual([ahead.status, ahead.data.message], [400, 'The date received cannot be in the future']);
  // No second receipt: the client was told once, when the deposit was recorded.
  assert.equal(
    await db.outboxEvent.count({
      where: {
        companyId: company.id,
        type: 'deposit.receipt_requested',
        payload: { path: ['depositId'], equals: recorded.id },
      },
    }),
    1,
  );
  const row = await db.deposit.findUniqueOrThrow({ where: { id: recorded.id } });
  assert.deepEqual([row.amountCents, row.clientId, row.version], [25000, client.id, 3]);
});

test('voided and applied deposits, and who may correct them', async () => {
  const client = await newClient();
  const voided = await deposit(client, 1200);
  await ok('POST', `/deposits/${voided.id}/void`, { reason: 'REFUNDED' });
  const refused = await api('PATCH', `/deposits/${voided.id}`, { version: 1, reference: 'late' });
  assert.deepEqual([refused.status, refused.data.message], [409, 'A voided deposit cannot be edited']);
  // An applied deposit keeps its applications; only the details change.
  const applied = await deposit(client, 3000);
  const invoice = await ok('POST', '/invoices', {
    clientId: client.id,
    title: 'Deposit edit invoice',
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 5000 }],
  });
  await ok('POST', `/invoices/${invoice.id}/deposits`, { depositId: applied.id, idempotencyKey: key() });
  const edited = await ok('PATCH', `/deposits/${applied.id}`, {
    version: 1,
    method: 'BANK_TRANSFER',
    reference: 'Transfer 77',
  });
  assert.deepEqual(
    [edited.appliedCents, edited.availableCents, edited.applications.length, edited.method],
    [3000, 0, 1, 'BANK_TRANSFER'],
  );
  assert.equal((await ok('GET', `/invoices/${invoice.id}`)).paidCents, 3000, 'the invoice is unchanged');
  // Field users, other companies and unknown deposits.
  assert.equal(
    (await api('PATCH', `/deposits/${applied.id}`, { version: 2, reference: 'x' }, cookies.field)).status,
    403,
  );
  assert.equal(
    (await api('PATCH', `/deposits/${applied.id}`, { version: 2, reference: 'x' }, cookies.outsider)).status,
    404,
  );
  assert.equal((await api('PATCH', `/deposits/unknown-${key()}`, { version: 1, reference: 'x' })).status, 404);
  assert.equal((await db.deposit.findUniqueOrThrow({ where: { id: applied.id } })).reference, 'Transfer 77');
});
