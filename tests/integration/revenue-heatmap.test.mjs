import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Sent invoice value by the service address's postal area, placed at
// the middle of the area's property pins. Pins are placed by hand, so no maps provider is involved.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Heatmap-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  cookies = {},
  client;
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
async function ok(method, path, body, cookie) {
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
const property = async (name, postalCode, pin) => {
  const row = await ok('POST', `/clients/${client.id}/properties`, {
    name,
    address: `${name} ${suffix}`,
    city: 'Kochi',
    ...(postalCode === undefined ? {} : { postalCode }),
  });
  if (pin) await ok('PUT', `/properties/${row.id}/location`, pin);
  return row;
};
const sent = async (propertyId, unitPriceCents, discountCents = 0) => {
  const invoice = await ok('POST', '/invoices', {
    clientId: client.id,
    ...(propertyId ? { propertyId } : {}),
    title: 'Work',
    discountCents,
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents }],
  });
  return ok('POST', `/invoices/${invoice.id}/mark-sent`, {});
};

before(async () => {
  company = await db.company.create({
    data: { name: `Heatmap verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata', country: 'IN' },
  });
  const foreign = await db.company.create({ data: { name: `Heatmap isolation ${suffix}`, country: 'IN' } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `heat-${name}-${suffix}@example.invalid` } });
  const users = {
    admin: await user('admin', 'ADMIN'),
    office: await user('office', 'OFFICE'),
    field: await user('field', 'FIELD'),
    outsider: await user('outsider', 'ADMIN', foreign.id),
  };
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled', MAPS_SWEEP_INTERVAL_MS: '0' },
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
    if (server.exitCode !== null) throw new Error(`Heatmap API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Heatmap API readiness failed: ${logs}`);
  for (const [name, row] of Object.entries(users)) cookies[name] = await login(row);
  // The office user has the viewer preset, without Reports.
  await ok('PUT', `/users/${users.office.id}/permissions`, {
    permissions: (await ok('GET', `/users/${users.office.id}/permissions`)).presets.VIEWER,
  });
  client = await ok('POST', '/clients', { firstName: 'Anil', lastName: `Heatmap ${suffix}` });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.outboxEvent.updateMany({
    where: { companyId: company.id, status: 'PENDING' },
    data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
  });
  await db.$disconnect();
});

test('sent invoice value by postal area, placed at the middle of its pins, with the rest counted apart', async () => {
  const a1 = await property('Lake villa', '682 001', { latitude: 9.9, longitude: 76.2 });
  const a2 = await property('Lake flat', '682001', { latitude: 10.1, longitude: 76.4 });
  const b = await property('Hill house', '682030');
  const none = await property('No code', undefined, { latitude: 9.95, longitude: 76.25 });
  await sent(a1.id, 10000, 1000);
  await sent(a2.id, 5000);
  await sent(b.id, 30000);
  await sent(none.id, 2000);
  await sent(null, 7000);
  // A draft and a voided invoice are not revenue.
  await ok('POST', '/invoices', {
    clientId: client.id,
    propertyId: a1.id,
    title: 'Draft',
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 99900 }],
  });
  const voided = await sent(a1.id, 88800);
  await ok('POST', `/invoices/${voided.id}/void`, { reason: 'CREATED_IN_ERROR' });
  const map = await ok('GET', '/insights/revenue-heatmap?period=MONTH_TO_DATE');
  assert.equal(map.period, 'MONTH_TO_DATE');
  assert.equal(map.country, 'IN');
  assert.equal(map.timeZone, 'Asia/Kolkata');
  assert.deepEqual(
    map.areas,
    [
      { area: '682030', invoices: 1, totalCents: 30000, pins: 0, latitude: null, longitude: null },
      { area: '682001', invoices: 2, totalCents: 14000, pins: 2, latitude: 10, longitude: 76.3 },
    ],
    'subtotal less discount; spaces in postal codes ignored; an area without pins has no place',
  );
  assert.deepEqual(map.unplaced, { invoices: 2, totalCents: 9000 }, 'no postal code, or no single service address');
  assert.equal(map.totalCents, 53000);
});

test('last month by default, custom dates, and the period checks', async () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const lastMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 15, 6));
  const earlier = await property('Old shop', '682011', { latitude: 9.8, longitude: 76.1 });
  const invoice = await sent(earlier.id, 4000);
  await db.invoice.update({ where: { id: invoice.id }, data: { issuedAt: lastMonth } });
  const map = await ok('GET', '/insights/revenue-heatmap');
  assert.equal(map.period, 'LAST_MONTH');
  assert.deepEqual(map.areas, [
    { area: '682011', invoices: 1, totalCents: 4000, pins: 1, latitude: 9.8, longitude: 76.1 },
  ]);
  const day = lastMonth.toISOString().slice(0, 10);
  assert.equal((await ok('GET', `/insights/revenue-heatmap?from=${day}&to=${day}`)).areas.length, 1);
  for (const query of ['period=SOMETIME', `period=LAST_MONTH&from=${day}&to=${day}`, `from=${day}`, 'extra=1'])
    assert.equal((await api('GET', `/insights/revenue-heatmap?${query}`)).status, 400, query);
});

test('only people with Reports, in their own company', async () => {
  for (const name of ['office', 'field'])
    assert.equal((await api('GET', '/insights/revenue-heatmap', undefined, cookies[name])).status, 403, name);
  assert.equal((await api('GET', '/insights/revenue-heatmap', undefined, null)).status, 401);
  const foreign = await ok('GET', '/insights/revenue-heatmap?period=MONTH_TO_DATE', undefined, cookies.outsider);
  assert.deepEqual([foreign.areas, foreign.totalCents], [[], 0], 'another company sees none of these invoices');
});
