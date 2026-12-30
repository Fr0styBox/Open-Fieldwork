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
const password = `Client-lifecycle-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  fieldCookie,
  users;
async function api(method, path, body, cookie = adminCookie) {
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
  return { status: response.status, data, total: response.headers.get('x-total-count') };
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
const localDate = (instant) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
const shift = (date, days) => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const today = localDate(new Date());
const lines = [{ name: 'Window cleaning', quantity: 1, unitPriceCents: 5000 }];

before(async () => {
  company = await db.company.create({
    data: { name: `Client lifecycle verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, field] = await Promise.all([user('cl-admin', 'ADMIN'), user('cl-field', 'FIELD')]);
  users = { admin, field };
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
    if (server.exitCode !== null) throw new Error(`Client lifecycle API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Client lifecycle API readiness failed: ${logs}`);
  [adminCookie, fieldCookie] = await Promise.all([admin, field].map(login));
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

test('client list and profile lifecycle', async (t) => {
  const clients = {};
  const create = (name) =>
    ok('POST', '/clients', {
      name: `${name} ${suffix}`,
      email: `${name.toLowerCase().replaceAll(' ', '-')}-${suffix}@example.invalid`,
    });
  await t.test('clients are leads until a job, a sent invoice or an approved quote', async () => {
    clients.lead = await create('Avery Lead');
    clients.sent = await create('Blake Sent quote');
    const quote = await ok('POST', '/quotes', { clientId: clients.sent.id, title: 'Sent only', lineItems: lines });
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
    clients.approved = await create('Casey Approved');
    const approved = await ok('POST', '/quotes', {
      clientId: clients.approved.id,
      title: 'Approved',
      lineItems: lines,
    });
    await ok('POST', `/quotes/${approved.id}/transition`, { action: 'send' });
    await ok('POST', `/quotes/${approved.id}/transition`, { action: 'approve' });
    clients.job = await create('Devon Job');
    clients.jobRecord = await ok('POST', '/jobs', { clientId: clients.job.id, title: 'Direct job', lineItems: lines });
    clients.invoiced = await create('Emery Invoiced');
    clients.draft = await create('Finley Draft invoice');
    await ok('POST', '/invoices', { clientId: clients.draft.id, title: 'Draft only', lineItems: lines });
    clients.invoice = await ok('POST', '/invoices', {
      clientId: clients.invoiced.id,
      title: 'Issued',
      lineItems: lines,
    });
    await ok('POST', `/invoices/${clients.invoice.id}/issue`, {});
    clients.archived = await create('Gale Archived');
    await ok('PATCH', `/clients/${clients.archived.id}`, { archived: true });
    const expected = { lead: true, sent: true, approved: false, job: false, invoiced: false, draft: true };
    for (const [key, lead] of Object.entries(expected))
      assert.equal((await ok('GET', `/clients/${clients[key].id}`)).lead, lead, key);
    const names = async (status) =>
      (await ok('GET', `/clients?status=${status}&search=${suffix}`)).map((row) => row.name.split(' ')[0]).sort();
    assert.deepEqual(await names('lead'), ['Avery', 'Blake', 'Finley']);
    assert.deepEqual(await names('client'), ['Casey', 'Devon', 'Emery']);
    assert.deepEqual(await names('active'), ['Avery', 'Blake', 'Casey', 'Devon', 'Emery', 'Finley']);
    assert.deepEqual(await names('archived'), ['Gale']);
    assert.equal((await names('all')).length, 7);
    assert.equal((await api('GET', '/clients?status=prospect')).status, 400);
    const listed = (await ok('GET', `/clients?search=${suffix}`)).find((row) => row.id === clients.lead.id);
    assert.deepEqual([listed.lead, typeof listed.lastActivityAt], [true, 'string']);
  });

  await t.test('the list sorts by name or last activity, either way', async () => {
    const order = async (query) =>
      (await ok('GET', `/clients?status=all&search=${suffix}&${query}`)).map((row) => row.name.split(' ')[0]);
    assert.deepEqual(await order('sort=name'), ['Avery', 'Blake', 'Casey', 'Devon', 'Emery', 'Finley', 'Gale']);
    assert.deepEqual(await order('sort=name&order=desc'), [
      'Gale',
      'Finley',
      'Emery',
      'Devon',
      'Casey',
      'Blake',
      'Avery',
    ]);
    // Work on Avery's account is the latest activity.
    await ok('POST', '/requests', { clientId: clients.lead.id, title: 'New enquiry' });
    const recent = await order('sort=lastActivity');
    assert.equal(recent[0], 'Avery');
    assert.equal(recent.length, 7);
    assert.deepEqual(await order('sort=lastActivity&order=asc'), [...recent].reverse());
    const paged = await api('GET', `/clients?status=all&search=${suffix}&sort=lastActivity&limit=2&offset=1`);
    assert.deepEqual([paged.total, paged.data.map((row) => row.name.split(' ')[0])], ['7', recent.slice(1, 3)]);
  });

  await t.test('list metrics count new leads and new clients in the last 30 days and this year', async () => {
    const summary = await ok('GET', '/clients/summary');
    assert.deepEqual(
      [
        summary.newLeads,
        summary.newLeadsPrevious,
        summary.newClients,
        summary.newClientsPrevious,
        summary.newClientsYtd,
      ],
      [7, 0, 3, 0, 3],
    );
    // A client created before the window that became a client today counts as a new client, not a new lead.
    const older = await create('Harper Older');
    await db.client.update({
      where: { id: older.id },
      data: { createdAt: new Date(`${shift(today, -45)}T06:00:00Z`) },
    });
    await ok('POST', '/jobs', { clientId: older.id, title: 'Returning work', lineItems: lines });
    const after = await ok('GET', '/clients/summary');
    assert.deepEqual([after.newLeads, after.newLeadsPrevious, after.newClients], [7, 1, 4]);
    assert.equal((await api('GET', '/clients/summary', undefined, fieldCookie)).status, 403);
  });

  await t.test('the profile shows lifetime value and the client schedule', async () => {
    await ok('POST', `/invoices/${clients.invoice.id}/payments`, {
      amountCents: 2000,
      method: 'CASH',
      idempotencyKey: randomUUID(),
    });
    await ok('POST', `/clients/${clients.invoiced.id}/deposits`, {
      amountCents: 700,
      method: 'CASH',
      idempotencyKey: randomUUID(),
    });
    const voided = await ok('POST', `/clients/${clients.invoiced.id}/deposits`, {
      amountCents: 300,
      method: 'CASH',
      idempotencyKey: randomUUID(),
    });
    await ok('POST', `/deposits/${voided.id}/void`, { reason: 'DUPLICATE' });
    assert.equal(
      (await ok('GET', `/clients/${clients.invoiced.id}`)).lifetimeValueCents,
      2700,
      'payments and non-voided deposits',
    );
    assert.equal((await ok('GET', `/clients/${clients.lead.id}`)).lifetimeValueCents, 0);
    const job = clients.jobRecord;
    const past = await ok('POST', `/jobs/${job.id}/visits`, { date: shift(today, -2) });
    const next = await ok('POST', `/jobs/${job.id}/visits`, {
      date: shift(today, 3),
      assignedUserIds: [users.field.id],
    });
    await ok('POST', `/jobs/${job.id}/visits`, { schedule: 'UNSCHEDULED' });
    // An anytime visit today has started but not ended: it is upcoming only, never also past.
    const current = await ok('POST', `/jobs/${job.id}/visits`, { date: today });
    const request = await ok('POST', '/requests', { clientId: clients.job.id, title: 'Site check' });
    const assessment = await ok('POST', `/requests/${request.id}/assessment`, { date: shift(today, 1) });
    const schedule = await ok('GET', `/clients/${clients.job.id}/schedule`);
    assert.deepEqual(
      schedule.upcoming.map((item) => [item.kind, item.id]),
      [
        ['VISIT', current.id],
        ['ASSESSMENT', assessment.id],
        ['VISIT', next.id],
      ],
      'soonest first',
    );
    assert.deepEqual(
      schedule.past.map((item) => item.id),
      [past.id],
    );
    assert.equal(schedule.unscheduled, 1);
    assert.deepEqual(
      schedule.upcoming[2].assignees.map((person) => person.id),
      [users.field.id],
    );
    assert.match(schedule.upcoming[2].title, /^Job #\d+ · Direct job$/);
    assert.equal((await api('GET', `/clients/${clients.job.id}/schedule`, undefined, fieldCookie)).status, 403);
    assert.equal((await api('GET', `/clients/c${randomUUID().replaceAll('-', '').slice(0, 24)}/schedule`)).status, 404);
  });
});
