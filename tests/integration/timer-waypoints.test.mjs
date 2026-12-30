import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// When an administrator
// turns it on, a person's own timer start, switch and stop may carry the browser's location; nothing is tracked between.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Waypoint-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  cookies = {},
  users = {},
  categories = [];
async function api(method, path, body, cookie = cookies.field) {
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
const category = (code) => categories.find((row) => row.code === code);
const key = () => `waypoint-${randomUUID()}`;
const place = (latitude, longitude, accuracyMeters = 20, capturedAt = new Date().toISOString()) => ({
  latitude,
  longitude,
  accuracyMeters,
  capturedAt,
});
const points = (entry) =>
  entry.waypoints.map(({ kind, latitude, longitude, accuracyMeters }) => [kind, latitude, longitude, accuracyMeters]);
const stored = async (entryId) =>
  (await db.timeWaypoint.findMany({ where: { entryId }, orderBy: { kind: 'asc' } })).map((row) => [
    row.kind,
    row.latitude,
    row.longitude,
    row.accuracyMeters,
  ]);
const settings = async (body, cookie = cookies.admin) =>
  api(
    'PATCH',
    '/time-settings',
    { version: (await ok('GET', '/time-settings', undefined, cookies.admin)).version, ...body },
    cookie,
  );
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

before(async () => {
  company = await db.company.create({ data: { name: `Timer locations ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const user = async (name, role) =>
    db.user.create({
      data: {
        name: `${name}-${suffix}`,
        role,
        companyId: company.id,
        active: true,
        passwordHash: await hashPassword(password),
        email: `waypoint-${name}-${suffix}@example.invalid`,
      },
    });
  users = {
    admin: await user('admin', 'ADMIN'),
    office: await user('office', 'OFFICE'),
    field: await user('field', 'FIELD'),
    other: await user('other', 'FIELD'),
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
    if (server.exitCode !== null) throw new Error(`Waypoint API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Waypoint API readiness failed: ${logs}`);
  for (const [name, row] of Object.entries(users)) cookies[name] = await login(row);
  categories = await ok('GET', '/time-categories');
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('locations are off until an administrator turns them on', async () => {
  assert.equal((await ok('GET', '/time-settings', undefined, cookies.admin)).recordTimerLocation, false);
  const refused = await api('POST', '/timers/start', {
    categoryId: category('GENERAL').id,
    idempotencyKey: key(),
    expectedActiveId: null,
    location: place(9.9312, 76.2673),
  });
  assert.deepEqual([refused.status, refused.data.message], [400, 'This company does not record timer locations']);
  assert.equal(
    (await ok('GET', `/timers/active?userId=${users.field.id}`)).entry,
    null,
    'a refused start starts nothing',
  );
  const office = await settings({ recordTimerLocation: true }, cookies.office);
  assert.deepEqual(
    [office.status, office.data.message],
    [403, 'Only administrators can change whether timer locations are recorded'],
  );
  assert.equal(
    (await settings({ recordTimerLocation: true }, cookies.field)).status,
    403,
    'field users change no time settings',
  );
  assert.equal((await settings({ recordTimerLocation: 'yes' })).status, 400);
  const on = await settings({ recordTimerLocation: true });
  assert.deepEqual([on.status, on.data.recordTimerLocation], [200, true]);
  const audit = await db.auditLog.findFirstOrThrow({
    where: { companyId: company.id, action: 'time.settings.updated' },
    orderBy: { createdAt: 'desc' },
  });
  assert.deepEqual(
    [audit.metadata.before.recordTimerLocation, audit.metadata.after.recordTimerLocation],
    [false, true],
  );
  // Office users keep their display settings, sending the setting unchanged or not at all.
  assert.equal((await settings({ displayFormat: 'DECIMAL', recordTimerLocation: true }, cookies.office)).status, 200);
  assert.equal((await settings({ weekStartsOn: 0 }, cookies.office)).data.recordTimerLocation, true);
  const sheet = await ok('GET', `/timesheets?date=${today()}&view=day`);
  assert.equal(sheet.settings.recordTimerLocation, true, 'field users learn it with their timesheet');
});

test('a start, a switch and a stop each record one place, once', async () => {
  // A retry (the offline queue, or a lost response) sends the same body again.
  const startBody = {
    categoryId: category('GENERAL').id,
    idempotencyKey: key(),
    expectedActiveId: null,
    location: place(9.931212345, 76.267312345, 18.44),
  };
  const started = await ok('POST', '/timers/start', startBody);
  assert.deepEqual(
    points(started.entry),
    [['START', 9.931212, 76.267312, 18.4]],
    'stored to six decimals (about 0.1 m) and returned',
  );
  const replay = await ok('POST', '/timers/start', startBody);
  assert.equal(replay.entry.id, started.entry.id);
  assert.deepEqual(
    await stored(started.entry.id),
    [['START', 9.931212, 76.267312, 18.4]],
    'a retried start adds nothing',
  );
  for (const location of [
    place(91, 0),
    place(0, -180.5),
    place(1, 2, 0),
    place(1, 2, 100001),
    { latitude: 1, longitude: 2, accuracyMeters: 5 },
    { ...place(1, 2), altitude: 3 },
    place(1, 2, 5, new Date(Date.now() + 3_600_000).toISOString()),
  ]) {
    const result = await api('POST', '/timers/start', {
      categoryId: category('OFFICE').id,
      idempotencyKey: key(),
      expectedActiveId: started.entry.id,
      location,
    });
    assert.equal(result.status, 400, JSON.stringify(location));
  }
  assert.equal(
    (await ok('GET', `/timers/active?userId=${users.field.id}`)).entry.id,
    started.entry.id,
    'refused switches change nothing',
  );
  // Switching: one place is the end of the first activity and the start of the next.
  const switched = await ok('POST', '/timers/start', {
    categoryId: category('OFFICE').id,
    idempotencyKey: key(),
    expectedActiveId: started.entry.id,
    location: place(9.94, 76.26, 35),
  });
  assert.deepEqual(points(switched.stoppedEntry), [
    ['START', 9.931212, 76.267312, 18.4],
    ['STOP', 9.94, 76.26, 35],
  ]);
  assert.deepEqual(points(switched.entry), [['START', 9.94, 76.26, 35]]);
  const stopBody = { idempotencyKey: key(), location: place(9.95, 76.25, 12) };
  const stopped = await ok('POST', `/timers/${switched.entry.id}/stop`, stopBody);
  assert.deepEqual(points(stopped.entry), [
    ['START', 9.94, 76.26, 35],
    ['STOP', 9.95, 76.25, 12],
  ]);
  await ok('POST', `/timers/${switched.entry.id}/stop`, stopBody);
  await ok('POST', `/timers/${switched.entry.id}/stop`, { idempotencyKey: key(), location: place(1, 1, 1) });
  assert.deepEqual(
    await stored(switched.entry.id),
    [
      ['START', 9.94, 76.26, 35],
      ['STOP', 9.95, 76.25, 12],
    ],
    'a retried or repeated stop adds nothing',
  );
  // Without a location (declined in the browser, or too slow), the timer works the same.
  const plain = await ok('POST', '/timers/start', {
    categoryId: category('GENERAL').id,
    idempotencyKey: key(),
    expectedActiveId: null,
  });
  assert.deepEqual((await ok('POST', `/timers/${plain.entry.id}/stop`, { idempotencyKey: key() })).entry.waypoints, []);
  // Audit snapshots keep no locations; they stay on the entry.
  const audits = await db.auditLog.findMany({
    where: { companyId: company.id, entityId: { in: [started.entry.id, switched.entry.id] } },
  });
  assert.ok(
    audits.length >= 4 &&
      audits.every(
        (row) => !JSON.stringify(row.metadata).includes('waypoints') && !JSON.stringify(row.metadata).includes('76.26'),
      ),
  );
  const history = await ok('GET', `/time-entries/${switched.entry.id}/history`);
  assert.ok(history.items.length >= 2 && !JSON.stringify(history.items).includes('waypoints'));
});

test("only a person's own timer, seen by them and by office users who see everyone's time", async () => {
  const forField = await api(
    'POST',
    '/timers/start',
    {
      userId: users.field.id,
      categoryId: category('GENERAL').id,
      idempotencyKey: key(),
      expectedActiveId: null,
      location: place(25.2, 55.27),
    },
    cookies.admin,
  );
  assert.deepEqual(
    [forField.status, forField.data.message],
    [400, 'A location is recorded only with your own timer'],
    "an administrator's device is not where the field user is",
  );
  const started = await ok(
    'POST',
    '/timers/start',
    { userId: users.field.id, categoryId: category('GENERAL').id, idempotencyKey: key(), expectedActiveId: null },
    cookies.admin,
  );
  const stopFor = await api(
    'POST',
    `/timers/${started.entry.id}/stop`,
    { idempotencyKey: key(), location: place(25.2, 55.27) },
    cookies.admin,
  );
  assert.deepEqual([stopFor.status, stopFor.data.message], [400, 'A location is recorded only with your own timer']);
  const stopped = await ok('POST', `/timers/${started.entry.id}/stop`, {
    idempotencyKey: key(),
    location: place(9.96, 76.24),
  });
  assert.deepEqual(points(stopped.entry), [['STOP', 9.96, 76.24, 20]], 'the field user stopping their own timer');
  // An administrator's own timer.
  const own = await ok(
    'POST',
    '/timers/start',
    { categoryId: category('OFFICE').id, idempotencyKey: key(), expectedActiveId: null, location: place(25.2, 55.27) },
    cookies.admin,
  );
  await ok('POST', `/timers/${own.entry.id}/stop`, { idempotencyKey: key() }, cookies.admin);
  assert.deepEqual(points(own.entry), [['START', 25.2, 55.27, 20]]);
  // Who sees them: the person and office users with everyone's timesheets; never another field user.
  const officeView = await ok(
    'GET',
    `/timesheets?date=${today()}&view=day&userId=${users.field.id}`,
    undefined,
    cookies.office,
  );
  assert.ok(officeView.entries.filter((entry) => entry.waypoints.length).length >= 3);
  const otherView = await ok('GET', `/timesheets?date=${today()}&view=day`, undefined, cookies.other);
  assert.equal(otherView.entries.length, 0);
  assert.equal(
    (await api('GET', `/timesheets?date=${today()}&view=day&userId=${users.field.id}`, undefined, cookies.other))
      .status,
    403,
  );
  assert.equal((await api('GET', `/time-entries/${stopped.entry.id}/history`, undefined, cookies.other)).status, 404);
  // Turning it off keeps the places already recorded and refuses new ones.
  assert.equal((await settings({ recordTimerLocation: false })).data.recordTimerLocation, false);
  const off = await api('POST', '/timers/start', {
    categoryId: category('GENERAL').id,
    idempotencyKey: key(),
    expectedActiveId: null,
    location: place(9.9, 76.2),
  });
  assert.deepEqual([off.status, off.data.message], [400, 'This company does not record timer locations']);
  const mine = await ok('GET', `/timesheets?date=${today()}&view=day`);
  assert.deepEqual(points(mine.entries.find((entry) => entry.id === stopped.entry.id)), [['STOP', 9.96, 76.24, 20]]);
  // A soft-deleted entry keeps its locations (the database refuses to remove them).
  const entry = await db.timeEntry.findUniqueOrThrow({ where: { id: stopped.entry.id } });
  await ok(
    'POST',
    `/time-entries/${entry.id}/delete`,
    { version: entry.version, idempotencyKey: key() },
    cookies.admin,
  );
  assert.deepEqual(await stored(entry.id), [['STOP', 9.96, 76.24, 20]]);
});
