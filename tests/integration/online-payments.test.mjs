import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHmac, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Online payments (docs/features/payments.md): a client pays an invoice online through the simulated gateway (PAYMENTS_MODE=simulated,
// which never moves money). The invoice payment is recorded only by the gateway's signed webhook over HTTP, or by
// reconciliation; the client's return records nothing.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Online-pay-verification-${randomUUID()}`;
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

async function start(env) {
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled', MAPS_SWEEP_INTERVAL_MS: '0', PAYMENTS_RECONCILE: 'off', ...env },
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
    if (server.exitCode !== null) throw new Error(`Payments API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Payments API readiness failed: ${logs}`);
  for (const [name, user] of Object.entries(users)) cookies[name] = await login(user);
}
async function stop() {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
}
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
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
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
const issued = async (unitPriceCents, title = 'Lawn care') => {
  const invoice = await ok('POST', '/invoices', {
    clientId: client.id,
    title: `${title} ${suffix}`,
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents }],
  });
  return ok('POST', `/invoices/${invoice.id}/mark-sent`, {});
};
const invoiceRow = (id) =>
  db.invoice.findUniqueOrThrow({ where: { id }, select: { status: true, paidCents: true, totalCents: true } });
const sessionOf = (redirectUrl) => new URL(redirectUrl).pathname.split('/').pop();

