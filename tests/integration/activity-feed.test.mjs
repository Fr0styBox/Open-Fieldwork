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
const password = `Activity-feed-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users = {},
  cookies = {};
async function api(method, path, body, cookie = cookies.admin) {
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
  return { status: response.status, data };
}
async function ok(method, path, body, cookie = cookies.admin) {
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
const feed = (cookie = cookies.admin) => ok('GET', '/activity-feed', undefined, cookie);
const lines = [{ name: 'Mowing', quantity: 1, unitPriceCents: 4000 }];

before(async () => {
  company = await db.company.create({
    data: { name: `Activity feed ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({ data: { name: `Activity feed isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  for (const [key, role, companyId] of [
    ['admin', 'ADMIN'],
    ['admin2', 'ADMIN'],
    ['office', 'OFFICE'],
    ['field', 'FIELD'],
    ['outsider', 'ADMIN', other.id],
  ])
    users[key] = await db.user.create({
      data: {
        name: `${key} ${suffix}`,
        role,
        companyId: companyId ?? company.id,
        passwordHash,
        email: `${key}-feed-${suffix}@example.invalid`,
      },
    });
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
    if (server.exitCode !== null) throw new Error(`Activity feed API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Activity feed API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: { in: [company.id, other.id] }, status: 'PENDING' },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

test('activity feed', async (t) => {
  let client, quote, job, invoice, visit;
  await t.test(
    'notifications: work done across the account appears newest first with who, what, client, number and total',
    async () => {
      client = await ok('POST', '/clients', { name: `Feed client ${suffix}` }, cookies.office);
      quote = await ok(
        'POST',
        '/quotes',
        { clientId: client.id, title: `Feed quote ${suffix}`, lineItems: lines },
        cookies.office,
      );
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' }, cookies.office);
      job = await ok('POST', '/jobs', { clientId: client.id, title: `Feed job ${suffix}`, lineItems: lines });
      visit = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: '2027-03-02T04:30:00.000Z',
        endAt: '2027-03-02T05:30:00.000Z',
        assignedUserIds: [],
      });
      await ok('PATCH', `/visits/${visit.id}`, { status: 'COMPLETED', completeAnyway: true });
      await ok('PATCH', `/visits/${visit.id}`, { status: 'COMPLETED', completeAnyway: true });
      invoice = await ok(
        'POST',
        '/invoices',
        { clientId: client.id, title: `Feed invoice ${suffix}`, lineItems: lines },
        cookies.office,
      );
      await ok('POST', `/invoices/${invoice.id}/issue`, {}, cookies.office);
      await ok(
        'POST',
        `/invoices/${invoice.id}/payments`,
        { amountCents: 1500, method: 'CASH', idempotencyKey: randomUUID() },
        cookies.office,
      );
      await ok('POST', '/notes', { entityType: 'QUOTE', entityId: quote.id, body: 'Gate code 1234' }, cookies.office);
      const result = await feed();
      const lines_ = result.items.map((item) => `${item.who ?? ''} ${item.summary}`.trim());
      assert.deepEqual(
        lines_.slice(0, 9),
        [
          `office ${suffix} added a note to quote #${quote.number}`,
          `office ${suffix} recorded a payment on invoice #${invoice.number}`,
          `office ${suffix} sent invoice #${invoice.number}`,
          `office ${suffix} created invoice #${invoice.number}`,
          `admin ${suffix} completed a visit on job #${job.number}`,
          `admin ${suffix} created job #${job.number}`,
          `office ${suffix} sent quote #${quote.number}`,
          `office ${suffix} created quote #${quote.number}`,
          `office ${suffix} created a client`,
        ],
        'newest first; the second save of a completed visit adds nothing',
      );
      const byAction = Object.fromEntries(result.items.map((item) => [item.action, item]));
      assert.deepEqual(
        [
          byAction['quote.created'].type,
          byAction['quote.created'].client,
          byAction['quote.created'].amountCents,
          byAction['quote.created'].href,
        ],
        ['QUOTES', client.name, quote.totalCents, `/quotes/${quote.id}`],
      );
      assert.deepEqual(
        [
          byAction['payment.recorded'].type,
          byAction['payment.recorded'].amountCents,
          byAction['payment.recorded'].href,
        ],
        ['PAYMENTS', 1500, `/invoices/${invoice.id}`],
      );
      assert.deepEqual([byAction['visit.updated'].type, byAction['visit.updated'].href], ['VISITS', `/jobs/${job.id}`]);
      assert.equal(byAction['note.created'].type, 'NOTES');
      assert.deepEqual(result.types, [
        'CLIENTS',
        'REQUESTS',
        'QUOTES',
        'JOBS',
        'VISITS',
        'INVOICES',
        'PAYMENTS',
        'NOTES',
        'JOB_COSTS',
        'TIMESHEETS',
      ]);
      assert.ok(
        !result.items.some((item) => item.action === 'custom_field.values_updated' || item.action === 'client.updated'),
        'only activity feed events',
      );
    },
  );

  await t.test('new entries mark the bell until the person opens the feed; their own work is never new', async () => {
    const office = await feed(cookies.office);
    assert.equal(
      office.items.filter((item) => item.isNew).every((item) => item.who === `admin ${suffix}`),
      true,
      "the office user's own entries are not new",
    );
    const shown = await feed();
    assert.equal(
      shown.newCount,
      7,
      "the office user's seven entries; the administrator's own job and visit are not new",
    );
    // An entry arriving after the panel loaded stays new when the person marks what they were shown.
    await ok('POST', '/clients', { name: `Feed meanwhile ${suffix}` }, cookies.office);
    assert.equal((await api('POST', '/activity-feed/seen', {})).status, 400, 'the newest entry shown is required');
    const seen = await ok('POST', '/activity-feed/seen', { through: shown.items[0].at });
    assert.equal(seen.seenAt, shown.items[0].at);
    const meanwhile = await feed();
    assert.deepEqual([meanwhile.newCount, meanwhile.items[0].isNew], [1, true]);
    await ok('POST', '/activity-feed/seen', { through: meanwhile.items[0].at });
    assert.equal((await feed()).newCount, 0);
    assert.equal(
      (await ok('POST', '/activity-feed/seen', { through: '2020-01-01T00:00:00.000Z' })).seenAt,
      meanwhile.items[0].at,
      'the marker never moves back',
    );
    // "Now" is the newest recorded entry, on the entries' own clock (comparing the API's clock with
    // this process's clock failed once when they differed by a few milliseconds).
    const newest = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id },
      orderBy: { createdAt: 'desc' },
    });
    assert.equal(
      (await ok('POST', '/activity-feed/seen', { through: '2999-01-01T00:00:00.000Z' })).seenAt,
      new Date(Math.max(newest.createdAt.getTime(), Date.parse(meanwhile.items[0].at))).toISOString(),
      'nor past the newest recorded entry',
    );
    await ok('POST', '/clients', { name: `Feed later ${suffix}` }, cookies.office);
    const after = await feed();
    assert.equal(after.newCount, 1);
    assert.equal(after.items[0].isNew, true);
    assert.equal(
      (await feed(cookies.admin2)).newCount,
      11,
      "each person's feed has its own marker: the nine first entries and two later clients",
    );
  });

  await t.test('Customize Feed: each person hides types for themselves; the choice is checked', async () => {
    assert.deepEqual(await ok('PUT', '/activity-feed/settings', { hidden: ['QUOTES', 'NOTES'] }), {
      hidden: ['QUOTES', 'NOTES'],
    });
    const narrowed = await feed();
    assert.deepEqual(narrowed.hidden, ['QUOTES', 'NOTES']);
    assert.ok(narrowed.items.length && !narrowed.items.some((item) => item.type === 'QUOTES' || item.type === 'NOTES'));
    assert.ok(
      (await feed(cookies.admin2)).items.some((item) => item.type === 'QUOTES'),
      "another administrator's feed is unchanged",
    );
    for (const body of [{ hidden: ['REVIEWS'] }, { hidden: ['NOTES', 'NOTES'] }, { hidden: 'NOTES' }, {}])
      assert.equal((await api('PUT', '/activity-feed/settings', body)).status, 400, JSON.stringify(body));
    await ok('PUT', '/activity-feed/settings', { hidden: [] });
    assert.ok((await feed()).items.some((item) => item.type === 'QUOTES'));
  });

  await t.test(
    'permissions: client access opens the feed, and each type, note item and amount follows permission',
    async () => {
      assert.equal(
        (await api('GET', '/activity-feed', undefined, cookies.field)).status,
        403,
        'field staff keep mentions only',
      );
      assert.equal((await api('POST', '/activity-feed/seen', {}, cookies.field)).status, 403);
      assert.equal((await api('PUT', '/activity-feed/settings', { hidden: [] }, cookies.field)).status, 403);
      const manager = (await ok('GET', `/users/${users.office.id}/permissions`)).permissions;
      const set = (permissions) =>
        ok('PUT', `/users/${users.office.id}/permissions`, { permissions: { ...manager, ...permissions } });
      await set({ menu: { ...manager.menu, clients: false } });
      assert.equal((await api('GET', '/activity-feed', undefined, cookies.office)).status, 403, 'clients off the menu');
      await set({ quotes: 'NONE', menu: { ...manager.menu, quotes: false } });
      const noQuotes = await feed(cookies.office);
      assert.ok(!noQuotes.types.includes('QUOTES') && !noQuotes.items.some((item) => item.type === 'QUOTES'));
      assert.ok(
        !noQuotes.items.some((item) => item.action.startsWith('note.')),
        'a note on a quote needs the quotes area',
      );
      await set({ notes: 'RECORDS' });
      assert.ok(!(await feed(cookies.office)).items.some((item) => item.type === 'NOTES'), 'notes need view all notes');
      await set({ showPricing: false, payments: false, jobCosting: false });
      const noPrices = await feed(cookies.office);
      // The pricing filter removes money fields from responses for people without Show pricing; the feed also leaves them null.
      assert.ok(
        noPrices.items.length && noPrices.items.every((item) => item.amountCents == null),
        'no totals or amounts without Show pricing',
      );
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
      assert.ok(
        !(await feed(cookies.outsider)).items.some((item) => item.client === client.name),
        "another company's feed is separate",
      );
    },
  );

  await t.test(
    'profit alerts read as a notice from Open Fieldwork and need job costing; at most the latest 100 show',
    async () => {
      await db.auditLog.create({
        data: {
          companyId: company.id,
          actorId: null,
          action: 'job.profit_alert',
          entityType: 'job',
          entityId: job.id,
          metadata: { jobNumber: job.number, clientName: client.name, marginBps: 500, thresholdBps: 2000 },
        },
      });
      const alert = (await feed()).items[0];
      assert.deepEqual(
        [alert.who, alert.summary, alert.type, alert.client],
        [null, `Job #${job.number} dropped below your minimum profit threshold`, 'JOB_COSTS', client.name],
      );
      const manager = (await ok('GET', `/users/${users.office.id}/permissions`)).permissions;
      await ok('PUT', `/users/${users.office.id}/permissions`, { permissions: { ...manager, jobCosting: false } });
      assert.ok(
        !(await feed(cookies.office)).items.some((item) => item.type === 'JOB_COSTS'),
        'profit alerts need job costing',
      );
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
      await db.auditLog.createMany({
        data: Array.from({ length: 120 }, (_, index) => ({
          companyId: company.id,
          actorId: users.admin2.id,
          action: 'client.created',
          entityType: 'client',
          entityId: client.id,
          createdAt: new Date(Date.now() + 60_000 + index),
        })),
      });
      const full = await feed();
      assert.equal(full.items.length, 100, 'the latest 100');
      assert.ok(full.items.every((item) => item.action === 'client.created'));
    },
  );
});
