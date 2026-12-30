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
const password = `Job-costing-verification-${randomUUID()}`;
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
  client,
  token;
async function api(method, path, body, cookie = adminCookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.arrayBuffer();
  const text = Buffer.from(raw).toString('utf8');
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data, type: response.headers.get('content-type'), bytes: raw.byteLength };
}
async function ok(method, path, body, cookie = adminCookie) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
  );
  return result.data;
}
const portal = (method, path, body) => api(method, path, body, null, { 'x-portal-token': token });
async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}
const line = (unitPriceCents = 10000, extra = {}) => ({
  name: 'Garden clean-up',
  quantity: 2,
  unitPriceCents,
  ...extra,
});
const newQuote = (extra) =>
  ok('POST', '/quotes', {
    clientId: client.id,
    title: `INTERNAL QUOTE ${randomUUID().slice(0, 6)}`,
    lineItems: [line()],
    ...extra,
  });
const approve = async (id) => {
  await ok('POST', `/quotes/${id}/transition`, { action: 'send' });
  return ok('POST', `/quotes/${id}/transition`, { action: 'approve' });
};
const shown = { showQuantities: true, showUnitPrices: true, showLineTotals: true, showTotals: true };
const details = (quote) => ({
  salespersonId: quote.salespersonId,
  clientMessage: quote.clientMessage,
  disclaimer: quote.disclaimer,
  showQuantities: quote.showQuantities,
  showUnitPrices: quote.showUnitPrices,
  showLineTotals: quote.showLineTotals,
  showTotals: quote.showTotals,
});

before(async () => {
  company = await db.company.create({
    data: { name: `Job costing verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Job costing isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('jc-admin', 'ADMIN'),
    user('jc-office', 'OFFICE'),
    user('jc-field', 'FIELD'),
    user('jc-outsider', 'ADMIN', foreign.id),
    user('jc-departed', 'OFFICE', company.id, false),
  ]);
  users = { admin, office, field, outsider, departed };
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
    if (server.exitCode !== null) throw new Error(`Job costing API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Job costing API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', { name: `Costing client ${suffix}`, email: `jc-${suffix}@example.invalid` });
  await db.user.update({ where: { id: field.id }, data: { hourlyCostCents: 3000 } });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

// The contract in docs/features/job-costing.md.
const key = () => randomUUID();
function day(offset = 0) {
  const text = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const date = new Date(`${text}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
const at = (date, hour) => new Date(`${date}T${String(hour).padStart(2, '0')}:00:00+05:30`).toISOString();
const costingOf = (id, cookie) => ok('GET', `/jobs/${id}/costing`, undefined, cookie);
const labor = (jobId, date, hours) =>
  ok('POST', '/time-entries', { userId: users.field.id, jobId, startedAt: at(date, 9), endedAt: at(date, 9 + hours) });
const expense = (jobId, date, amountCents) =>
  ok('POST', '/expenses', {
    name: `Supplies ${key().slice(0, 6)}`,
    amountCents,
    expenseDate: date,
    idempotencyKey: key(),
    jobId,
  });

test('job costing', async (t) => {
  await t.test('a one-off job: price less discount against item, labor and expense costs', async () => {
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      title: `Patio ${key().slice(0, 6)}`,
      discountCents: 2000,
      lineItems: [
        { name: 'Pavers', quantity: 1, unitPriceCents: 20000, unitCostCents: 8000 },
        { name: 'Laying', quantity: 2, unitPriceCents: 5000 },
      ],
    });
    await labor(job.id, day(-2), 2);
    await expense(job.id, day(-2), 1500);
    await expense(job.id, day(-1), -500);
    const costing = await costingOf(job.id, officeCookie);
    assert.deepEqual(
      [costing.window, costing.revenueCents, costing.lineItemCostCents, costing.laborCostCents, costing.expenseCents],
      ['ALL_TIME', 28000, 8000, 6000, 1000],
    );
    assert.deepEqual(
      [costing.totalCostCents, costing.profitCents, costing.marginBps, costing.complete],
      [15000, 13000, 4643, false],
    );
    await ok('POST', `/jobs/${job.id}/complete`, {});
    assert.equal((await costingOf(job.id)).complete, true, 'a closed job shows its margin');
  });

  await t.test('a per-visit recurring job is costed over the last 30 days including today', async () => {
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      title: `Lawn ${key().slice(0, 6)}`,
      lineItems: [{ name: 'Mowing', quantity: 1, unitPriceCents: 4000, unitCostCents: 1000 }],
    });
    const series = await ok('POST', `/jobs/${job.id}/recurrence`, {
      startAt: at(day(30), 9),
      endAt: at(day(30), 10),
      frequency: 'WEEKLY',
      occurrences: 4,
      assignedUserIds: [],
    });
    await ok('PATCH', `/jobs/${job.id}/billing`, { basis: 'PER_VISIT' });
    const visits = series.visits.sort((a, b) => a.startAt.localeCompare(b.startAt));
    // Two visits fall in the window (10 days ago and today), one before it; the last stays ahead.
    for (const [visit, offset] of [
      [visits[0], -40],
      [visits[1], -10],
      [visits[2], 0],
    ])
      await db.visit.update({
        where: { id: visit.id },
        data: { startAt: new Date(at(day(offset), 0)), endAt: new Date(at(day(offset), 1)) },
      });
    await labor(job.id, day(-5), 1);
    await labor(job.id, day(-35), 3);
    await expense(job.id, day(-3), 700);
    await expense(job.id, day(-31), 900);
    const costing = await costingOf(job.id);
    assert.deepEqual([costing.window, costing.fromDate, costing.toDate], ['LAST_30_DAYS', day(-29), day(0)]);
    assert.deepEqual(
      [
        costing.visits,
        costing.revenueCents,
        costing.lineItemCostCents,
        costing.laborCostCents,
        costing.expenseCents,
        costing.profitCents,
      ],
      [2, 8000, 2000, 3000, 700, 2300],
    );
  });

  await t.test('costs and profit are for staff with job costing only', async () => {
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      title: `Hedge ${key().slice(0, 6)}`,
      lineItems: [{ name: 'Trim', quantity: 1, unitPriceCents: 9000, unitCostCents: 1000 }],
    });
    for (const [cookie, status] of [
      [fieldCookie, 403],
      [null, 401],
      [foreignCookie, 404],
    ])
      assert.equal((await api('GET', `/jobs/${job.id}/costing`, undefined, cookie)).status, status);
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'CREW_LEAD' });
    assert.equal(
      (await api('GET', `/jobs/${job.id}/costing`, undefined, officeCookie)).status,
      403,
      'a crew lead has no job costing',
    );
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    assert.equal((await api('GET', `/jobs/${randomUUID()}/costing`)).status, 404);
  });
});