before(async () => {
  company = await db.company.create({
    data: { name: `Online payments ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({
    data: { name: `Other online payments ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const user = async (name, role, companyId = company.id) =>
    db.user.create({
      data: {
        name: `${name}-${suffix}`,
        role,
        companyId,
        active: true,
        passwordHash: await hashPassword(password),
        email: `online-${name}-${suffix}@example.invalid`,
      },
    });
  users = {
    admin: await user('admin', 'ADMIN'),
    office: await user('office', 'OFFICE'),
    field: await user('field', 'FIELD'),
    outsider: await user('outsider', 'ADMIN', other.id),
  };
  await start({ PAYMENTS_MODE: 'off' });
  client = await ok('POST', '/clients', {
    firstName: 'Asha',
    lastName: `Online ${suffix}`,
    email: `asha-${suffix}@example.invalid`,
  });
  token = new URLSearchParams(
    new URL((await ok('POST', `/clients/${client.id}/portal-access`, {})).url).hash.slice(1),
  ).get('token');
});
after(async () => {
  await stop();
  for (const row of [company, other])
    if (row)
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
  await db.$disconnect();
});

test('with payments off, nothing can be turned on and the client hub offers no online payment', async () => {
  assert.deepEqual(await ok('GET', '/online-payments/settings'), {
    mode: 'off',
    configured: false,
    provider: null,
    test: false,
    methods: { card: false, bank: false },
    acceptOnlinePayments: false,
  });
  const refused = await api('PUT', '/online-payments/settings', { acceptOnlinePayments: true });
  assert.deepEqual([refused.status, refused.data.code], [409, 'PAYMENTS_NOT_CONFIGURED']);
  assert.deepEqual((await portal('GET', '/portal/payment-options')).data, {
    onlinePayments: false,
    test: false,
    methods: { card: false, bank: false },
  });
  const invoice = await issued(5000);
  const pay = await portal('POST', `/portal/invoices/${invoice.id}/pay`, {});
  assert.deepEqual([pay.status, pay.data.code], [409, 'ONLINE_PAYMENTS_OFF']);
  assert.equal(
    (await api('GET', '/public/test-checkout/sim_anything', undefined, null)).status,
    404,
    'no test checkout outside simulated mode',
  );
});

test('only administrators change the setting; it needs the company to turn it on as well as a provider', async () => {
  await stop();
  await start({ PAYMENTS_MODE: 'simulated' });
  for (const name of ['office', 'field']) {
    assert.equal((await api('GET', '/online-payments/settings', undefined, cookies[name])).status, 403, name);
    assert.equal(
      (await api('PUT', '/online-payments/settings', { acceptOnlinePayments: true }, cookies[name])).status,
      403,
      name,
    );
  }
  assert.equal((await api('PUT', '/online-payments/settings', { acceptOnlinePayments: 'yes' })).status, 400);
  const invoice = await issued(5000);
  assert.equal(
    (await portal('POST', `/portal/invoices/${invoice.id}/pay`, {})).data.code,
    'ONLINE_PAYMENTS_OFF',
    'the provider alone is not enough',
  );
  const settings = await ok('PUT', '/online-payments/settings', { acceptOnlinePayments: true });
  assert.deepEqual(settings, {
    mode: 'simulated',
    configured: true,
    provider: 'simulated',
    test: true,
    methods: { card: true, bank: false },
    acceptOnlinePayments: true,
  });
  assert.ok(
    await db.auditLog.findFirst({
      where: { companyId: company.id, action: 'settings.online_payments_updated', actorId: users.admin.id },
    }),
  );
  assert.deepEqual((await portal('GET', '/portal/payment-options')).data, {
    onlinePayments: true,
    test: true,
    methods: { card: true, bank: false },
  });
});

test('paying online: the checkout records nothing, and the signed webhook records the payment once', async () => {
  const invoice = await issued(12500, 'Hedges');
  const started = await ok('POST', `/portal/invoices/${invoice.id}/pay`, {}, null, { 'x-portal-token': token });
  assert.deepEqual([started.amountCents, started.currency, started.test], [12500, 'INR', true]);
  assert.match(started.onlinePaymentId, /^op_[0-9a-f]{24}$/);
  const sessionId = sessionOf(started.redirectUrl);
  assert.equal(started.redirectUrl, `http://localhost:3100/test-checkout/${sessionId}`);
  assert.deepEqual(
    await invoiceRow(invoice.id),
    { status: 'ISSUED', paidCents: 0, totalCents: 12500 },
    'starting a checkout records no payment',
  );
  assert.equal((await portal('GET', `/portal/online-payments/${started.onlinePaymentId}`)).data.status, 'PENDING');
  // The test checkout page's view, and the tester's choice.
  const page = await ok('GET', `/public/test-checkout/${sessionId}`, undefined, null);
  assert.deepEqual(
    [page.amountCents, page.currency, page.status, page.description],
    [12500, 'INR', 'PENDING', `Online payments ${suffix} · Invoice #${invoice.number}`],
  );
  assert.equal(
    page.returnUrl,
    `http://localhost:3100/portal?payment=${started.onlinePaymentId}`,
    'the return address carries no client hub token',
  );
  const done = await ok('POST', `/public/test-checkout/${sessionId}/complete`, { choice: 'PAY' }, null);
  assert.deepEqual([done.outcome, done.sent], ['SUCCEEDED', true], 'the gateway delivered its webhook');
  assert.deepEqual(await invoiceRow(invoice.id), { status: 'PAID', paidCents: 12500, totalCents: 12500 });
  const online = await db.onlinePayment.findUniqueOrThrow({
    where: { id: started.onlinePaymentId },
    include: { payment: true, events: true },
  });
  assert.deepEqual(
    [online.status, online.method, online.payment.method, online.payment.amountCents, online.payment.idempotencyKey],
    ['SUCCEEDED', 'CARD', 'CARD', 12500, `online:${online.id}`],
  );
  assert.match(online.payment.reference, /^Paid online \(test gateway, no money moved\) · simpay_/);
  assert.deepEqual(
    online.events.map((event) => [event.type, event.outcome]),
    [['checkout.succeeded', 'APPLIED']],
  );
  for (const action of ['payment.online_started', 'payment.recorded', 'payment.online_received'])
    assert.ok(await db.auditLog.findFirst({ where: { companyId: company.id, action, actorId: null } }), action);
  const receipt = await db.outboxEvent.findFirstOrThrow({
    where: {
      companyId: company.id,
      type: 'payment.receipt_requested',
      payload: { path: ['paymentId'], equals: online.paymentId },
    },
  });
  assert.equal(receipt.payload.senderId, undefined, 'the system sent it, not a staff member');
  const view = (await portal('GET', `/portal/online-payments/${online.id}`)).data;
  assert.deepEqual(
    [view.status, view.paymentId, view.invoiceNumber, view.test],
    ['SUCCEEDED', online.paymentId, invoice.number, true],
  );
  // Staff see the attempt with the invoice.
  const listed = await ok('GET', `/invoices/${invoice.id}/online-payments`);
  assert.deepEqual(
    listed.map((row) => [row.id, row.status, row.amountCents, row.provider]),
    [[online.id, 'SUCCEEDED', 12500, 'simulated']],
  );
  // The payment it recorded says it was paid online through the test gateway, on the invoice and in the payments list.
  const paid = (await ok('GET', `/invoices/${invoice.id}`)).payments.find((row) => row.id === online.paymentId);
  assert.deepEqual([paid.paidOnline, paid.testPayment, 'onlinePayment' in paid], [true, true, false]);
  const ledgerRow = (await ok('GET', '/payments?kind=PAYMENT')).items.find((row) => row.id === online.paymentId);
  assert.deepEqual(
    [ledgerRow.kind, ledgerRow.method, ledgerRow.online, ledgerRow.test],
    ['PAYMENT', 'CARD', true, true],
  );
  // The invoice is paid, so there is nothing more to pay online.
  assert.equal((await portal('POST', `/portal/invoices/${invoice.id}/pay`, {})).data.code, 'NOTHING_TO_PAY');
});

test('a webhook is checked: a missing, wrong or broken signature is refused; declined and cancelled checkouts pay nothing', async () => {
  const invoice = await issued(3000, 'Gutters');
  const started = await ok('POST', `/portal/invoices/${invoice.id}/pay`, {}, null, { 'x-portal-token': token });
  const sessionId = sessionOf(started.redirectUrl);
  const forged = JSON.stringify({
    eventId: `forged-${suffix}`,
    type: 'checkout.succeeded',
    sessionId,
    outcome: 'SUCCEEDED',
    amountCents: 3000,
    currency: 'INR',
    method: 'CARD',
    providerPaymentId: 'x',
    failureCode: null,
  });
  const t = Math.floor(Date.now() / 1000);
  const wrong = `t=${t},v1=${createHmac('sha256', Buffer.alloc(32, 1)).update(`${t}.${forged}`).digest('hex')}`;
  for (const header of [{}, { 'x-simulated-signature': wrong }, { 'x-simulated-signature': 'garbage' }]) {
    const result = await api('POST', '/webhooks/payments/simulated', forged, null, header);
    assert.deepEqual([result.status, result.data.code], [400, 'BAD_SIGNATURE'], JSON.stringify(header));
  }
  assert.equal(
    (await api('POST', '/webhooks/payments/stripe', forged, null, { 'x-simulated-signature': wrong })).status,
    404,
    'no such provider here',
  );
  assert.deepEqual(
    await invoiceRow(invoice.id),
    { status: 'ISSUED', paidCents: 0, totalCents: 3000 },
    'a forged event pays nothing',
  );
  assert.equal(
    await db.paymentProviderEvent.count({ where: { eventId: `forged-${suffix}` } }),
    0,
    'and is not recorded',
  );
  // Declined by the tester: the online payment fails and nothing is paid.
  const declined = await ok('POST', `/public/test-checkout/${sessionId}/complete`, { choice: 'DECLINE' }, null);
  assert.equal(declined.outcome, 'FAILED');
  const failed = await db.onlinePayment.findUniqueOrThrow({ where: { id: started.onlinePaymentId } });
  assert.deepEqual([failed.status, failed.failureCode, failed.paymentId], ['FAILED', 'CARD_DECLINED', null]);
  assert.deepEqual(await invoiceRow(invoice.id), { status: 'ISSUED', paidCents: 0, totalCents: 3000 });
  // A finished checkout cannot be completed again.
  assert.equal(
    (await ok('POST', `/public/test-checkout/${sessionId}/complete`, { choice: 'PAY' }, null)).outcome,
    'FAILED',
  );
  assert.deepEqual(await invoiceRow(invoice.id), { status: 'ISSUED', paidCents: 0, totalCents: 3000 });
  // Cancelled at the checkout.
  const second = await ok('POST', `/portal/invoices/${invoice.id}/pay`, {}, null, { 'x-portal-token': token });
  assert.equal(
    (await ok('POST', `/public/test-checkout/${sessionOf(second.redirectUrl)}/complete`, { choice: 'CANCEL' }, null))
      .outcome,
    'CANCELED',
  );
  assert.equal(
    (await db.onlinePayment.findUniqueOrThrow({ where: { id: second.onlinePaymentId } })).status,
    'CANCELED',
  );
  for (const choice of ['MAYBE', undefined])
    assert.equal(
      (await api('POST', `/public/test-checkout/${sessionOf(second.redirectUrl)}/complete`, { choice }, null)).status,
      400,
    );
  assert.equal((await api('POST', '/public/test-checkout/sim_unknown/complete', { choice: 'PAY' }, null)).status, 404);
});

test('money taken after the balance changed waits for review instead of overpaying', async () => {
  const invoice = await issued(8000, 'Pool');
  const first = await ok('POST', `/portal/invoices/${invoice.id}/pay`, {}, null, { 'x-portal-token': token });
  const second = await ok('POST', `/portal/invoices/${invoice.id}/pay`, {}, null, { 'x-portal-token': token });
  // Staff record a part payment offline meanwhile.
  await ok('POST', `/invoices/${invoice.id}/payments`, {
    amountCents: 2000,
    method: 'CASH',
    idempotencyKey: `cash-${suffix}`,
  });
  assert.equal(
    (await ok('POST', `/public/test-checkout/${sessionOf(first.redirectUrl)}/complete`, { choice: 'PAY' }, null))
      .outcome,
    'SUCCEEDED',
  );
  const review = await db.onlinePayment.findUniqueOrThrow({ where: { id: first.onlinePaymentId } });
  assert.deepEqual([review.status, review.reviewReason, review.paymentId], ['REVIEW', 'BALANCE_CHANGED', null]);
  assert.deepEqual(
    await invoiceRow(invoice.id),
    { status: 'PARTIALLY_PAID', paidCents: 2000, totalCents: 8000 },
    'nothing applied',
  );
  assert.ok(
    await db.auditLog.findFirst({
      where: { companyId: company.id, action: 'payment.online_review', entityId: invoice.id },
    }),
  );
  assert.equal((await portal('GET', `/portal/online-payments/${first.onlinePaymentId}`)).data.status, 'REVIEW');
  // A fresh checkout is for the new balance.
  const third = await ok('POST', `/portal/invoices/${invoice.id}/pay`, {}, null, { 'x-portal-token': token });
  assert.equal(third.amountCents, 6000);
  void second;
});

test('a missed webhook is reconciled with the provider; access stays with the client and company', async () => {
  await stop();
  await start({ PAYMENTS_MODE: 'simulated', PAYMENTS_SIMULATED_WEBHOOKS: 'off' });
  // A new process: its gateway and secret are new, and the company setting stays on.
  token = new URLSearchParams(
    new URL((await ok('POST', `/clients/${client.id}/portal-access`, {})).url).hash.slice(1),
  ).get('token');
  const invoice = await issued(4000, 'Windows');
  const started = await ok('POST', `/portal/invoices/${invoice.id}/pay`, {}, null, { 'x-portal-token': token });
  const done = await ok(
    'POST',
    `/public/test-checkout/${sessionOf(started.redirectUrl)}/complete`,
    { choice: 'PAY' },
    null,
  );
  assert.deepEqual([done.outcome, done.sent], ['SUCCEEDED', false]);
  assert.deepEqual(
    await invoiceRow(invoice.id),
    { status: 'ISSUED', paidCents: 0, totalCents: 4000 },
    'no webhook, no payment yet',
  );
  assert.deepEqual(
    (await ok('GET', `/invoices/${invoice.id}/online-payments`)).map((row) => row.status),
    ['PENDING'],
  );
  // Reconciliation asks the provider (the gateway's sessions live in the server, so an administrator runs it there).
  assert.equal((await api('POST', '/online-payments/reconcile', {}, cookies.office)).status, 403);
  const run = await ok('POST', '/online-payments/reconcile', {});
  assert.ok(run.checked >= 1, JSON.stringify(run));
  assert.deepEqual(
    await invoiceRow(invoice.id),
    { status: 'PAID', paidCents: 4000, totalCents: 4000 },
    'reconciliation recorded it',
  );
  const reconciled = await db.onlinePayment.findUniqueOrThrow({
    where: { id: started.onlinePaymentId },
    include: { events: true },
  });
  assert.deepEqual([reconciled.status, reconciled.events.length], ['SUCCEEDED', 0], 'with no webhook event');
  // Earlier pending payments whose sessions this new gateway never knew, and that have not expired, stay pending.
  assert.equal((await ok('POST', '/online-payments/reconcile', {})).checked, 0, 'nothing left to check twice');
  // Another client's link, another company and a field user see none of it.
  const otherClient = await ok('POST', '/clients', { firstName: 'Bina', lastName: `Online ${suffix}` });
  const otherToken = new URLSearchParams(
    new URL((await ok('POST', `/clients/${otherClient.id}/portal-access`, {})).url).hash.slice(1),
  ).get('token');
  assert.equal(
    (await api('POST', `/portal/invoices/${invoice.id}/pay`, {}, null, { 'x-portal-token': otherToken })).status,
    404,
  );
  assert.equal(
    (
      await api('GET', `/portal/online-payments/${started.onlinePaymentId}`, undefined, null, {
        'x-portal-token': otherToken,
      })
    ).status,
    404,
  );
  assert.equal((await api('POST', `/portal/invoices/${invoice.id}/pay`, {})).status, 401, 'no client hub link');
  assert.equal((await api('GET', `/invoices/${invoice.id}/online-payments`, undefined, cookies.outsider)).status, 404);
  assert.equal((await api('GET', `/invoices/${invoice.id}/online-payments`, undefined, cookies.field)).status, 403);
  // An amount is accepted only on an invoice that allows partial payments
  // (tests/integration/partial-online-payments.test.mjs); this invoice is paid, so there is nothing to pay.
  const chosen = await portal('POST', `/portal/invoices/${invoice.id}/pay`, { amountCents: 1 });
  assert.deepEqual([chosen.status, chosen.data.code], [409, 'NOTHING_TO_PAY'], 'nothing left to pay');
  assert.equal(
    (await portal('POST', `/portal/invoices/${invoice.id}/pay`, { tip: 1 })).status,
    400,
    'nothing else is accepted',
  );
});

test('in the service: a repeated event is applied once, an unknown session is kept as such, a wrong amount waits for review', async () => {
  // The service in this process, with its own simulated gateway, so events can be signed with that gateway's secret.
  const saved = { mode: process.env.PAYMENTS_MODE, hooks: process.env.PAYMENTS_SIMULATED_WEBHOOKS };
  Object.assign(process.env, { PAYMENTS_MODE: 'simulated', PAYMENTS_SIMULATED_WEBHOOKS: 'off' });
  try {
    const { OnlinePaymentsService } = require('../../apps/api/dist/payments/online-payments.service.js');
    const { signWebhook } = require('../../apps/api/dist/payments/payment-provider.js');
    const service = new OnlinePaymentsService(db);
    const access = { companyId: company.id, clientId: client.id };
    const signed = (event) => {
      const body = Buffer.from(JSON.stringify(event));
      return [body, { 'x-simulated-signature': signWebhook(service.provider.secret, body, new Date()) }];
    };
    const invoice = await issued(2500, 'Shed');
    const started = await service.checkout(access, invoice.id);
    const event = {
      eventId: `evt-${suffix}`,
      type: 'checkout.succeeded',
      sessionId: sessionOf(started.redirectUrl),
      outcome: 'SUCCEEDED',
      amountCents: 2500,
      currency: 'INR',
      method: 'CARD',
      providerPaymentId: 'simpay_inproc',
      failureCode: null,
    };
    assert.deepEqual(await service.webhook('simulated', ...signed(event)), { received: true, outcome: 'APPLIED' });
    assert.deepEqual(
      await service.webhook('simulated', ...signed(event)),
      { received: true, duplicate: true },
      'a provider retry of the same event',
    );
    assert.deepEqual(await invoiceRow(invoice.id), { status: 'PAID', paidCents: 2500, totalCents: 2500 }, 'paid once');
    assert.equal(await db.payment.count({ where: { invoiceId: invoice.id } }), 1);
    const unknown = await service.webhook(
      'simulated',
      ...signed({ ...event, eventId: `evt-unknown-${suffix}`, sessionId: `sim_${'f'.repeat(32)}` }),
    );
    assert.deepEqual(unknown, { received: true, outcome: 'UNKNOWN_SESSION' });
    const kept = await db.paymentProviderEvent.findUniqueOrThrow({
      where: { provider_eventId: { provider: 'simulated', eventId: `evt-unknown-${suffix}` } },
    });
    assert.deepEqual([kept.onlinePaymentId, kept.outcome], [null, 'UNKNOWN_SESSION']);
    assert.match(kept.payloadSha256, /^[0-9a-f]{64}$/);
    // The provider confirms another amount than the checkout asked for.
    const other = await issued(9000, 'Fence');
    const second = await service.checkout(access, other.id);
    const mismatch = await service.webhook(
      'simulated',
      ...signed({
        ...event,
        eventId: `evt-mismatch-${suffix}`,
        sessionId: sessionOf(second.redirectUrl),
        amountCents: 100,
      }),
    );
    assert.equal(mismatch.outcome, 'REVIEW');
    const review = await db.onlinePayment.findUniqueOrThrow({ where: { id: second.onlinePaymentId } });
    assert.deepEqual([review.status, review.reviewReason], ['REVIEW', 'AMOUNT_MISMATCH']);
    assert.deepEqual(await invoiceRow(other.id), { status: 'ISSUED', paidCents: 0, totalCents: 9000 });
    // A finished online payment ignores later events.
    const late = await service.webhook(
      'simulated',
      ...signed({
        ...event,
        eventId: `evt-late-${suffix}`,
        sessionId: sessionOf(second.redirectUrl),
        outcome: 'FAILED',
      }),
    );
    assert.equal(late.outcome, 'IGNORED');
    assert.equal(
      (await db.onlinePayment.findUniqueOrThrow({ where: { id: second.onlinePaymentId } })).status,
      'REVIEW',
    );
    await assert.rejects(service.webhook('simulated', Buffer.from(JSON.stringify(event)), {}), /SIGNATURE/);
  } finally {
    for (const [key, value] of [
      ['PAYMENTS_MODE', saved.mode],
      ['PAYMENTS_SIMULATED_WEBHOOKS', saved.hooks],
    ])
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }
});
