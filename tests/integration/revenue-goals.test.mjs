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
const password = `Revenue-goal-verification-${randomUUID()}`;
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
    data: { name: `Revenue goal verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Revenue goal isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('rg-admin', 'ADMIN'),
    user('rg-office', 'OFFICE'),
    user('rg-field', 'FIELD'),
    user('rg-outsider', 'ADMIN', foreign.id),
    user('rg-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Revenue goal API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Revenue goal API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Revenue goal client ${suffix}`,
    email: `rg-${suffix}@example.invalid`,
  });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

const localYear = Number(
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(new Date()),
);
const localMonth = Number(
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', month: '2-digit' }).format(new Date()),
);
const sent = async (unitPriceCents, discountCents = 0) => {
  const invoice = await ok('POST', '/invoices', {
    clientId: client.id,
    title: 'Work',
    taxBps: 1800,
    discountCents,
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents }],
  });
  await ok('POST', `/invoices/${invoice.id}/mark-sent`, {});
  return invoice;
};

test('annual revenue goals', async (t) => {
  await t.test(
    'progress counts sent invoices after discounts and before tax; drafts and voided invoices do not count',
    async () => {
      await sent(10000, 1000);
      await sent(5000);
      await ok('POST', '/invoices', {
        clientId: client.id,
        title: 'Draft',
        lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 70000 }],
      });
      const voided = await sent(40000);
      await ok('POST', `/invoices/${voided.id}/void`, { reason: 'DUPLICATE' });
      const older = await sent(3000);
      await db.invoice.update({
        where: { id: older.id },
        data: { issuedAt: new Date(`${localYear - 1}-06-15T06:00:00Z`) },
      });
      const overview = await ok('GET', '/revenue-goals');
      assert.deepEqual(
        [
          overview.year,
          overview.years,
          overview.goal,
          overview.revenueCents,
          overview.previousYearRevenueCents,
          overview.progressBps,
          overview.canManage,
        ],
        [localYear, { current: localYear, next: localYear + 1 }, null, 14000, 3000, null, true],
      );
      assert.equal(overview.months[localMonth - 1].revenueCents, 14000);
      assert.equal(overview.months[11].cumulativeCents, 14000);
    },
  );

  await t.test('administrators set one goal for this year or next; past and later years are refused', async () => {
    const set = await ok('PUT', `/revenue-goals/${localYear}`, { amountCents: 56000 });
    assert.deepEqual(set, { year: localYear, amountCents: 56000, monthlyTargetCents: 4667, weeklyTargetCents: 1077 });
    const overview = await ok('GET', '/revenue-goals');
    assert.deepEqual(
      [overview.goal.amountCents, overview.progressBps, overview.monthlyTargetCents],
      [56000, 2500, 4667],
    );
    await ok('PUT', `/revenue-goals/${localYear}`, { amountCents: 70000 });
    assert.equal(
      await db.revenueGoal.count({ where: { companyId: company.id, year: localYear } }),
      1,
      'one goal per year',
    );
    assert.equal((await ok('PUT', `/revenue-goals/${localYear + 1}`, { amountCents: 90000 })).year, localYear + 1);
    assert.equal((await ok('GET', `/revenue-goals?year=${localYear + 1}`)).goal.amountCents, 90000);
    for (const [path, body, status] of [
      [`${localYear - 1}`, { amountCents: 1 }, 400],
      [`${localYear + 2}`, { amountCents: 1 }, 400],
      [`${localYear}`, { amountCents: 0 }, 400],
      [`${localYear}`, { amountCents: -5 }, 400],
      [`${localYear}`, { amountCents: 1.5 }, 400],
      ['abc', { amountCents: 1 }, 400],
    ])
      assert.equal(
        (await api('PUT', `/revenue-goals/${path}`, body)).status,
        status,
        `${path} ${JSON.stringify(body)}`,
      );
    const past = await ok('GET', `/revenue-goals?year=${localYear - 1}`);
    assert.deepEqual([past.goal, past.revenueCents, past.canManage], [null, 3000, false]);
    const audits = await db.auditLog.findMany({
      where: { companyId: company.id, action: 'revenue_goal.set' },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      audits.map((row) => [row.metadata.year, row.metadata.before, row.metadata.after]),
      [
        [localYear, null, 56000],
        [localYear, 56000, 70000],
        [localYear + 1, null, 90000],
      ],
    );
  });

  await t.test(
    'removing a goal; viewing needs reports; only administrators manage; goals belong to their company',
    async () => {
      assert.deepEqual(await ok('DELETE', `/revenue-goals/${localYear + 1}`, {}), {
        year: localYear + 1,
        removed: true,
      });
      assert.equal((await api('DELETE', `/revenue-goals/${localYear + 1}`, {})).status, 404);
      const viewed = await ok('GET', '/revenue-goals', undefined, officeCookie);
      assert.deepEqual(
        [viewed.goal.amountCents, viewed.canManage],
        [70000, false],
        'office users with reports view but do not manage',
      );
      assert.equal((await api('PUT', `/revenue-goals/${localYear}`, { amountCents: 1 }, officeCookie)).status, 403);
      assert.equal((await api('DELETE', `/revenue-goals/${localYear}`, {}, officeCookie)).status, 403);
      assert.equal((await api('GET', '/revenue-goals', undefined, fieldCookie)).status, 403);
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'VIEWER' });
      try {
        assert.equal(
          (await api('GET', '/revenue-goals', undefined, officeCookie)).status,
          403,
          'Viewer has no reports',
        );
      } finally {
        await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
      }
      const foreign = await ok('GET', '/revenue-goals', undefined, foreignCookie);
      assert.deepEqual([foreign.goal, foreign.revenueCents], [null, 0]);
    },
  );
});
