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
const password = `Statement-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  users,
  worker,
  client,
  fx;
const delivered = [];
const key = () => randomUUID();
async function api(method, path, body, cookie = adminCookie) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const type = response.headers.get('content-type') ?? '';
  if (type.includes('application/pdf'))
    return { status: response.status, type, data: Buffer.from(await response.arrayBuffer()) };
  const raw = await response.text();
  let data = raw;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: response.status, type, data };
}
async function ok(method, path, body, cookie = adminCookie) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 400)}`,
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
async function issued(cents) {
  const invoice = await ok('POST', '/invoices', {
    clientId: client.id,
    title: `Statement invoice ${cents}`,
    lineItems: [line(cents)],
  });
  await ok('POST', `/invoices/${invoice.id}/issue`, {});
  return invoice;
}
const depositId = (result) => result.deposit?.id ?? result.id;

before(async () => {
  company = await db.company.create({
    data: { name: `Statement verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  // These cases read statement lines in time order; newest first (the default) is covered by statement-settings.test.mjs.
  await db.invoicingSettings.upsert({
    where: { companyId: company.id },
    create: { companyId: company.id, statementOrder: 'OLDEST_FIRST' },
    update: { statementOrder: 'OLDEST_FIRST' },
  });
  const foreign = await db.company.create({ data: { name: `Statement isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, outsider] = await Promise.all([
    user('stmt-admin', 'ADMIN'),
    user('stmt-office', 'OFFICE'),
    user('stmt-field', 'FIELD'),
    user('stmt-outsider', 'ADMIN', foreign.id),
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
    if (server.exitCode !== null) throw new Error(`Statement API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Statement API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
  client = await ok('POST', '/clients', { name: `Rowan Accounts ${suffix}`, email: `rowan-${suffix}@example.invalid` });
  const property = await ok('POST', `/clients/${client.id}/properties`, {
    name: 'Depot',
    address: '9 Depot Road',
    city: 'Chennai',
  });
  await ok('POST', `/clients/${client.id}/contacts`, {
    name: 'Accounts',
    email: `accounts-${suffix}@example.invalid`,
    isBillingContact: true,
  });
  await ok('POST', `/clients/${client.id}/contacts`, {
    name: 'Depot only',
    email: `depot-${suffix}@example.invalid`,
    isBillingContact: true,
    propertyIds: [property.id],
  });
  // 1 Jan deposit on account → first invoice paid from it (balance back to zero) → later invoices, a payment, a bad debt,
  // a deposit held for a draft, and a voided deposit that never counts.
  const d1 = depositId(
    await ok('POST', `/clients/${client.id}/deposits`, {
      amountCents: 3000,
      method: 'CASH',
      receivedAt: '2026-01-05T06:00:00.000Z',
      idempotencyKey: key(),
    }),
  );
  const d2 = depositId(
    await ok('POST', `/clients/${client.id}/deposits`, {
      amountCents: 1000,
      method: 'CHECK',
      reference: 'held-77',
      receivedAt: '2026-01-06T06:00:00.000Z',
      idempotencyKey: key(),
    }),
  );
  const d3 = depositId(
    await ok('POST', `/clients/${client.id}/deposits`, {
      amountCents: 500,
      method: 'CASH',
      receivedAt: '2026-01-07T06:00:00.000Z',
      idempotencyKey: key(),
    }),
  );
  await ok('POST', `/deposits/${d3}/void`, { reason: 'DUPLICATE' });
  const first = await issued(3000);
  await ok('POST', `/invoices/${first.id}/deposits`, { depositId: d1, amountCents: 3000, idempotencyKey: key() });
  const second = await issued(10000);
  await ok('POST', `/invoices/${second.id}/payments`, {
    amountCents: 4000,
    method: 'BANK_TRANSFER',
    reference: 'neft-12',
    idempotencyKey: key(),
  });
  const third = await issued(2000);
  await ok('POST', `/invoices/${third.id}/bad-debt`, {});
  const draft = await ok('POST', '/invoices', {
    clientId: client.id,
    title: 'Draft with deposit',
    lineItems: [line(1500)],
  });
  await ok('POST', `/invoices/${draft.id}/deposits`, { depositId: d2, amountCents: 1000, idempotencyKey: key() });
  fx = { d1, d2, d3, first, second, third, draft };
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

test('client statements', async (t) => {
  await t.test('the lifetime statement runs a balance that closes at the profile balance', async () => {
    const statement = await ok('GET', `/clients/${client.id}/statement`);
    const billing = await ok('GET', `/clients/${client.id}/billing`);
    assert.equal(statement.closingCents, billing.balanceCents, 'Statement and profile agree');
    assert.equal(statement.closingCents, 6000);
    assert.deepEqual(
      statement.lines.map((line) => [line.kind, line.chargeCents, line.creditCents, line.balanceCents]),
      [
        ['DEPOSIT', 0, 3000, -3000],
        ['DEPOSIT', 0, 0, -3000],
        ['INVOICE', 3000, 0, 0],
        ['INVOICE', 10000, 0, 10000],
        ['PAYMENT', 0, 4000, 6000],
        ['INVOICE', 2000, 0, 8000],
        ['BAD_DEBT', 0, 2000, 6000],
      ],
    );
    assert.match(statement.lines[1].description, /held for draft invoice #\d+ until it is issued/);
    assert.match(
      statement.lines[4].description,
      new RegExp(`Payment for invoice #${fx.second.number} \\(bank transfer, ref\\. neft-12\\)`),
    );
    assert.equal(
      statement.lines.some((line) => line.description.includes('Draft with deposit')),
      false,
      'Drafts never charge the client',
    );
    assert.equal(statement.lines.filter((line) => line.kind === 'DEPOSIT').length, 2, 'Voided deposits never count');
    assert.deepEqual(
      [statement.openingCents, statement.totals, statement.closingLabel],
      [0, { chargeCents: 15000, creditCents: 9000 }, 'Balance due'],
    );
  });

  await t.test('since the last zero balance, and from a date with the balance brought forward', async () => {
    const sinceZero = await ok('GET', `/clients/${client.id}/statement?range=SINCE_ZERO`);
    assert.deepEqual(
      [sinceZero.openingCents, sinceZero.lines.map((line) => line.kind), sinceZero.closingCents],
      [0, ['INVOICE', 'PAYMENT', 'INVOICE', 'BAD_DEBT'], 6000],
    );
    const fromSixth = await ok('GET', `/clients/${client.id}/statement?range=FROM&from=2026-01-06`);
    assert.deepEqual([fromSixth.openingCents, fromSixth.lines.length, fromSixth.closingCents], [-3000, 6, 6000]);
    const future = await ok('GET', `/clients/${client.id}/statement?range=FROM&from=2099-01-01`);
    assert.deepEqual([future.openingCents, future.lines.length, future.closingCents], [6000, 0, 6000]);
    assert.equal((await api('GET', `/clients/${client.id}/statement?range=FROM`)).status, 400);
    assert.equal((await api('GET', `/clients/${client.id}/statement?range=YEARLY`)).status, 400);
  });

  await t.test('the PDF downloads and the emailed statement attaches it for account-wide recipients', async () => {
    const pdf = await api('GET', `/clients/${client.id}/statement/pdf?range=SINCE_ZERO`);
    assert.equal(pdf.status, 200);
    assert.match(pdf.type, /application\/pdf/);
    assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');
    assert.ok(pdf.data.length > 2000);
    const queued = await ok('POST', `/clients/${client.id}/statement/email`, { range: 'LIFETIME' });
    assert.deepEqual(queued, { queued: true, closingCents: 6000 });
    const [event] = await db.outboxEvent.findMany({
      where: { companyId: company.id, type: 'client.statement_requested' },
    });
    assert.equal(await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), event.id), true);
    const message = delivered.at(-1);
    assert.deepEqual(
      [...message.to].sort(),
      [`accounts-${suffix}@example.invalid`, `rowan-${suffix}@example.invalid`],
      'Property-only contacts do not receive whole-account statements',
    );
    assert.match(message.subject, /Account statement from Statement verification/);
    assert.match(message.text, /Balance due: INR 60\.00/);
    assert.equal(message.attachments.length, 1);
    assert.match(message.attachments[0].filename, /^statement-rowan-accounts-[a-z0-9-]+-\d{4}-\d{2}-\d{2}\.pdf$/);
    assert.equal(message.attachments[0].content.subarray(0, 5).toString(), '%PDF-');
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'client.statement_emailed' },
    });
    assert.equal(audit.metadata.closingCents, 6000);
    const silent = await ok('POST', '/clients', { name: `No email ${suffix}` });
    assert.equal((await api('POST', `/clients/${silent.id}/statement/email`, {})).status, 409);
  });

  await t.test('permissions and company scope', async () => {
    assert.equal((await api('GET', `/clients/${client.id}/statement`, undefined, fieldCookie)).status, 403);
    assert.equal((await api('GET', `/clients/${client.id}/statement`, undefined, foreignCookie)).status, 404);
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'VIEWER' });
    assert.equal(
      (await ok('GET', `/clients/${client.id}/statement`, undefined, officeCookie)).closingCents,
      6000,
      'Viewers read statements',
    );
    const denied = await api('POST', `/clients/${client.id}/statement/email`, {}, officeCookie);
    assert.equal(denied.status, 403);
    assert.match(JSON.stringify(denied.data), /Edit invoices permission required/);
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
  });
});
