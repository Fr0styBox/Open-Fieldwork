import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Property pins (docs/features/maps.md). The API runs once with maps off (the default) and once with MAPS_MODE=fake,
// whose made-up locations need no network; the background sweep is off in both (MAPS_SWEEP_INTERVAL_MS=0) and is driven
// here through the service with the same fake adapter. Nothing reaches Google.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const { MapsService } = require('../../apps/api/dist/maps/maps.service.js');
const { FakeMapsAdapter } = require('../../apps/api/dist/maps/fake-maps.adapter.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Maps-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users = {},
  cookies = {};

async function start(env) {
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAPS_SWEEP_INTERVAL_MS: '0', ...env },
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
    if (server.exitCode !== null) throw new Error(`Maps API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Maps API readiness failed: ${logs}`);
  for (const [name, user] of Object.entries(users)) cookies[name] = await login(user);
}
async function stop() {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
}
async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201, `login ${user.email}`);
  return response.headers.get('set-cookie').split(';')[0];
}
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
async function newClient(name, property) {
  const client = await ok('POST', '/clients', { firstName: name, lastName: `Maps ${suffix}` });
  return {
    ...client,
    properties: [await ok('POST', `/clients/${client.id}/properties`, { name: 'Home', ...property })],
  };
}
const pin = (id) =>
  db.property.findUniqueOrThrow({
    where: { id },
    select: { latitude: true, longitude: true, locationSource: true, locatedAt: true, locationPlaceId: true },
  });

