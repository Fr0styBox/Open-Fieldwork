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
const password = `Property-page-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users = {},
  cookies = {},
  client,
  home,
  back,
  chemical;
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
const today = () => new Date().toISOString().slice(0, 10);
const prices = (property) => property.recentPricing.map((item) => [item.name, item.unitPriceCents, item.source.kind]);

before(async () => {
  company = await db.company.create({
    data: { name: `Property page ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({ data: { name: `Property page isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  for (const [key, role, companyId] of [
    ['admin', 'ADMIN'],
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
        email: `${key}-pp-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Property page API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Property page API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
  client = await ok('POST', '/clients', { name: `Asha Pillai ${suffix}`, email: `asha-pp-${suffix}@example.invalid` });
  home = await ok('POST', `/clients/${client.id}/properties`, { name: 'Home', address: '12 Synthetic Lane' });
  back = await ok('POST', `/clients/${client.id}/properties`, { name: 'Cottage', address: '14 Synthetic Lane' });
});
after(async () => {
  for (const row of [company, other])
    if (row)
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('the property page: recent pricing and treatments', async (t) => {
  await t.test('each product or service shows the price it last had at this property', async () => {
    const quote = await ok('POST', '/quotes', {
      clientId: client.id,
      propertyId: home.id,
      title: `Spring ${suffix}`,
      lineItems: [
        { name: 'Hedge trim', quantity: 2, unitPriceCents: 4000 },
        { name: 'Mulch', quantity: 3, unitPriceCents: 900 },
      ],
    });
    await db.quote.update({ where: { id: quote.id }, data: { createdAt: new Date(Date.now() - 3 * 86_400_000) } });
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      propertyId: home.id,
      title: `Summer ${suffix}`,
      lineItems: [{ name: 'hedge trim', quantity: 1, unitPriceCents: 4500 }],
    });
    await ok('POST', '/jobs', {
      clientId: client.id,
      propertyId: back.id,
      title: `Cottage ${suffix}`,
      lineItems: [{ name: 'Gutter clean', quantity: 1, unitPriceCents: 6000 }],
    });
    const page = await ok('GET', `/properties/${home.id}`);
    assert.deepEqual(
      prices(page),
      [
        ['hedge trim', 4500, 'JOB'],
        ['Mulch', 900, 'QUOTE'],
      ],
      'the newest price per item, this property only',
    );
    assert.deepEqual(page.recentPricing[0].source, { kind: 'JOB', id: job.id, number: job.number });
    const archived = await ok('POST', '/quotes', {
      clientId: client.id,
      propertyId: home.id,
      title: `Archived ${suffix}`,
      lineItems: [{ name: 'Mulch', quantity: 1, unitPriceCents: 100 }],
    });
    await ok('POST', `/quotes/${archived.id}/transition`, { action: 'send' });
    await ok('POST', `/quotes/${archived.id}/transition`, { action: 'archive' });
    assert.deepEqual(
      prices(await ok('GET', `/properties/${home.id}`)).find((entry) => entry[0] === 'Mulch'),
      ['Mulch', 900, 'QUOTE'],
      'an archived quote does not count',
    );
  });

  await t.test('people without Show pricing see no prices', async () => {
    await ok('PUT', `/users/${users.office.id}/permissions`, {
      permissions: {
        clients: 'EDIT',
        requests: 'EDIT',
        quotes: 'EDIT',
        jobs: 'EDIT',
        invoices: 'VIEW',
        schedule: 'EDIT_ALL',
        timesheets: 'OWN',
        showPricing: false,
        payments: false,
        jobCosting: false,
        reports: false,
        clientCommunications: false,
      },
    });
    assert.equal((await ok('GET', `/properties/${home.id}`, undefined, cookies.office)).recentPricing, null);
    assert.equal(
      (await api('GET', `/properties/${home.id}`, undefined, cookies.outsider)).status,
      404,
      'another company',
    );
  });

  await t.test("the treatments tab lists this address's treatments only", async () => {
    await ok('PUT', '/chemical-tracking', { enabled: true });
    chemical = await ok('POST', '/chemicals', { name: `Neem oil ${suffix}` });
    const atHome = await ok('POST', '/chemical-treatments', {
      clientId: client.id,
      propertyId: home.id,
      appliedOn: today(),
      items: [{ chemicalId: chemical.id }],
    });
    await ok('POST', '/chemical-treatments', {
      clientId: client.id,
      propertyId: back.id,
      appliedOn: today(),
      items: [{ chemicalId: chemical.id }],
    });
    const listed = await ok('GET', `/chemical-treatments?propertyId=${home.id}`);
    assert.deepEqual([listed.enabled, listed.items.map((item) => item.id)], [true, [atHome.id]]);
    assert.equal(
      (await ok('GET', `/chemical-treatments?propertyId=${home.id}`, undefined, cookies.outsider)).items.length,
      0,
      'another company sees none',
    );
    assert.equal(
      (await api('GET', `/chemical-treatments?propertyId=${home.id}`, undefined, cookies.field)).status,
      403,
      'field users',
    );
  });
});
