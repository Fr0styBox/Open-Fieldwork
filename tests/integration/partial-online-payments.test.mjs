import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Partial payments online (docs/features/payments.md): "Allow client to make partial payments for this invoice",
// per invoice and off by default; the client then chooses an amount from 1.00 up to the balance. Simulated gateway only.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Partial-online-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  cookies = {},
  users = {},
  client,
  token;
const key = () => randomUUID();

async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201, `login ${user.email}`);
  return response.headers.get('set-cookie').split(';')[0];
}
async function api(method, path, body, cookie = cookies.admin, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, cookie, headers) {
  const result = await api(method, path, body, cookie, headers);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
  );
  return result.data;
}
const portal = (method, path, body) => api(method, path, body, null, { 'x-portal-token': token });
const sessionOf = (redirectUrl) => new URL(redirectUrl).pathname.split('/').pop();
const issued = async (unitPriceCents) => {
  const invoice = await ok('POST', '/invoices', {
    clientId: client.id,
    title: `Partial ${key().slice(0, 6)}`,
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents }],
  });
  return ok('POST', `/invoices/${invoice.id}/mark-sent`, {});
};
const invoiceRow = (id) =>
  db.invoice.findUniqueOrThrow({
    where: { id },
    select: { status: true, paidCents: true, totalCents: true, allowPartialOnline: true },
  });
const settings = (invoice, allowPartialOnline, cookie) =>
  api('PUT', `/invoices/${invoice.id}/online-payment-settings`, { allowPartialOnline }, cookie);
const complete = (started, choice = 'PAY') =>
  ok('POST', `/public/test-checkout/${sessionOf(started.redirectUrl)}/complete`, { choice }, null);

