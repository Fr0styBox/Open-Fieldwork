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
const password = `Property-deletion-verification-${randomUUID()}`;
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
    data: { name: `Property deletion verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Property deletion isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('pdel-admin', 'ADMIN'),
    user('pdel-office', 'OFFICE'),
    user('pdel-field', 'FIELD'),
    user('pdel-outsider', 'ADMIN', foreign.id),
    user('pdel-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Property deletion API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Property deletion API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Property deletion client ${suffix}`,
    email: `pdel-${suffix}@example.invalid`,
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

const newProperty = (name) => ok('POST', `/clients/${client.id}/properties`, { name, address: `${name} Road` });
const remove = (id, body = { confirm: true }, cookie = adminCookie) => api('DELETE', `/properties/${id}`, body, cookie);

test('property deletion', async (t) => {
  await t.test(
    'a property used by a request, quote, job or invoice is kept and the refusal names the work',
    async () => {
      const used = {};
      for (const kind of ['request', 'quote', 'job', 'invoice']) used[kind] = await newProperty(`Used by ${kind}`);
      await ok('POST', '/requests', { clientId: client.id, propertyId: used.request.id, title: 'Look at the roof' });
      await ok('POST', '/quotes', {
        clientId: client.id,
        propertyId: used.quote.id,
        title: 'Roof',
        lineItems: [line()],
      });
      await ok('POST', '/jobs', { clientId: client.id, propertyId: used.job.id, title: 'Roof', lineItems: [line()] });
      await ok('POST', '/invoices', {
        clientId: client.id,
        propertyId: used.invoice.id,
        title: 'Roof',
        lineItems: [line()],
      });
      await ok('POST', '/quotes', {
        clientId: client.id,
        propertyId: used.quote.id,
        title: 'Gutters',
        lineItems: [line()],
      });
      const impact = await ok('GET', `/properties/${used.quote.id}/deletion`);
      assert.deepEqual([impact.deletable, impact.blockers], [false, ['2 quotes']]);
      assert.equal(
        impact.message,
        'This property has 2 quotes, so it cannot be deleted. Its records keep the address; add a new property for new work instead.',
      );
      for (const kind of ['request', 'quote', 'job', 'invoice']) {
        const refused = await remove(used[kind].id);
        assert.deepEqual([refused.status, refused.data.code], [409, 'PROPERTY_IN_USE'], kind);
        assert.ok(await db.property.findUnique({ where: { id: used[kind].id } }), `${kind} property kept`);
      }
      await assert.rejects(
        db.$executeRawUnsafe('DELETE FROM "Property" WHERE id = $1', used.job.id),
        /Property_delete_check/,
        'the database refuses too',
      );
      assert.equal(
        (await db.job.findFirstOrThrow({ where: { companyId: company.id, propertyId: used.job.id } })).propertyId,
        used.job.id,
      );
    },
  );

  await t.test(
    'an unused property is deleted after confirmation with its contact links and custom field values',
    async () => {
      const cabin = await newProperty('Cabin');
      await ok('POST', `/clients/${client.id}/contacts`, {
        name: 'Caretaker',
        email: `care-${suffix}@example.invalid`,
        propertyIds: [cabin.id],
      });
      const field = await ok('POST', '/custom-fields', {
        target: 'PROPERTY',
        name: `Gate ${suffix}`,
        valueType: 'TEXT',
      });
      await ok('PUT', '/custom-fields/values', {
        entityType: 'PROPERTY',
        entityId: cabin.id,
        values: { [field.id]: '4417#' },
      });
      assert.deepEqual(await ok('GET', `/properties/${cabin.id}/deletion`), {
        deletable: true,
        blockers: [],
        message: null,
        removes: { contacts: 1, customFieldValues: 1 },
      });
      for (const body of [{}, { confirm: false }, undefined])
        assert.equal((await remove(cabin.id, body ?? {})).status, 400, 'explicit confirmation');
      const done = await remove(cabin.id);
      assert.deepEqual(
        [done.status, done.data.deleted, done.data.contacts, done.data.customFieldValues, done.data.clientId],
        [200, true, 1, 1, client.id],
      );
      assert.equal(await db.property.findUnique({ where: { id: cabin.id } }), null);
      assert.equal(await db.contactProperty.count({ where: { propertyId: cabin.id } }), 0);
      assert.equal(
        await db.clientContact.count({ where: { clientId: client.id, name: 'Caretaker' } }),
        1,
        'the contact itself stays',
      );
      assert.equal(await db.customFieldValue.count({ where: { entityType: 'PROPERTY', entityId: cabin.id } }), 0);
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'property.deleted', entityId: cabin.id },
      });
      assert.deepEqual(
        [audit.metadata.name, audit.metadata.address, audit.metadata.contacts],
        ['Cabin', 'Cabin Road', 1],
      );
      assert.equal((await remove(cabin.id)).status, 404);
    },
  );

  await t.test('only users who may delete clients can delete properties, within their company', async () => {
    const shed = await newProperty('Shed');
    assert.equal((await remove(shed.id, { confirm: true }, fieldCookie)).status, 403);
    assert.equal((await remove(shed.id, { confirm: true }, foreignCookie)).status, 404);
    assert.equal((await api('GET', `/properties/${shed.id}/deletion`, undefined, foreignCookie)).status, 404);
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'CREW_LEAD' });
    try {
      assert.equal((await remove(shed.id, { confirm: true }, officeCookie)).status, 403, 'clients Edit is not enough');
      assert.equal((await api('GET', `/properties/${shed.id}/deletion`, undefined, officeCookie)).status, 403);
    } finally {
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    }
    assert.equal((await remove(shed.id, { confirm: true }, officeCookie)).status, 200, 'a manager may');
  });
});
