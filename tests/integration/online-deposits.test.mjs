import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// A client pays an approved quote's
// deposit still to collect in the client hub, through the simulated gateway (no money moves). The deposit is recorded
// only when the gateway's signed webhook confirms it.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Online-deposit-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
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
const transition = (quote, action) => ok('POST', `/quotes/${quote.id}/transition`, { action });
async function quoteWithDeposit(totalCents, deposit, approve = true) {
  const quote = await ok('POST', '/quotes', {
    clientId: client.id,
    title: `Deposit quote ${key().slice(0, 6)}`,
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: totalCents }],
    deposit,
  });
  await transition(quote, 'send');
  if (approve) await transition(quote, 'approve');
  return quote;
}
const pay = async (quote, choice = 'PAY') => {
  const started = await portal('POST', `/portal/quotes/${quote.id}/pay-deposit`, {});
  assert.equal(started.status, 200, JSON.stringify(started.data));
  const done = await ok(
    'POST',
    `/public/test-checkout/${sessionOf(started.data.redirectUrl)}/complete`,
    { choice },
    null,
  );
  return { started: started.data, done };
};
const portalQuote = async (quote) => (await portal('GET', '/portal')).data.quotes.find((row) => row.id === quote.id);

before(async () => {
  company = await db.company.create({
    data: { name: `Online deposits ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata', acceptOnlinePayments: true },
  });
  other = await db.company.create({
    data: { name: `Other online deposits ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const user = async (name, role, companyId = company.id) =>
    db.user.create({
      data: {
        name: `${name}-${suffix}`,
        role,
        companyId,
        active: true,
        passwordHash: await hashPassword(password),
        email: `online-deposit-${name}-${suffix}@example.invalid`,
      },
    });
  users = {
    admin: await user('admin', 'ADMIN'),
    field: await user('field', 'FIELD'),
    outsider: await user('outsider', 'ADMIN', other.id),
  };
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
    if (server.exitCode !== null) throw new Error(`Online deposits API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Online deposits API readiness failed: ${logs}`);
  for (const [name, row] of Object.entries(users)) cookies[name] = await login(row);
  client = await ok('POST', '/clients', {
    firstName: 'Noor',
    lastName: `Deposit ${suffix}`,
    email: `noor-${suffix}@example.invalid`,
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
  for (const row of [company, other])
    if (row)
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
  await db.$disconnect();
});

test("an approved quote's deposit is paid online once, and recorded as a card deposit only by the gateway's webhook", async () => {
  const quote = await quoteWithDeposit(20000, { kind: 'PERCENT', value: 2500 });
  assert.deepEqual([(await portalQuote(quote)).depositCents, (await portalQuote(quote)).depositPaidCents], [5000, 0]);
  const started = await portal('POST', `/portal/quotes/${quote.id}/pay-deposit`, {});
  assert.deepEqual(
    [started.status, started.data.amountCents, started.data.currency, started.data.test],
    [200, 5000, 'INR', true],
  );
  assert.equal(await db.deposit.count({ where: { quoteId: quote.id } }), 0, 'starting a checkout records nothing');
  const sessionId = sessionOf(started.data.redirectUrl);
  const page = await ok('GET', `/public/test-checkout/${sessionId}`, undefined, null);
  assert.deepEqual(
    [page.amountCents, page.description],
    [5000, `Online deposits ${suffix} · Deposit for quote #${quote.number}`],
  );
  const done = await ok('POST', `/public/test-checkout/${sessionId}/complete`, { choice: 'PAY' }, null);
  assert.deepEqual([done.outcome, done.sent], ['SUCCEEDED', true]);
  const online = await db.onlinePayment.findUniqueOrThrow({
    where: { id: started.data.onlinePaymentId },
    include: { deposit: true, events: true },
  });
  assert.deepEqual(
    [
      online.status,
      online.invoiceId,
      online.quoteId,
      online.deposit.amountCents,
      online.deposit.method,
      online.deposit.quoteId,
      online.deposit.idempotencyKey,
    ],
    ['SUCCEEDED', null, quote.id, 5000, 'CARD', quote.id, `online:${online.id}`],
  );
  assert.match(online.deposit.reference, /^Paid online \(test gateway, no money moved\) · simpay_/);
  assert.deepEqual(
    online.events.map((event) => [event.type, event.outcome]),
    [['checkout.succeeded', 'APPLIED']],
  );
  for (const action of ['payment.online_started', 'deposit.recorded', 'payment.online_received'])
    assert.ok(await db.auditLog.findFirst({ where: { companyId: company.id, action, actorId: null } }), action);
  const receipt = await db.outboxEvent.findFirstOrThrow({
    where: {
      companyId: company.id,
      type: 'deposit.receipt_requested',
      payload: { path: ['depositId'], equals: online.depositId },
    },
  });
  assert.equal(receipt.payload.senderId, undefined, 'the system sent it, not a staff member');
  // The client's view: the return message's facts, and the deposit paid.
  const view = (await portal('GET', `/portal/online-payments/${online.id}`)).data;
  assert.deepEqual(
    [view.kind, view.status, view.quoteNumber, view.invoiceNumber, view.depositId, view.test],
    ['DEPOSIT', 'SUCCEEDED', quote.number, null, online.depositId, true],
  );
  assert.equal((await portalQuote(quote)).depositPaidCents, 5000);
  const again = await portal('POST', `/portal/quotes/${quote.id}/pay-deposit`, {});
  assert.deepEqual([again.status, again.data.code], [409, 'NOTHING_TO_PAY']);
  // Staff: the quote's online payments, the deposit as credit, paid online so neither edited nor voided.
  const listed = await ok('GET', `/quotes/${quote.id}/online-payments`);
  assert.deepEqual(
    listed.map((row) => [row.id, row.status, row.amountCents, row.depositId]),
    [[online.id, 'SUCCEEDED', 5000, online.depositId]],
  );
  const billing = await ok('GET', `/clients/${client.id}/billing`);
  const deposit = billing.deposits.find((row) => row.id === online.depositId);
  assert.deepEqual([billing.creditCents, deposit.paidOnline, deposit.testPayment], [5000, true, true]);
  // Online payments in the payments list too.
  const depositRow = (await ok('GET', '/payments?kind=DEPOSIT')).items.find((row) => row.id === online.depositId);
  assert.deepEqual([depositRow.online, depositRow.test], [true, true]);
  const edit = await api('PATCH', `/deposits/${deposit.id}`, { version: 1, method: 'CASH' });
  assert.deepEqual([edit.status, edit.data.message], [409, 'A deposit paid online cannot be edited']);
  const voiding = await api('POST', `/deposits/${deposit.id}/void`, { reason: 'RECORDED_IN_ERROR' });
  assert.deepEqual(
    [voiding.status, voiding.data.message],
    [409, 'A deposit paid online is not voided; record a refund once the money is returned'],
  );
  assert.equal(await db.deposit.count({ where: { quoteId: quote.id } }), 1, 'one deposit for the one payment');
});

test('only an approved quote with a deposit still to collect; a declined payment records nothing; a changed deposit waits for review', async () => {
  const awaiting = await quoteWithDeposit(10000, { kind: 'FIXED', value: 3000 }, false);
  const early = await portal('POST', `/portal/quotes/${awaiting.id}/pay-deposit`, {});
  assert.deepEqual([early.status, early.data.code], [409, 'NOTHING_TO_PAY'], 'not before approval');
  const none = await quoteWithDeposit(10000, undefined);
  assert.equal(
    (await portal('POST', `/portal/quotes/${none.id}/pay-deposit`, {})).data.code,
    'NOTHING_TO_PAY',
    'no deposit required',
  );
  assert.equal(
    (await portal('POST', `/portal/quotes/${none.id}/pay-deposit`, { amountCents: 100 })).status,
    400,
    'the client cannot choose the amount',
  );
  // Part already recorded offline: the rest is asked for.
  const partly = await quoteWithDeposit(10000, { kind: 'FIXED', value: 4000 });
  await ok('POST', `/quotes/${partly.id}/deposits`, { amountCents: 1500, method: 'CASH', idempotencyKey: key() });
  const declined = await pay(partly, 'DECLINE');
  assert.equal(declined.started.amountCents, 2500);
  assert.equal(
    (await db.onlinePayment.findUniqueOrThrow({ where: { id: declined.started.onlinePaymentId } })).status,
    'FAILED',
  );
  assert.equal(await db.deposit.count({ where: { quoteId: partly.id } }), 1, 'a declined payment records nothing');
  // Staff record the rest offline while the client is on the payment page: the confirmed payment waits for review.
  const started = await portal('POST', `/portal/quotes/${partly.id}/pay-deposit`, {});
  await ok('POST', `/quotes/${partly.id}/deposits`, {
    amountCents: 2500,
    method: 'BANK_TRANSFER',
    idempotencyKey: key(),
  });
  await ok('POST', `/public/test-checkout/${sessionOf(started.data.redirectUrl)}/complete`, { choice: 'PAY' }, null);
  const review = await db.onlinePayment.findUniqueOrThrow({ where: { id: started.data.onlinePaymentId } });
  assert.deepEqual([review.status, review.reviewReason, review.depositId], ['REVIEW', 'DEPOSIT_CHANGED', null]);
  assert.equal(await db.deposit.count({ where: { quoteId: partly.id } }), 2, 'nothing applied automatically');
  assert.equal((await portal('GET', `/portal/online-payments/${review.id}`)).data.status, 'REVIEW');
  // Who sees what: another client, field users, another company.
  const otherClient = await ok('POST', '/clients', {
    firstName: 'Omar',
    lastName: `Other ${suffix}`,
    email: `omar-${suffix}@example.invalid`,
  });
  const otherToken = new URLSearchParams(
    new URL((await ok('POST', `/clients/${otherClient.id}/portal-access`, {})).url).hash.slice(1),
  ).get('token');
  const fresh = await quoteWithDeposit(10000, { kind: 'FIXED', value: 1000 });
  assert.equal(
    (await api('POST', `/portal/quotes/${fresh.id}/pay-deposit`, {}, null, { 'x-portal-token': otherToken })).status,
    404,
  );
  assert.equal(
    (await api('GET', `/portal/online-payments/${review.id}`, undefined, null, { 'x-portal-token': otherToken }))
      .status,
    404,
  );
  assert.equal((await api('GET', `/quotes/${partly.id}/online-payments`, undefined, cookies.field)).status, 403);
  assert.equal((await api('GET', `/quotes/${partly.id}/online-payments`, undefined, cookies.outsider)).status, 404);
  // payment states: the payments list shows the attempts that did not succeed, and counts none as received.
  const pending = (await portal('POST', `/portal/quotes/${fresh.id}/pay-deposit`, {})).data;
  const before = await ok('GET', '/payments?status=RECORDED');
  const online = await ok('GET', '/payments?kind=ONLINE');
  const view = (id) => online.items.find((row) => row.id === id);
  assert.deepEqual(
    [view(declined.started.onlinePaymentId).status, view(review.id).status, view(pending.onlinePaymentId).status],
    ['FAILED', 'REVIEW', 'PENDING'],
  );
  assert.deepEqual(
    (({ kind, quoteNumber, appliedTo, amountCents, method }) => [kind, quoteNumber, appliedTo, amountCents, method])(
      view(review.id),
    ),
    ['ONLINE', partly.number, [], 2500, 'CARD'],
  );
  assert.ok(
    !online.items.some((row) => row.status === 'SUCCEEDED'),
    'a succeeded attempt is its deposit, not an extra row',
  );
  assert.ok(
    online.items.every((row) => row.online === true && row.test === true),
    'attempts are online, through the test gateway here',
  );
  assert.deepEqual(
    [online.totals.reviewCents, online.totals.pendingCents, online.totals.recordedCents],
    [2500, 1000, 0],
  );
  assert.deepEqual(
    (await ok('GET', '/payments?status=FAILED')).items.map((row) => row.id),
    [declined.started.onlinePaymentId],
  );
  assert.ok(
    (await ok('GET', '/payments')).items.some((row) => row.id === review.id),
    'listed with everything else',
  );
  assert.equal(
    (await ok('GET', '/payments?status=RECORDED')).totals.recordedCents,
    before.totals.recordedCents,
    'money received is unchanged',
  );
  assert.equal((await api('GET', '/payments?status=SUCCEEDED')).status, 400);
  // With online payments off for the company, nothing starts.
  await db.company.update({ where: { id: company.id }, data: { acceptOnlinePayments: false } });
  assert.equal((await portal('POST', `/portal/quotes/${fresh.id}/pay-deposit`, {})).data.code, 'ONLINE_PAYMENTS_OFF');
  await db.company.update({ where: { id: company.id }, data: { acceptOnlinePayments: true } });
});
