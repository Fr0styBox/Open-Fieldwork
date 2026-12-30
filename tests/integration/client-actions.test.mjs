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
const password = `Client-actions-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users,
  cookies = {},
  tags = {},
  clients = {};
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
const newClient = (name) =>
  ok('POST', '/clients', { name: `${name} ${suffix}`, email: `ca-${name.toLowerCase()}-${suffix}@example.invalid` });
const tagIdsOf = async (clientId) =>
  (await db.clientTag.findMany({ where: { clientId }, select: { tagId: true } })).map((link) => link.tagId).sort();

before(async () => {
  company = await db.company.create({
    data: { name: `Client actions verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({
    data: { name: `Other company ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  users = {
    admin: await user('ca-admin', 'ADMIN'),
    manager: await user('ca-manager', 'OFFICE'),
    lead: await user('ca-lead', 'OFFICE'),
    viewer: await user('ca-viewer', 'OFFICE'),
    field: await user('ca-field', 'FIELD'),
  };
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
    if (server.exitCode !== null) throw new Error(`Client actions API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Client actions API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
  // Manager (default) has clients Delete; Crew lead edits clients but cannot delete them; Viewer only views.
  await ok('PUT', `/users/${users.lead.id}/permissions`, { preset: 'CREW_LEAD' });
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { preset: 'VIEWER' });
  for (const name of ['Gold', 'Weekly', 'Legacy'])
    tags[name] = await ok('POST', '/tags', { name: `${name} ${suffix}` });
  tags.foreign = await db.tag.create({
    data: { companyId: other.id, name: `Foreign ${suffix}`, normalizedName: `foreign ${suffix}` },
  });
  clients.ash = await ok('POST', '/clients', {
    name: `Ash ${suffix}`,
    email: `ca-ash-${suffix}@example.invalid`,
    tagIds: [tags.Legacy.id],
  });
  clients.birch = await newClient('Birch');
  clients.cedar = await newClient('Cedar');
  await ok('PATCH', `/tags/${tags.Legacy.id}`, { active: false });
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

// docs/features/client-lifecycle.md.
test('clients: bulk tag edits and deleting clients without records', async (t) => {
  await t.test(
    'tags are added to and removed from several clients at once; inactive tags can only be removed',
    async () => {
      const result = await ok('POST', '/clients/bulk/tags', {
        clientIds: [clients.ash.id, clients.birch.id],
        add: [tags.Gold.id],
        remove: [tags.Legacy.id],
      });
      assert.deepEqual(result, { clients: 2, updated: 2 });
      assert.deepEqual(await tagIdsOf(clients.ash.id), [tags.Gold.id], 'Ash gained Gold and lost the inactive Legacy');
      assert.deepEqual(await tagIdsOf(clients.birch.id), [tags.Gold.id]);
      const audit = await db.auditLog.findFirst({
        where: { companyId: company.id, action: 'client.tags_updated', entityId: clients.ash.id },
      });
      assert.deepEqual(audit.metadata, { added: [tags.Gold.id], removed: [tags.Legacy.id] });
      assert.deepEqual(
        await ok('POST', '/clients/bulk/tags', { clientIds: [clients.ash.id, clients.birch.id], add: [tags.Gold.id] }),
        { clients: 2, updated: 0 },
        'nothing left to change',
      );
      // Crew lead edits clients.
      assert.deepEqual(
        await ok(
          'POST',
          '/clients/bulk/tags',
          { clientIds: [clients.birch.id, clients.cedar.id], add: [tags.Weekly.id], remove: [tags.Gold.id] },
          cookies.lead,
        ),
        { clients: 2, updated: 2 },
      );
      assert.deepEqual(await tagIdsOf(clients.birch.id), [tags.Weekly.id]);
      assert.deepEqual(await tagIdsOf(clients.cedar.id), [tags.Weekly.id]);
    },
  );

  await t.test('bulk tag edits are refused for bad input, unknown clients and without client editing', async () => {
    const refused = async (body, status, cookie) => {
      const result = await api('POST', '/clients/bulk/tags', body, cookie);
      assert.equal(result.status, status, JSON.stringify(result.data));
      return result.data;
    };
    const ids = [clients.ash.id];
    assert.equal(
      (await refused({ clientIds: ids, add: [tags.Legacy.id] }, 400)).message,
      'Choose active tags belonging to this company',
    );
    await refused({ clientIds: ids, add: [tags.foreign.id] }, 400);
    await refused({ clientIds: ids }, 400);
    await refused({ clientIds: ids, add: [tags.Gold.id], remove: [tags.Gold.id] }, 400);
    await refused({ clientIds: [], add: [tags.Gold.id] }, 400);
    await refused({ clientIds: [clients.ash.id, clients.ash.id], add: [tags.Gold.id] }, 400);
    await refused(
      { clientIds: Array.from({ length: 101 }, (_, index) => `client-${index}`), add: [tags.Gold.id] },
      400,
    );
    await refused({ clientIds: [clients.ash.id, 'missing-client'], add: [tags.Gold.id] }, 404);
    await refused({ clientIds: ids, add: [tags.Gold.id] }, 403, cookies.viewer);
    await refused({ clientIds: ids, add: [tags.Gold.id] }, 403, cookies.field);
    assert.deepEqual(await tagIdsOf(clients.ash.id), [tags.Gold.id], 'refusals change nothing');
  });

  await t.test(
    'a client without records is deleted with their properties, contacts, tags, portal links and custom field values',
    async () => {
      const dune = await newClient('Dune');
      const property = await ok('POST', `/clients/${dune.id}/properties`, {
        name: 'Cabin',
        address: '1 Synthetic Row',
        city: 'Pune',
      });
      await ok('POST', `/clients/${dune.id}/contacts`, {
        name: 'Site',
        email: `ca-site-${suffix}@example.invalid`,
        propertyIds: [property.id],
      });
      await ok('POST', '/clients/bulk/tags', { clientIds: [dune.id], add: [tags.Gold.id, tags.Weekly.id] });
      await ok('POST', `/clients/${dune.id}/portal-access`, {});
      const field = await ok('POST', '/custom-fields', {
        target: 'CLIENT',
        name: `Gate code ${suffix}`,
        valueType: 'TEXT',
      });
      const propertyField = await ok('POST', '/custom-fields', {
        target: 'PROPERTY',
        name: `Parking ${suffix}`,
        valueType: 'TEXT',
      });
      await ok('PUT', '/custom-fields/values', {
        entityType: 'CLIENT',
        entityId: dune.id,
        values: { [field.id]: '4512' },
      });
      await ok('PUT', '/custom-fields/values', {
        entityType: 'PROPERTY',
        entityId: property.id,
        values: { [propertyField.id]: 'Street' },
      });
      const impact = await ok('GET', `/clients/${dune.id}/deletion`, undefined, cookies.manager);
      assert.deepEqual(
        [impact.deletable, impact.blockers, impact.message, impact.client.name],
        [true, [], null, `Dune ${suffix}`],
      );
      assert.deepEqual(impact.removes, {
        properties: 1,
        contacts: 1,
        tags: 2,
        portalLinks: 1,
        customFieldValues: 2,
        notes: 0,
        tasks: 0,
      });
      assert.equal(impact.propertyIds, undefined, 'internal ids are not returned');
      assert.equal(
        (await api('DELETE', `/clients/${dune.id}`, {}, cookies.manager)).status,
        400,
        'needs confirm: true',
      );
      assert.equal(
        (await api('GET', `/clients/${dune.id}/deletion`, undefined, cookies.lead)).status,
        403,
        'Crew lead cannot delete clients',
      );
      assert.equal((await api('DELETE', `/clients/${dune.id}`, { confirm: true }, cookies.lead)).status, 403);
      assert.equal((await api('DELETE', `/clients/${dune.id}`, { confirm: true }, cookies.field)).status, 403);
      const deleted = await ok('DELETE', `/clients/${dune.id}`, { confirm: true }, cookies.manager);
      assert.deepEqual(deleted, {
        id: dune.id,
        deleted: true,
        name: `Dune ${suffix}`,
        properties: 1,
        contacts: 1,
        tags: 2,
        portalLinks: 1,
        customFieldValues: 2,
        notes: 0,
        tasks: 0,
      });
      const left = await Promise.all([
        db.client.count({ where: { id: dune.id } }),
        db.property.count({ where: { id: property.id } }),
        db.clientContact.count({ where: { clientId: dune.id } }),
        db.contactProperty.count({ where: { propertyId: property.id } }),
        db.clientTag.count({ where: { clientId: dune.id } }),
        db.portalAccess.count({ where: { clientId: dune.id } }),
        db.customFieldValue.count({ where: { entityId: { in: [dune.id, property.id] } } }),
      ]);
      assert.deepEqual(left, [0, 0, 0, 0, 0, 0, 0]);
      const audit = await db.auditLog.findFirst({
        where: { companyId: company.id, action: 'client.deleted', entityId: dune.id },
      });
      assert.deepEqual([audit.metadata.name, audit.metadata.properties], [`Dune ${suffix}`, 1]);
      assert.equal((await api('DELETE', `/clients/${dune.id}`, { confirm: true })).status, 404, 'a second delete');
      assert.equal(
        await db.tag.count({ where: { id: { in: [tags.Gold.id, tags.Weekly.id] } } }),
        2,
        'the tags themselves stay',
      );
    },
  );

  await t.test(
    'a client with a request and a quote, or with only an emailed statement, is kept with what they have',
    async () => {
      const elm = await newClient('Elm');
      await ok('POST', '/quotes', {
        clientId: elm.id,
        title: `Hedge ${suffix}`,
        lineItems: [{ name: 'Hedge', quantity: 1, unitPriceCents: 5000 }],
      });
      await ok('POST', '/requests', { clientId: elm.id, title: `Hedge request ${suffix}` });
      const impact = await ok('GET', `/clients/${elm.id}/deletion`);
      assert.deepEqual(
        [impact.deletable, impact.blockers, impact.message],
        [
          false,
          ['1 request', '1 quote'],
          'This client has 1 request and 1 quote, so they cannot be deleted. Archive them instead to keep their history.',
        ],
      );
      const refused = await api('DELETE', `/clients/${elm.id}`, { confirm: true });
      assert.deepEqual(
        [refused.status, refused.data.code, refused.data.blockers],
        [409, 'CLIENT_HAS_RECORDS', ['1 request', '1 quote']],
      );
      // A statement emailed to a client without other records keeps them too.
      const fern = await newClient('Fern');
      await ok('POST', `/clients/${fern.id}/statement/email`, { range: 'LIFETIME' });
      assert.deepEqual((await ok('GET', `/clients/${fern.id}/deletion`)).blockers, ['1 emailed statement']);
      assert.equal((await api('GET', `/clients/missing-client/deletion`)).status, 404);
      const foreign = await db.client.create({ data: { companyId: other.id, name: `Foreign ${suffix}` } });
      assert.equal((await api('DELETE', `/clients/${foreign.id}`, { confirm: true })).status, 404);
      assert.equal(await db.client.count({ where: { id: { in: [elm.id, fern.id, foreign.id] } } }), 3);
      clients.elm = elm;
    },
  );

  await t.test('bulk delete removes the clients without records and lists the ones kept', async () => {
    const gale = await newClient('Gale'),
      holly = await newClient('Holly');
    assert.equal(
      (await api('POST', '/clients/bulk/delete', { clientIds: [gale.id] })).status,
      400,
      'needs confirm: true',
    );
    assert.equal(
      (await api('POST', '/clients/bulk/delete', { clientIds: [gale.id], confirm: true }, cookies.lead)).status,
      403,
    );
    assert.equal(
      (await api('POST', '/clients/bulk/delete', { clientIds: [gale.id], confirm: true }, cookies.viewer)).status,
      403,
    );
    assert.equal(
      (await api('POST', '/clients/bulk/delete', { clientIds: [gale.id, 'missing-client'], confirm: true })).status,
      404,
    );
    assert.equal(await db.client.count({ where: { id: gale.id } }), 1, 'an unknown id deletes nothing');
    const result = await ok(
      'POST',
      '/clients/bulk/delete',
      { clientIds: [gale.id, clients.elm.id, holly.id], confirm: true },
      cookies.manager,
    );
    assert.deepEqual(result.deleted, [
      { id: gale.id, name: `Gale ${suffix}` },
      { id: holly.id, name: `Holly ${suffix}` },
    ]);
    assert.deepEqual(
      result.kept.map((client) => [client.id, client.blockers]),
      [[clients.elm.id, ['1 request', '1 quote']]],
    );
    assert.equal(await db.client.count({ where: { id: { in: [gale.id, holly.id] } } }), 0);
    assert.equal(await db.client.count({ where: { id: clients.elm.id } }), 1);
    assert.equal(
      await db.auditLog.count({
        where: { companyId: company.id, action: 'client.deleted', entityId: { in: [gale.id, holly.id] } },
      }),
      2,
    );
  });
});
