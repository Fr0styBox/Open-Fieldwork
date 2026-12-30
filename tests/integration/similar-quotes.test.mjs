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
const password = `Similar-quote-verification-${randomUUID()}`;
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
    data: { name: `Similar quote verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Similar quote isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('sq-admin', 'ADMIN'),
    user('sq-office', 'OFFICE'),
    user('sq-field', 'FIELD'),
    user('sq-outsider', 'ADMIN', foreign.id),
    user('sq-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Similar quote API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Similar quote API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Similar quote client ${suffix}`,
    email: `sq-${suffix}@example.invalid`,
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

const totals = (row) => [row.subtotalCents, row.discountCents, row.discountBps, row.taxCents, row.totalCents];
const lineShape = (row) =>
  row.lineItems.map((item) => [
    item.name,
    Number(item.quantity),
    item.unitPriceCents,
    item.unitCostCents,
    item.taxable,
    item.optional,
    item.selected,
    item.totalCents,
  ]);

test('create similar quote and the locked job type', async (t) => {
  let source, property;
  await t.test('a similar quote is a new draft with the same items, terms and client view', async () => {
    property = await ok('POST', `/clients/${client.id}/properties`, {
      name: 'Home',
      address: '12 Garden Road',
      city: 'Chennai',
    });
    source = await newQuote({
      propertyId: property.id,
      title: 'Spring garden package',
      description: 'Internal scope notes',
      dueAt: '2042-05-01T06:30:00.000Z',
      taxBps: 1000,
      discountBps: 1000,
      deposit: { kind: 'PERCENT', value: 2500 },
      salespersonId: users.office.id,
      clientMessage: 'Thanks for choosing us.',
      disclaimer: 'Prices valid for 30 days.',
      showUnitPrices: false,
      lineItems: [
        { name: 'Lawn renovation', quantity: 1.5, unitPriceCents: 20000, unitCostCents: 9000 },
        { name: 'Edging', quantity: 1, unitPriceCents: 5000, optional: true, selected: false },
        { name: 'Mulch', quantity: 2, unitPriceCents: 3000, taxable: false, optional: true },
        { name: 'Loyalty discount', quantity: 1, unitPriceCents: -2000 },
      ],
    });
    await approve(source.id);
    await ok('POST', `/quotes/${source.id}/convert`, {});
    const copy = await ok('POST', `/quotes/${source.id}/similar`, {});
    assert.equal(copy.status, 'DRAFT');
    assert.notEqual(copy.number, source.number);
    assert.deepEqual([copy.clientId, copy.propertyId, copy.title], [client.id, property.id, 'Spring garden package']);
    assert.deepEqual(lineShape(copy), lineShape(source));
    assert.deepEqual(totals(copy), totals(source));
    assert.deepEqual(
      [copy.depositKind, copy.depositValue, copy.depositCents],
      [source.depositKind, source.depositValue, source.depositCents],
    );
    assert.deepEqual(
      [
        copy.clientMessage,
        copy.disclaimer,
        copy.showQuantities,
        copy.showUnitPrices,
        copy.showLineTotals,
        copy.showTotals,
      ],
      ['Thanks for choosing us.', 'Prices valid for 30 days.', true, false, true, true],
    );
    assert.deepEqual([copy.taxBps, copy.taxName], [source.taxBps, source.taxName]);
    // Not copied: description, salesperson, due date, approval, conversion.
    const detail = await ok('GET', `/quotes/${copy.id}`);
    assert.deepEqual(
      [
        detail.description,
        detail.salespersonId,
        detail.dueAt,
        detail.approvedAt,
        detail.sentAt,
        detail.job,
        detail.acceptance,
        detail.versions.length,
        detail.deposits.length,
      ],
      [null, null, null, null, null, null, null, 0, 0],
    );
    const audit = await db.auditLog.findFirst({
      where: { companyId: company.id, entityType: 'quote', entityId: copy.id, action: 'quote.created' },
    });
    assert.equal(audit.metadata.similarTo, source.id);
    // The source is untouched.
    assert.equal((await ok('GET', `/quotes/${source.id}`)).status, 'CONVERTED');
  });

  await t.test('another client gets no property unless one of theirs is chosen', async () => {
    const other = await ok('POST', '/clients', {
      name: `Other client ${suffix}`,
      email: `sq-other-${suffix}@example.invalid`,
    });
    const otherProperty = await ok('POST', `/clients/${other.id}/properties`, {
      name: 'Office',
      address: '5 Synthetic Lane',
    });
    const bare = await ok('POST', `/quotes/${source.id}/similar`, { clientId: other.id });
    assert.deepEqual([bare.clientId, bare.propertyId], [other.id, null]);
    const placed = await ok('POST', `/quotes/${source.id}/similar`, {
      clientId: other.id,
      propertyId: otherProperty.id,
    });
    assert.equal(placed.propertyId, otherProperty.id);
    const cleared = await ok('POST', `/quotes/${source.id}/similar`, { propertyId: null });
    assert.deepEqual([cleared.clientId, cleared.propertyId], [client.id, null]);
    const wrong = await api('POST', `/quotes/${source.id}/similar`, { clientId: other.id, propertyId: property.id });
    assert.ok([400, 404].includes(wrong.status), `a property of another client is refused: ${wrong.status}`);
    assert.equal((await api('POST', `/quotes/${source.id}/similar`, { extra: true })).status, 400);
  });

  await t.test('only office users who edit quotes and see prices can copy, within their company', async () => {
    assert.equal((await api('POST', `/quotes/${source.id}/similar`, {}, fieldCookie)).status, 403);
    assert.equal((await api('POST', `/quotes/${source.id}/similar`, {}, foreignCookie)).status, 404);
    assert.equal((await api('POST', `/quotes/${source.id}/similar`, {}, null)).status, 401);
    const before = await db.quote.count({ where: { companyId: company.id } });
    const manager = {
      clients: 'DELETE',
      requests: 'DELETE',
      quotes: 'DELETE',
      jobs: 'DELETE',
      invoices: 'DELETE',
      schedule: 'EDIT_ALL',
      timesheets: 'ALL',
      showPricing: true,
      payments: true,
      jobCosting: true,
      reports: true,
      clientCommunications: true,
    };
    await ok('PUT', `/users/${users.office.id}/permissions`, {
      permissions: { ...manager, showPricing: false, payments: false, jobCosting: false },
    });
    try {
      assert.equal((await api('POST', `/quotes/${source.id}/similar`, {}, officeCookie)).status, 403);
      await ok('PUT', `/users/${users.office.id}/permissions`, { permissions: { ...manager, quotes: 'VIEW' } });
      assert.equal((await api('POST', `/quotes/${source.id}/similar`, {}, officeCookie)).status, 403);
    } finally {
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    }
    assert.equal(await db.quote.count({ where: { companyId: company.id } }), before);
    assert.equal((await api('POST', `/quotes/${source.id}/similar`, {}, officeCookie)).status, 201);
  });

  await t.test('a job keeps its type: one-off work cannot become recurring and a series is not replaced', async () => {
    const oneOff = await ok('POST', '/jobs', { clientId: client.id, title: 'One-off cleanup', lineItems: [line()] });
    await ok('POST', `/jobs/${oneOff.id}/visits`, { date: '2042-06-01' });
    const series = {
      startAt: '2042-06-08T04:30:00Z',
      endAt: '2042-06-08T05:30:00Z',
      frequency: 'WEEKLY',
      occurrences: 2,
      assignedUserIds: [],
    };
    const switched = await api('POST', `/jobs/${oneOff.id}/recurrence`, series);
    assert.equal(switched.status, 409);
    assert.match(JSON.stringify(switched.data), /before adding individual visits/);
    const recurring = await ok('POST', '/jobs', { clientId: client.id, title: 'Weekly mowing', lineItems: [line()] });
    await ok('POST', `/jobs/${recurring.id}/recurrence`, series);
    const replaced = await api('POST', `/jobs/${recurring.id}/recurrence`, { ...series, frequency: 'MONTHLY' });
    assert.equal(replaced.status, 409);
    assert.match(JSON.stringify(replaced.data), /already has a different recurrence series/);
    const invoiced = await ok('POST', '/jobs', { clientId: client.id, title: 'Invoiced first', lineItems: [line()] });
    await ok('POST', `/jobs/${invoiced.id}/invoice`, {});
    assert.equal((await api('POST', `/jobs/${invoiced.id}/recurrence`, series)).status, 409);
    const ids = async (type) => (await ok('GET', `/jobs?type=${type}`)).map((job) => job.id);
    assert.ok((await ids('RECURRING')).includes(recurring.id));
    assert.ok(!(await ids('RECURRING')).includes(oneOff.id));
    assert.ok((await ids('ONE_OFF')).includes(oneOff.id));
  });
});
