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
const password = `Catalog-verification-${randomUUID()}`;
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
const names = (rows) => rows.map((row) => row.name);

before(async () => {
  company = await db.company.create({
    data: { name: `Catalog verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Catalog isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, outsider] = await Promise.all([
    user('cat-admin', 'ADMIN'),
    user('cat-office', 'OFFICE'),
    user('cat-field', 'FIELD'),
    user('cat-outsider', 'ADMIN', foreign.id),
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
    if (server.exitCode !== null) throw new Error(`Catalog API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Catalog API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('products and services catalog', async (t) => {
  let mulch, trim, quote;
  await t.test(
    'items are created with markup and listed available-first by name; search, type and sort filter',
    async () => {
      mulch = await ok('POST', '/products', {
        name: 'Mulch bag',
        type: 'PRODUCT',
        description: 'Cedar bark, 40 L',
        unitPriceCents: 1500,
        unitCostCents: 1000,
      });
      assert.equal(mulch.markupBps, 5000);
      trim = await ok(
        'POST',
        '/products',
        { name: 'Hedge trim', description: 'Per metre of hedge', unitPriceCents: 4000 },
        officeCookie,
      );
      assert.deepEqual([trim.type, trim.unitCostCents, trim.markupBps, trim.taxable], ['SERVICE', 0, null, true]);
      await ok('POST', '/products', { name: 'Aeration', unitPriceCents: 6000, unitCostCents: 2000 });
      assert.deepEqual(names(await ok('GET', '/products')), ['Aeration', 'Hedge trim', 'Mulch bag']);
      assert.deepEqual(names(await ok('GET', '/products?search=cedar')), ['Mulch bag'], 'Description search');
      assert.deepEqual(names(await ok('GET', '/products?type=PRODUCT')), ['Mulch bag']);
      assert.deepEqual(
        names(await ok('GET', '/products?sort=type')),
        ['Mulch bag', 'Aeration', 'Hedge trim'],
        'PRODUCT before SERVICE, then name',
      );
      assert.equal((await api('GET', '/products?status=archived')).status, 400);
      assert.equal((await api('POST', '/products', { name: 'Free' })).status, 400);
    },
  );

  await t.test(
    'edits change new line items only; unavailable items leave the default list but stay in the catalog',
    async () => {
      const client = await ok('POST', '/clients', {
        name: `Catalog client ${suffix}`,
        email: `cat-${suffix}@example.invalid`,
      });
      quote = await ok('POST', '/quotes', {
        clientId: client.id,
        title: 'Mulching',
        lineItems: [
          { name: mulch.name, quantity: 2, unitPriceCents: mulch.unitPriceCents, unitCostCents: mulch.unitCostCents },
        ],
      });
      const edited = await ok('PATCH', `/products/${mulch.id}`, {
        unitPriceCents: 1800,
        description: 'Cedar bark, 50 L',
      });
      assert.deepEqual([edited.unitPriceCents, edited.markupBps], [1800, 8000]);
      assert.equal(
        (await ok('GET', `/quotes/${quote.id}`)).totalCents,
        3000,
        'existing line items keep their own copies',
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'product.updated', entityId: mulch.id },
      });
      assert.deepEqual(
        [audit.metadata.changed.sort(), audit.metadata.before.unitPriceCents, audit.metadata.after.unitPriceCents],
        [['description', 'unitPriceCents'], 1500, 1800],
      );
      await ok('PATCH', `/products/${trim.id}`, { active: false });
      assert.deepEqual(names(await ok('GET', '/products')), ['Aeration', 'Mulch bag'], 'Pickers list available items');
      assert.deepEqual(names(await ok('GET', '/products?status=inactive')), ['Hedge trim']);
      assert.deepEqual(names(await ok('GET', '/products?status=all')), ['Aeration', 'Hedge trim', 'Mulch bag']);
      assert.equal((await api('PATCH', `/products/${trim.id}`, {})).status, 400);
      assert.equal((await api('PATCH', `/products/${trim.id}`, { category: 'Garden' })).status, 400);
    },
  );

  await t.test('deleting an item leaves documents unchanged', async () => {
    assert.deepEqual(await ok('DELETE', `/products/${mulch.id}`, {}), { deleted: true });
    assert.equal(await db.product.count({ where: { id: mulch.id } }), 0);
    const kept = await ok('GET', `/quotes/${quote.id}`);
    assert.deepEqual([kept.totalCents, kept.lineItems[0].name], [3000, 'Mulch bag']);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'product.deleted', entityId: mulch.id },
    });
    assert.equal(audit.metadata.name, 'Mulch bag');
    assert.equal((await api('DELETE', `/products/${mulch.id}`, {})).status, 404);
  });

  await t.test('only office users with pricing change the catalog, within their company', async () => {
    assert.equal((await api('GET', '/products', undefined, fieldCookie)).status, 403);
    assert.equal((await api('PATCH', `/products/${trim.id}`, { name: 'Foreign edit' }, foreignCookie)).status, 404);
    assert.deepEqual(await ok('GET', '/products', undefined, foreignCookie), []);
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
    const listed = await ok('GET', '/products?status=all', undefined, officeCookie);
    assert.equal(JSON.stringify(listed).includes('Cents'), false, 'Without pricing the list has no money values');
    for (const [method, path, body] of [
      ['POST', '/products', { name: 'X', unitPriceCents: 1 }],
      ['PATCH', `/products/${trim.id}`, { name: 'Y' }],
      ['DELETE', `/products/${trim.id}`, {}],
    ]) {
      const denied = await api(method, path, body, officeCookie);
      assert.equal(denied.status, 403, `${method} ${path}`);
      assert.match(JSON.stringify(denied.data), /Show pricing permission required/);
    }
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
  });
});