before(async () => {
  company = await db.company.create({
    data: { name: `Maps verification ${suffix}`, currency: 'AED', timeZone: 'Asia/Dubai', country: 'AE' },
  });
  other = await db.company.create({
    data: { name: `Other maps company ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const user = async (name, role, companyId = company.id) =>
    db.user.create({
      data: {
        name: `${name}-${suffix}`,
        role,
        companyId,
        active: true,
        passwordHash: await hashPassword(password),
        email: `maps-${name}-${suffix}@example.invalid`,
      },
    });
  users = {
    admin: await user('admin', 'ADMIN'),
    viewer: await user('viewer', 'OFFICE'),
    field: await user('field', 'FIELD'),
    outsider: await user('outsider', 'ADMIN', other.id),
  };
  await start({ MAPS_MODE: 'off' });
  const presets = (await ok('GET', `/users/${users.viewer.id}/permissions`)).presets;
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { permissions: presets.VIEWER });
});
after(async () => {
  await stop();
  for (const row of [company, other])
    if (row)
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
  await db.$disconnect();
});

test('with maps off, screens are told so and a pin can still be placed by hand', async () => {
  for (const name of ['admin', 'viewer', 'field']) {
    assert.deepEqual(
      await ok('GET', '/maps/config', undefined, cookies[name]),
      {
        mode: 'off',
        configured: false,
        test: false,
        tiles: false,
        driveTimes: false,
        browserKey: null,
        mapId: null,
        retentionDays: 30,
      },
      name,
    );
  }
  const client = await newClient('Huda', { address: 'Villa 4, Street 12', city: 'Dubai', postalCode: '00000' });
  const property = client.properties[0];
  assert.deepEqual(
    [property.latitude, property.longitude, property.locationSource, property.locatedAt],
    [null, null, null, null],
    'a new property has no location',
  );
  const refused = await api('POST', `/properties/${property.id}/locate`, {});
  assert.deepEqual([refused.status, refused.data.code], [409, 'MAPS_NOT_CONFIGURED']);
  assert.match(refused.data.message, /place the pin by entering its coordinates/);
  const placed = await ok('PUT', `/properties/${property.id}/location`, {
    latitude: 25.20481234,
    longitude: 55.27079999,
  });
  assert.deepEqual(
    [placed.latitude, placed.longitude, placed.locationSource],
    [25.204812, 55.2708, 'MANUAL'],
    'six decimals are kept',
  );
  const shown = await ok('GET', `/properties/${property.id}`);
  assert.deepEqual([shown.latitude, shown.longitude, shown.locationSource], [25.204812, 55.2708, 'MANUAL']);
  const audit = await db.auditLog.findFirstOrThrow({
    where: { companyId: company.id, entityId: property.id, action: 'property.location_set' },
  });
  assert.deepEqual(
    [audit.actorId, audit.metadata],
    [users.admin.id, { source: 'MANUAL' }],
    'the audit names the source, never the coordinates',
  );
});

test('pins are checked, and only staff who edit clients may change them', async () => {
  const client = await newClient('Omar', { address: 'Unit 7, Al Quoz', city: 'Dubai' });
  const property = client.properties[0];
  for (const body of [
    { latitude: 91, longitude: 0 },
    { latitude: 0, longitude: -180.5 },
    { latitude: '25.2', longitude: 55 },
    { latitude: 25 },
    { latitude: 25, longitude: 55, source: 'GEOCODED' },
  ]) {
    assert.equal((await api('PUT', `/properties/${property.id}/location`, body)).status, 400, JSON.stringify(body));
  }
  for (const [name, path, method] of [
    ['viewer', 'location', 'PUT'],
    ['field', 'location', 'PUT'],
    ['viewer', 'location', 'DELETE'],
    ['viewer', 'locate', 'POST'],
    ['field', 'locate', 'POST'],
  ]) {
    const result = await api(
      method,
      `/properties/${property.id}/${path}`,
      method === 'PUT' ? { latitude: 25, longitude: 55 } : {},
      cookies[name],
    );
    assert.equal(result.status, 403, `${name} ${method} ${path}`);
  }
  for (const [method, path] of [
    ['PUT', 'location'],
    ['DELETE', 'location'],
    ['POST', 'locate'],
  ]) {
    const result = await api(
      method,
      `/properties/${property.id}/${path}`,
      method === 'PUT' ? { latitude: 25, longitude: 55 } : {},
      cookies.outsider,
    );
    assert.equal(result.status, 404, `another company: ${method} ${path}`);
  }
  assert.equal((await pin(property.id)).locationSource, null, 'nothing was stored by a refused call');
  assert.equal((await api('PUT', `/properties/missing-${suffix}/location`, { latitude: 1, longitude: 1 })).status, 404);
  assert.equal((await api('DELETE', `/properties/${property.id}/location`, { confirm: true })).status, 400);
  assert.equal((await api('POST', `/properties/${property.id}/locate`, { force: true })).status, 400);
});

test('in fake mode an address is looked up, a hand-placed pin is kept, and a new address clears the pin', async () => {
  await stop();
  await start({ MAPS_MODE: 'fake' });
  assert.deepEqual(await ok('GET', '/maps/config', undefined, cookies.field), {
    mode: 'fake',
    configured: true,
    test: true,
    tiles: false,
    driveTimes: true,
    browserKey: null,
    mapId: null,
    retentionDays: 30,
  });
  const client = await newClient('Layla', { address: 'Villa 9, Jumeirah 1', city: 'Dubai', postalCode: '00000' });
  const property = client.properties[0];
  const located = await ok('POST', `/properties/${property.id}/locate`, {});
  assert.equal(located.outcome, 'FOUND');
  assert.equal(located.locationSource, 'GEOCODED');
  assert.match(located.locationPlaceId, /^fake:/, 'screens can tell a test location by its place id');
  assert.ok(
    Math.abs(located.latitude - 25.2048) < 0.14 && Math.abs(located.longitude - 55.2708) < 0.14,
    'the company country (AE) steers the lookup',
  );
  assert.match((await pin(property.id)).locationPlaceId, /^fake:/);
  const again = await ok('POST', `/properties/${property.id}/locate`, {});
  assert.deepEqual(
    [again.latitude, again.longitude],
    [located.latitude, located.longitude],
    'the same address lands in the same place',
  );
  const audits = await db.auditLog.findMany({
    where: { companyId: company.id, entityId: property.id, action: 'property.located' },
  });
  assert.equal(audits.length, 2);
  assert.deepEqual(audits[0].metadata, { source: 'GEOCODED', provider: 'fake' });
  // Placed by hand, the pin is kept and not looked up again until it is removed.
  await ok('PUT', `/properties/${property.id}/location`, { latitude: 25.21, longitude: 55.25 });
  const manual = await api('POST', `/properties/${property.id}/locate`, {});
  assert.deepEqual([manual.status, manual.data.code], [409, 'LOCATION_MANUAL']);
  assert.equal((await pin(property.id)).latitude, 25.21);
  const removed = await ok('DELETE', `/properties/${property.id}/location`, {});
  assert.deepEqual(removed, {
    latitude: null,
    longitude: null,
    locationSource: null,
    locatedAt: null,
    locationPlaceId: null,
  });
  assert.ok(
    await db.auditLog.findFirst({
      where: {
        companyId: company.id,
        entityId: property.id,
        action: 'property.location_cleared',
        metadata: { equals: { source: 'MANUAL' } },
      },
    }),
  );
  assert.equal((await ok('POST', `/properties/${property.id}/locate`, {})).outcome, 'FOUND');
  // A changed address clears the pin (database trigger); other edits keep it.
  await ok('PATCH', `/properties/${property.id}`, { accessNotes: 'Side gate' });
  assert.equal((await pin(property.id)).locationSource, 'GEOCODED');
  await ok('PATCH', `/properties/${property.id}`, { address: 'Villa 10, Jumeirah 1' });
  assert.deepEqual(await pin(property.id), {
    latitude: null,
    longitude: null,
    locationSource: null,
    locatedAt: null,
    locationPlaceId: null,
  });
});

test('an address that is not found, and a provider that fails, are told apart', async () => {
  const lost = (await newClient('Saeed', { address: '1 Nowhere Lane', city: 'Dubai' })).properties[0];
  const notFound = await ok('POST', `/properties/${lost.id}/locate`, {});
  assert.deepEqual([notFound.outcome, notFound.locationSource, notFound.latitude], ['NOT_FOUND', 'NOT_FOUND', null]);
  const down = (await newClient('Mona', { address: '3 provider-down street', city: 'Dubai' })).properties[0];
  const failed = await api('POST', `/properties/${down.id}/locate`, {});
  assert.deepEqual([failed.status, failed.data.code, failed.data.reason], [503, 'MAPS_UNAVAILABLE', 'UNAVAILABLE']);
  assert.match(failed.data.message, /could not be reached/);
  assert.equal((await pin(down.id)).locationSource, null, 'a failure stores nothing, so it is tried again');
  assert.equal(
    await db.auditLog.count({ where: { companyId: company.id, entityId: down.id, action: 'property.located' } }),
    0,
  );
});

test('the sweep looks up waiting properties, skips archived clients, and deletes provider results after 30 days', async () => {
  const fake = new FakeMapsAdapter(),
    maps = new MapsService(db, fake);
  const waiting = [];
  for (const name of ['Rana', 'Yousef', 'Nadia'])
    waiting.push((await newClient(name, { address: `${name} House, Al Barsha`, city: 'Dubai' })).properties[0]);
  const archived = await newClient('Archived', { address: 'Old Villa, Deira', city: 'Dubai' });
  await db.client.update({ where: { id: archived.id }, data: { archived: true } });
  // Earlier tests left one property that fails at the provider; take it out of the way for this pass.
  await db.property.updateMany({
    where: { companyId: company.id, address: { contains: 'provider-down' } },
    data: { address: '3 Fixed Street' },
  });
  const first = await maps.sweep(new Date(), company.id);
  assert.ok(first.located >= 3, JSON.stringify(first));
  for (const property of waiting) assert.equal((await pin(property.id)).locationSource, 'GEOCODED');
  assert.equal((await pin(archived.properties[0].id)).locationSource, null, 'an archived client is not looked up');
  const system = await db.auditLog.findFirstOrThrow({
    where: { companyId: company.id, entityId: waiting[0].id, action: 'property.located' },
  });
  assert.equal(system.actorId, null, 'the sweep is the system');
  assert.equal((await maps.sweep(new Date(), company.id)).located, 0, 'nothing is looked up twice');

  // 31 days later: provider coordinates and "not found" are deleted and looked up again; a hand-placed pin stays.
  const old = new Date(Date.now() - 31 * 24 * 60 * 60_000);
  await db.property.updateMany({ where: { id: { in: waiting.map((row) => row.id) } }, data: { locatedAt: old } });
  const manual = waiting[2];
  await ok('PUT', `/properties/${manual.id}/location`, { latitude: 25.1, longitude: 55.2 });
  await db.property.update({ where: { id: manual.id }, data: { locatedAt: old } });
  const lost = await db.property.findFirstOrThrow({ where: { companyId: company.id, locationSource: 'NOT_FOUND' } });
  await db.property.update({ where: { id: lost.id }, data: { locatedAt: old } });
  const calls = fake.calls.geocode;
  const later = await maps.sweep(new Date(), company.id);
  assert.ok(later.expired >= 3, JSON.stringify(later));
  for (const property of waiting.slice(0, 2)) {
    const row = await pin(property.id);
    assert.equal(row.locationSource, 'GEOCODED');
    assert.ok(row.locatedAt > old, 'looked up again');
  }
  assert.deepEqual(
    [(await pin(manual.id)).locationSource, (await pin(manual.id)).latitude],
    ['MANUAL', 25.1],
    'a pin placed by hand is kept',
  );
  assert.equal((await pin(lost.id)).locationSource, 'NOT_FOUND', 'tried again, and still not found');
  assert.ok(fake.calls.geocode >= calls + 3);

  // With maps turned off since, results are still deleted on time, and nothing is looked up.
  await db.property.updateMany({ where: { id: waiting[0].id }, data: { locatedAt: old } });
  const off = new MapsService(db, null);
  assert.equal(off.status().mode, 'off');
  assert.deepEqual(await off.sweep(new Date(), company.id), { expired: 1, located: 0 });
  assert.equal((await pin(waiting[0].id)).locationSource, null);
});

test('the sweep pauses after a provider failure instead of trying every address', async () => {
  const fake = new FakeMapsAdapter(),
    maps = new MapsService(db, fake);
  const down = (await newClient('Down', { address: '9 provider-down road', city: 'Dubai' })).properties[0];
  await db.property.update({ where: { id: down.id }, data: { updatedAt: new Date('2000-01-01T00:00:00Z') } });
  const later = (await newClient('Later', { address: 'Later House, Karama', city: 'Dubai' })).properties[0];
  const first = await maps.sweep(new Date(), company.id);
  assert.equal(first.located, 0, 'the first address failed and the pass stopped');
  assert.equal((await pin(later.id)).locationSource, null);
  const paused = await maps.sweep(new Date(), company.id);
  assert.equal(paused.located, 0, 'paused');
  assert.equal(fake.calls.geocode, 1, 'one provider call in two passes');
});

test("the schedule's appointments carry their property's pin, for the map drawer", async () => {
  const client = await newClient('Reem', { address: 'Villa 2, Al Safa', city: 'Dubai' });
  const property = client.properties[0];
  await ok('PUT', `/properties/${property.id}/location`, { latitude: 25.17, longitude: 55.24 });
  const job = await ok('POST', '/jobs', {
    clientId: client.id,
    propertyId: property.id,
    title: `Map drawer ${suffix}`,
    lineItems: [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 4500 }],
  });
  await ok('POST', `/jobs/${job.id}/visits`, {
    startAt: '2046-03-05T06:00:00.000Z',
    endAt: '2046-03-05T07:00:00.000Z',
    assignedUserIds: [users.field.id],
  });
  const range = `from=${encodeURIComponent('2046-03-05T00:00:00.000Z')}&to=${encodeURIComponent('2046-03-06T00:00:00.000Z')}`;
  for (const name of ['admin', 'field']) {
    const visits = await ok('GET', `/visits?${range}`, undefined, cookies[name]);
    const mine = visits.find((visit) => visit.jobId === job.id);
    assert.ok(mine, name);
    assert.deepEqual(
      [mine.job.property.latitude, mine.job.property.longitude, mine.job.property.locationSource],
      [25.17, 55.24, 'MANUAL'],
      `${name} sees the pin`,
    );
  }
  const request = await ok('POST', '/requests', {
    clientId: client.id,
    propertyId: property.id,
    title: `Map drawer assessment ${suffix}`,
  });
  await ok('POST', `/requests/${request.id}/assessment`, {
    startAt: '2046-03-05T08:00:00.000Z',
    endAt: '2046-03-05T09:00:00.000Z',
    assignedUserIds: [],
  });
  const assessment = (await ok('GET', `/assessments?${range}`)).find((row) => row.requestId === request.id);
  assert.deepEqual([assessment.request.property.latitude, assessment.request.property.longitude], [25.17, 55.24]);
});
