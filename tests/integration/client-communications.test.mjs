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
const password = `Client-communications-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users,
  cookies = {},
  clients = {},
  records = {};
async function api(method, path, body, cookie = cookies.admin) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, cookie = cookies.admin) {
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
const lines = [{ name: 'Gutter clean', quantity: 1, unitPriceCents: 12000 }];
// Events are listed newest first; spacing their creation times keeps the expected order exact.
let clock = Date.now() - 4 * 3600_000;
const later = () => new Date((clock += 60_000));
async function latestEvent(type) {
  return db.outboxEvent.findFirst({ where: { companyId: company.id, type }, orderBy: { createdAt: 'desc' } });
}
async function stamp(type) {
  const event = await latestEvent(type);
  return db.outboxEvent.update({ where: { id: event.id }, data: { createdAt: later() } });
}
async function insert(type, payload) {
  return db.outboxEvent.create({ data: { companyId: company.id, type, payload, createdAt: later() } });
}

before(async () => {
  company = await db.company.create({
    data: { name: `Client communications verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({
    data: { name: `Other company ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  users = {
    admin: await user('cc-admin', 'ADMIN'),
    office: await user('cc-office', 'OFFICE'),
    quiet: await user('cc-quiet', 'OFFICE'),
    field: await user('cc-field', 'FIELD'),
  };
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
    if (server.exitCode !== null) throw new Error(`Client communications API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Client communications API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
  // An office user (Manager preset) and one without Client communications.
  await ok('PUT', `/users/${users.quiet.id}/permissions`, {
    permissions: {
      clients: 'EDIT',
      requests: 'EDIT',
      quotes: 'EDIT',
      jobs: 'EDIT',
      invoices: 'EDIT',
      schedule: 'EDIT_ALL',
      timesheets: 'OWN',
      showPricing: true,
      payments: true,
      jobCosting: false,
      reports: false,
      clientCommunications: false,
    },
  });
  clients.main = await ok('POST', '/clients', {
    name: `Communications client ${suffix}`,
    email: `cc-main-${suffix}@example.invalid`,
  });
  await ok('POST', `/clients/${clients.main.id}/contacts`, {
    name: 'Accounts',
    email: `cc-accounts-${suffix}@example.invalid`,
    isBillingContact: true,
  });
  clients.neighbour = await ok('POST', '/clients', {
    name: `Neighbour client ${suffix}`,
    email: `cc-neighbour-${suffix}@example.invalid`,
  });
  clients.foreign = await db.client.create({
    data: { companyId: other.id, name: `Foreign client ${suffix}`, email: `cc-foreign-${suffix}@example.invalid` },
  });
  // Real sends: a quote and an invoice for the client, and a quote for another client.
  records.quote = await ok('POST', '/quotes', {
    clientId: clients.main.id,
    title: `Gutters ${suffix}`,
    lineItems: lines,
  });
  await ok('POST', `/quotes/${records.quote.id}/transition`, { action: 'send' });
  records.quoteSend = await stamp('quote.send_requested');
  records.invoice = await ok('POST', '/invoices', {
    clientId: clients.main.id,
    title: `Gutters invoice ${suffix}`,
    lineItems: lines,
  });
  await ok('POST', `/invoices/${records.invoice.id}/issue`, {});
  records.invoiceSend = await stamp('invoice.send_requested');
  const neighbourQuote = await ok('POST', '/quotes', {
    clientId: clients.neighbour.id,
    title: `Neighbour ${suffix}`,
    lineItems: lines,
  });
  await ok('POST', `/quotes/${neighbourQuote.id}/transition`, { action: 'send' });
  records.neighbourSend = await stamp('quote.send_requested');
  await ok('POST', `/clients/${clients.main.id}/statement/email`, { range: 'LIFETIME' });
  records.statement = await stamp('client.statement_requested');
  // Events other flows queue, referencing this client's records; and staff notices about the same quote.
  records.request = await ok('POST', '/requests', { clientId: clients.main.id, title: `Hedge request ${suffix}` });
  records.booking = await insert('request.booking_confirmed', { requestId: records.request.id });
  records.automation = await insert('automation.notify', {
    runId: 'run-1',
    entity: 'INVOICE',
    entityId: records.invoice.id,
    subject: 'A note about your invoice',
    message: 'Thanks.',
  });
  records.staffReply = await insert('quote.reply_notification', { quoteId: records.quote.id, kind: 'APPROVED' });
  records.staffRequest = await insert('request.form_submitted', { requestId: records.request.id });
  records.neighbourStatement = await insert('client.statement_requested', {
    clientId: clients.neighbour.id,
    range: 'LIFETIME',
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

// docs/features/client-lifecycle.md.
test('clients: the communication history and last communication', async (t) => {
  await t.test(
    'a client lists the emails queued for it, newest first, without staff notices or other clients',
    async () => {
      const result = await ok('GET', `/clients/${clients.main.id}/communications`);
      assert.deepEqual(
        result.items.map((item) => item.type),
        [
          'automation.notify',
          'request.booking_confirmed',
          'client.statement_requested',
          'invoice.send_requested',
          'quote.send_requested',
        ],
      );
      const [automation, booking, statement, invoice, quote] = result.items;
      assert.deepEqual(quote.reference, {
        kind: 'QUOTE',
        id: records.quote.id,
        number: records.quote.number,
        title: `Gutters ${suffix}`,
      });
      assert.deepEqual(
        quote.recipients.sort(),
        [`cc-accounts-${suffix}@example.invalid`, `cc-main-${suffix}@example.invalid`],
        'the recipients recorded when it was sent',
      );
      assert.deepEqual(
        [invoice.reference.kind, invoice.reference.id, invoice.reference.number],
        ['INVOICE', records.invoice.id, records.invoice.number],
      );
      assert.deepEqual([statement.reference.kind, statement.reference.id], ['CLIENT', null]);
      assert.deepEqual([booking.reference.kind, booking.reference.id], ['REQUEST', records.request.id]);
      assert.deepEqual(
        [automation.reference.kind, automation.reference.id, automation.subject],
        ['INVOICE', records.invoice.id, 'A note about your invoice'],
      );
      assert.deepEqual(
        result.items.map((item) => item.status),
        ['PENDING', 'PENDING', 'PENDING', 'PENDING', 'PENDING'],
      );
      assert.equal(result.lastSent, null, 'nothing has been captured yet');
      assert.equal(result.hasMore, false);
      const neighbour = await ok('GET', `/clients/${clients.neighbour.id}/communications`);
      assert.deepEqual(
        neighbour.items.map((item) => item.id),
        [records.neighbourStatement.id, records.neighbourSend.id],
      );
    },
  );

  await t.test('the last communication is the latest captured email, and failures carry their reason', async () => {
    const captured = (event, minutes) =>
      db.outboxEvent.update({
        where: { id: event.id },
        data: { status: 'DELIVERED_LOCAL', attempts: 1, processedAt: new Date(Date.now() - minutes * 60_000) },
      });
    await captured(records.quoteSend, 30);
    await captured(records.invoiceSend, 20);
    await db.outboxEvent.update({
      where: { id: records.statement.id },
      data: { status: 'FAILED', attempts: 5, lastError: 'CLIENT_EMAIL_MISSING_OR_INVALID' },
    });
    const result = await ok('GET', `/clients/${clients.main.id}/communications`);
    assert.equal(result.lastSent.id, records.invoiceSend.id);
    const statement = result.items.find((item) => item.id === records.statement.id);
    assert.deepEqual([statement.status, statement.error], ['FAILED', 'CLIENT_EMAIL_MISSING_OR_INVALID']);
    assert.equal(result.items.find((item) => item.id === records.quoteSend.id).error, null);
    // A pending event's last error (from an earlier retry) is not shown.
    await db.outboxEvent.update({ where: { id: records.booking.id }, data: { lastError: 'SMTP_TIMEOUT' } });
    assert.equal(
      (await ok('GET', `/clients/${clients.main.id}/communications`)).items.find(
        (item) => item.id === records.booking.id,
      ).error,
      null,
    );
    // A later capture becomes the last communication even though it was queued earlier.
    await captured(records.quoteSend, 5);
    assert.equal((await ok('GET', `/clients/${clients.main.id}/communications`)).lastSent.id, records.quoteSend.id);
  });

  await t.test(
    "Client communications is required; field users, unknown and other companies' clients are refused",
    async () => {
      assert.equal(
        (await ok('GET', `/clients/${clients.main.id}/communications`, undefined, cookies.office)).items.length,
        5,
        'the Manager preset includes it',
      );
      const quiet = await api('GET', `/clients/${clients.main.id}/communications`, undefined, cookies.quiet);
      assert.deepEqual([quiet.status, quiet.data.message], [403, 'Client communications permission required']);
      assert.equal(
        (await api('GET', `/clients/${clients.main.id}/communications`, undefined, cookies.field)).status,
        403,
      );
      assert.equal((await api('GET', '/clients/missing-client/communications')).status, 404);
      assert.equal((await api('GET', `/clients/${clients.foreign.id}/communications`)).status, 404);
    },
  );

  await t.test('the list holds the latest 100 and says there are more', async () => {
    await db.outboxEvent.createMany({
      data: Array.from({ length: 100 }, () => ({
        companyId: company.id,
        type: 'client.statement_requested',
        payload: { clientId: clients.main.id, range: 'LIFETIME' },
        status: 'CANCELED',
        createdAt: later(),
      })),
    });
    const result = await ok('GET', `/clients/${clients.main.id}/communications`);
    assert.deepEqual([result.items.length, result.hasMore, result.lastSent.id], [100, true, records.quoteSend.id]);
    assert.equal(
      result.items.every((item) => item.type === 'client.statement_requested'),
      true,
      'the newest first',
    );
  });
});