before(async () => {
  company = await db.company.create({
    data: { name: `Partial online ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata', acceptOnlinePayments: true },
  });
  const user = async (name, role) =>
    db.user.create({
      data: {
        name: `${name}-${suffix}`,
        role,
        companyId: company.id,
        active: true,
        passwordHash: await hashPassword(password),
        email: `partial-${name}-${suffix}@example.invalid`,
      },
    });
  users = { admin: await user('admin', 'ADMIN'), field: await user('field', 'FIELD') };
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: {
      ...process.env,
      MAIL_MODE: 'disabled',
      MAPS_SWEEP_INTERVAL_MS: '0',
      PAYMENTS_RECONCILE: 'off',
      PAYMENTS_MODE: 'simulated',
    },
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
    if (server.exitCode !== null) throw new Error(`Partial online API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Partial online API readiness failed: ${logs}`);
  for (const [name, row] of Object.entries(users)) cookies[name] = await login(row);
  client = await ok('POST', '/clients', {
    firstName: 'Lina',
    lastName: `Partial ${suffix}`,
    email: `lina-${suffix}@example.invalid`,
  });
  token = new URLSearchParams(
    new URL((await ok('POST', `/clients/${client.id}/portal-access`, {})).url).hash.slice(1),
  ).get('token');
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.outboxEvent.updateMany({
    where: { companyId: company.id, status: 'PENDING' },
    data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
  });
  await db.$disconnect();
});

test('off by default the client pays the whole balance; staff allow partial payments per invoice', async () => {
  const invoice = await issued(10000);
  assert.equal((await ok('GET', `/invoices/${invoice.id}`)).allowPartialOnline, false);
  const part = await portal('POST', `/portal/invoices/${invoice.id}/pay`, { amountCents: 4000 });
  assert.deepEqual([part.status, part.data.code], [409, 'PARTIAL_NOT_ALLOWED']);
  const whole = await portal('POST', `/portal/invoices/${invoice.id}/pay`, { amountCents: 10000 });
  assert.deepEqual([whole.status, whole.data.amountCents], [200, 10000], 'the balance itself is always fine');
  // Who changes it: office staff who edit invoices with Payments; not field users.
  assert.equal((await settings(invoice, true, cookies.field)).status, 403);
  assert.equal(
    (await api('PUT', `/invoices/${invoice.id}/online-payment-settings`, { allowPartialOnline: 'yes' })).status,
    400,
  );
  assert.deepEqual((await settings(invoice, true)).data, { allowPartialOnline: true });
  assert.equal((await invoiceRow(invoice.id)).allowPartialOnline, true);
  assert.ok(
    await db.auditLog.findFirst({
      where: {
        companyId: company.id,
        entityId: invoice.id,
        action: 'invoice.online_payment_settings_updated',
        actorId: users.admin.id,
      },
    }),
  );
  const portalInvoice = (await portal('GET', '/portal')).data.invoices.find((row) => row.id === invoice.id);
  assert.equal(portalInvoice.allowPartialOnline, true, 'the client hub knows');
  // A paid invoice takes no setting.
  const paid = await issued(3000);
  await ok('POST', `/invoices/${paid.id}/payments`, { amountCents: 3000, method: 'CASH', idempotencyKey: key() });
  const closed = await settings(paid, true);
  assert.deepEqual([closed.status, closed.data.code], [409, 'NOT_OPEN']);
  // The database refuses it on a progress invoice (the route answers 409 first; covered by tests/migrations/partial-online-payments.mjs).
});

test('with partial payments allowed the client pays what they choose, and a changed balance waits for review', async () => {
  const invoice = await issued(10000);
  await settings(invoice, true);
  for (const [amountCents, code] of [
    [10001, 'AMOUNT_TOO_HIGH'],
    [99, 'AMOUNT_TOO_LOW'],
  ]) {
    const refused = await portal('POST', `/portal/invoices/${invoice.id}/pay`, { amountCents });
    assert.deepEqual([refused.status, refused.data.code], [400, code], String(amountCents));
  }
  for (const body of [{ amountCents: 40.5 }, { amountCents: -1 }, { amount: 4000 }])
    assert.equal((await portal('POST', `/portal/invoices/${invoice.id}/pay`, body)).status, 400, JSON.stringify(body));
  // 40.00 of 100.00 now: the invoice is partly paid.
  const first = (await portal('POST', `/portal/invoices/${invoice.id}/pay`, { amountCents: 4000 })).data;
  assert.equal(first.amountCents, 4000);
  assert.equal((await complete(first)).outcome, 'SUCCEEDED');
  assert.deepEqual(await invoiceRow(invoice.id), {
    status: 'PARTIALLY_PAID',
    paidCents: 4000,
    totalCents: 10000,
    allowPartialOnline: true,
  });
  // Without an amount, the rest.
  const rest = (await portal('POST', `/portal/invoices/${invoice.id}/pay`, {})).data;
  assert.equal(rest.amountCents, 6000);
  // Staff record most of it offline meanwhile: the confirmed 60.00 is more than is left, so it waits for review.
  await ok('POST', `/invoices/${invoice.id}/payments`, {
    amountCents: 5000,
    method: 'BANK_TRANSFER',
    idempotencyKey: key(),
  });
  await complete(rest);
  const review = await db.onlinePayment.findUniqueOrThrow({ where: { id: rest.onlinePaymentId } });
  assert.deepEqual([review.status, review.reviewReason], ['REVIEW', 'BALANCE_CHANGED']);
  assert.deepEqual(await invoiceRow(invoice.id), {
    status: 'PARTIALLY_PAID',
    paidCents: 9000,
    totalCents: 10000,
    allowPartialOnline: true,
  });
  // A part that still fits is applied; the last 10.00 is paid in full.
  const last = (await portal('POST', `/portal/invoices/${invoice.id}/pay`, { amountCents: 1000 })).data;
  await complete(last);
  assert.deepEqual(await invoiceRow(invoice.id), {
    status: 'PAID',
    paidCents: 10000,
    totalCents: 10000,
    allowPartialOnline: true,
  });
  assert.equal((await portal('POST', `/portal/invoices/${invoice.id}/pay`, {})).data.code, 'NOTHING_TO_PAY');
  // Turned off again, part payments stop.
  const second = await issued(5000);
  await settings(second, true);
  await settings(second, false);
  assert.equal(
    (await portal('POST', `/portal/invoices/${second.id}/pay`, { amountCents: 1000 })).data.code,
    'PARTIAL_NOT_ALLOWED',
  );
});
