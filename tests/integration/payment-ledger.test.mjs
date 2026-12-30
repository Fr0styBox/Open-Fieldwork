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
const password = `Ledger-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  users;
const key = () => randomUUID();
async function api(method, path, body, cookie = adminCookie) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let data = raw;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, cookie = adminCookie) {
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
const line = (unitPriceCents) => ({ name: `Service ${key().slice(0, 6)}`, quantity: 1, unitPriceCents });
async function issued(client, cents) {
  const invoice = await ok('POST', '/invoices', {
    clientId: client.id,
    title: `Invoice ${key().slice(0, 6)}`,
    lineItems: [line(cents)],
  });
  await ok('POST', `/invoices/${invoice.id}/issue`, {});
  return invoice;
}
const ledger = (query = '', cookie = adminCookie) =>
  ok('GET', `/payments${query ? `?${query}` : ''}`, undefined, cookie);
let fixtures;

before(async () => {
  company = await db.company.create({
    data: { name: `Ledger verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Ledger isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, outsider] = await Promise.all([
    user('ledger-admin', 'ADMIN'),
    user('ledger-office', 'OFFICE'),
    user('ledger-field', 'FIELD'),
    user('ledger-outsider', 'ADMIN', foreign.id),
  ]);
  users = { admin, office, field };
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
    if (server.exitCode !== null) throw new Error(`Ledger API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Ledger API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  const alder = await ok('POST', '/clients', {
    name: `Alder Ledger ${suffix}`,
    email: `alder-${suffix}@example.invalid`,
  });
  const birch = await ok('POST', '/clients', {
    name: `Birch Ledger ${suffix}`,
    email: `birch-${suffix}@example.invalid`,
  });
  const one = await issued(alder, 10000),
    two = await issued(alder, 6000),
    three = await issued(birch, 4000),
    four = await issued(birch, 3000);
  await ok('POST', `/invoices/${one.id}/payments`, {
    amountCents: 2500,
    method: 'CASH',
    reference: 'counter-7',
    idempotencyKey: key(),
  });
  const bulk = await ok('POST', `/clients/${alder.id}/payments`, {
    method: 'CHECK',
    reference: 'cheque-5501',
    idempotencyKey: key(),
    allocations: [
      { invoiceId: one.id, amountCents: 7500 },
      { invoiceId: two.id, amountCents: 6000 },
    ],
  });
  const quote = await ok('POST', '/quotes', { clientId: birch.id, title: 'Ledger quote', lineItems: [line(9000)] });
  await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
  await ok('POST', `/quotes/${quote.id}/transition`, { action: 'approve' });
  const quoteDeposit = await ok('POST', `/quotes/${quote.id}/deposits`, {
    amountCents: 1500,
    method: 'BANK_TRANSFER',
    receivedAt: '2026-01-05T06:00:00.000Z',
    idempotencyKey: key(),
  });
  // 19:00 UTC on 31 January is 00:30 on 1 February in Asia/Kolkata.
  const accountDeposit = await ok('POST', `/clients/${birch.id}/deposits`, {
    amountCents: 2000,
    method: 'CHECK',
    reference: 'late-night',
    receivedAt: '2026-01-31T19:00:00.000Z',
    idempotencyKey: key(),
  });
  const voided = await ok('POST', `/clients/${birch.id}/deposits`, {
    amountCents: 900,
    method: 'CASH',
    receivedAt: '2026-01-20T06:00:00.000Z',
    idempotencyKey: key(),
  });
  const voidedId = voided.deposit?.id ?? voided.id;
  await ok('POST', `/deposits/${voidedId}/void`, { reason: 'DUPLICATE' });
  const accountId = accountDeposit.deposit?.id ?? accountDeposit.id;
  await ok('POST', `/invoices/${three.id}/deposits`, {
    depositId: accountId,
    amountCents: 2000,
    idempotencyKey: key(),
  });
  fixtures = { alder, birch, one, two, three, four, bulk, quote, quoteDeposit, accountId, voidedId };
});
after(async () => {
  await db.outboxEvent.updateMany({
    where: { companyId: company.id, status: 'PENDING' },
    data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
  });
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('payments list', async (t) => {
  await t.test(
    'payments, multi-invoice payments (once) and deposits appear newest first with totals over all matches',
    async () => {
      const all = await ledger();
      assert.equal(all.total, 5);
      assert.equal(all.totals.recordedCents, 2500 + 13500 + 1500 + 2000);
      assert.equal(all.totals.voidedCents, 900);
      const bulk = all.items.find((row) => row.id === fixtures.bulk.clientPayment.id);
      assert.deepEqual(
        [bulk.kind, bulk.multiInvoice, bulk.amountCents, bulk.appliedTo.map((row) => [row.number, row.amountCents])],
        [
          'PAYMENT',
          true,
          13500,
          [
            [fixtures.one.number, 7500],
            [fixtures.two.number, 6000],
          ],
        ],
      );
      const single = all.items.find((row) => row.reference === 'counter-7');
      assert.deepEqual([single.kind, single.multiInvoice, single.appliedTo.length], ['PAYMENT', false, 1]);
      const account = all.items.find((row) => row.id === fixtures.accountId);
      assert.deepEqual(
        [account.kind, account.status, account.appliedTo.map((row) => row.number)],
        ['DEPOSIT', 'RECORDED', [fixtures.three.number]],
      );
      assert.equal(all.items.find((row) => row.id === fixtures.voidedId).status, 'VOIDED');
      // Staff-recorded payments and deposits are not paid online.
      assert.ok(
        all.items.every((row) => row.online === false && row.test === false),
        JSON.stringify(all.items.map((row) => [row.kind, row.online, row.test])),
      );
      assert.equal(all.items.find((row) => row.quoteId === fixtures.quote.id).quoteNumber, fixtures.quote.number);
      const times = all.items.map((row) => Date.parse(row.receivedAt));
      assert.deepEqual(
        times,
        [...times].sort((a, b) => b - a),
        'Newest first',
      );
    },
  );

  await t.test('kind, status, method, search and company-local dates filter; totals follow the filter', async () => {
    assert.deepEqual(
      (await ledger('kind=PAYMENT')).items.map((row) => row.kind),
      ['PAYMENT', 'PAYMENT'],
    );
    assert.equal((await ledger('kind=DEPOSIT')).total, 3);
    const voided = await ledger('status=VOIDED');
    assert.deepEqual([voided.total, voided.totals.recordedCents, voided.totals.voidedCents], [1, 0, 900]);
    assert.equal((await ledger('method=CHECK')).total, 2);
    assert.equal((await ledger(`search=${encodeURIComponent('Birch Ledger')}`)).total, 3);
    assert.equal((await ledger('search=cheque-5501')).items[0].id, fixtures.bulk.clientPayment.id);
    assert.deepEqual(
      (await ledger(`search=%23${fixtures.two.number}`)).items.map((row) => row.id),
      [fixtures.bulk.clientPayment.id],
      'Invoice numbers match multi-invoice allocations',
    );
    assert.ok((await ledger(`search=${fixtures.quote.number}`)).items.some((row) => row.quoteId === fixtures.quote.id));
    assert.equal((await ledger('search=50%25')).total, 0, 'Wildcards are literal');
    const january = await ledger('from=2026-01-01&to=2026-01-31');
    assert.deepEqual(
      january.items.map((row) => row.amountCents).sort((a, b) => a - b),
      [900, 1500],
      'The 31 January 19:00 UTC deposit is 1 February locally',
    );
    assert.deepEqual(
      (await ledger('from=2026-02-01&to=2026-02-01')).items.map((row) => row.id),
      [fixtures.accountId],
    );
    const page = await ledger('limit=2&offset=2');
    assert.deepEqual([page.items.length, page.total, page.offset], [2, 5, 2]);
    assert.equal((await api('GET', '/payments?from=2026-02-02&to=2026-02-01')).status, 400);
    assert.equal((await api('GET', '/payments?method=BITCOIN')).status, 400);
    assert.equal((await api('GET', '/payments?kind=TIP')).status, 400);
    // Refunds are a kind of their own; this company has none.
    assert.deepEqual(
      [(await ledger('kind=REFUND')).total, (await ledger('status=REFUNDED')).totals.refundedCents],
      [0, 0],
    );
  });

  await t.test('only office users with pricing see the list, and only their company', async () => {
    assert.equal((await api('GET', '/payments', undefined, fieldCookie)).status, 403);
    assert.equal((await ledger('', foreignCookie)).total, 0);
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'VIEWER' });
    assert.equal((await ledger('', officeCookie)).total, 5, 'Viewers with pricing read payments');
    await ok('PUT', `/users/${users.office.id}/permissions`, {
      permissions: {
        clients: 'VIEW',
        requests: 'VIEW',
        quotes: 'VIEW',
        jobs: 'VIEW',
        invoices: 'VIEW',
        schedule: 'VIEW_ALL',
        timesheets: 'OWN',
        showPricing: false,
        payments: false,
        jobCosting: false,
        reports: false,
        clientCommunications: false,
      },
    });
    const denied = await api('GET', '/payments', undefined, officeCookie);
    assert.equal(denied.status, 403);
    assert.match(JSON.stringify(denied.data), /Show pricing permission required/);
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
  });
});
