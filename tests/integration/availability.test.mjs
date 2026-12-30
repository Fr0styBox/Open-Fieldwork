import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Free times by working hours, other work, duration and drive
// time, and whether a chosen time fits each person. Drive times come from MAPS_MODE=fake (straight line × 1.3 at 40 km/h),
// so nothing reaches Google. Monday 5 March 2046, Asia/Dubai.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Availability-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
const at = (clock) => `2046-03-05T${clock}:00+04:00`,
  iso = (clock) => new Date(at(clock)).toISOString();
const week = {
  mon: { open: '08:00', close: '17:00' },
  tue: { open: '08:00', close: '17:00' },
  wed: { open: '08:00', close: '17:00' },
  thu: { open: '08:00', close: '17:00' },
  fri: null,
  sat: null,
  sun: null,
};
let server,
  logs = '',
  company,
  other,
  users = {},
  cookies = {},
  places = {},
  busyVisit;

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
    if (server.exitCode !== null) throw new Error(`Availability API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Availability API readiness failed: ${logs}`);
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
const local = (value) =>
  new Date(value).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit' });
const find = (body, cookie) =>
  api('POST', '/schedule/find-a-time', { from: '2046-03-05', minutes: 60, ...body }, cookie);
const slotAt = (answer, clock) => answer.days[0].slots.find((slot) => local(slot.startAt) === clock);

before(async () => {
  company = await db.company.create({
    data: {
      name: `Availability verification ${suffix}`,
      currency: 'AED',
      timeZone: 'Asia/Dubai',
      country: 'AE',
      businessHours: week,
    },
  });
  other = await db.company.create({
    data: { name: `Other availability company ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const user = async (name, role, data = {}, companyId = company.id) =>
    db.user.create({
      data: {
        name,
        role,
        companyId,
        active: true,
        passwordHash: await hashPassword(password),
        email: `availability-${name.toLowerCase()}-${suffix}@example.invalid`,
        ...data,
      },
    });
  users = {
    admin: await user('Admin', 'ADMIN'),
    viewer: await user('Viewer', 'OFFICE'),
    omar: await user('Omar', 'FIELD'),
    asha: await user('Asha', 'FIELD', { bookingHours: { ...week, mon: { open: '10:00', close: '14:00' } } }),
    outsider: await user('Outsider', 'ADMIN', {}, other.id),
  };
  await start({ MAPS_MODE: 'off' });
  await ok('PUT', `/users/${users.viewer.id}/permissions`, {
    permissions: (await ok('GET', `/users/${users.viewer.id}/permissions`)).presets.VIEWER,
  });
  const client = await ok('POST', '/clients', { firstName: 'Hind', lastName: `Availability ${suffix}` });
  const property = async (name, pin) => {
    const row = await ok('POST', `/clients/${client.id}/properties`, {
      name,
      address: `${name} ${suffix}`,
      city: 'Dubai',
    });
    if (pin) await ok('PUT', `/properties/${row.id}/location`, pin);
    return row;
  };
  // The target, a place about 22 km north (a drive of about 43 minutes in the fake), and one without a pin.
  places = {
    target: await property('Target villa', { latitude: 25.1, longitude: 55.2 }),
    far: await property('Far villa', { latitude: 25.3, longitude: 55.2 }),
    bare: await property('Unpinned villa'),
  };
  const job = await ok('POST', '/jobs', {
    clientId: client.id,
    propertyId: places.far.id,
    title: 'Far hedges',
    lineItems: [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 4500 }],
  });
  busyVisit = await ok('POST', `/jobs/${job.id}/visits`, {
    startAt: iso('09:00'),
    endAt: iso('10:00'),
    assignedUserIds: [users.omar.id],
  });
  // The administrator's early visit is at the target itself, so their later times have a drive of nothing: the best.
  const near = await ok('POST', '/jobs', {
    clientId: client.id,
    propertyId: places.target.id,
    title: 'Target lawn',
    lineItems: [{ name: 'Mowing', quantity: 1, unitPriceCents: 3000 }],
  });
  await ok('POST', `/jobs/${near.id}/visits`, {
    startAt: iso('08:00'),
    endAt: iso('09:00'),
    assignedUserIds: [users.admin.id],
  });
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

test('with maps off, free times follow working hours and other work, without drive time', async () => {
  const answer = (await find({ propertyId: places.target.id })).data;
  assert.equal(answer.driveTimes, 'OFF');
  assert.equal(answer.timeZone, 'Asia/Dubai');
  const members = Object.fromEntries(
    answer.days[0].members.map((row) => [row.name, row.hours && [local(row.hours.startAt), local(row.hours.endAt)]]),
  );
  assert.deepEqual(
    [members.Asha, members.Omar, members.Admin],
    [
      ['10:00', '14:00'],
      ['08:00', '17:00'],
      ['08:00', '17:00'],
    ],
    'her own hours, the business hours for the others',
  );
  const who = (clock) =>
    slotAt(answer, clock)
      ?.members.map((row) => row.name)
      .sort() ?? [];
  assert.ok(!who('09:00').includes('Omar') && !who('08:30').includes('Omar'), 'Omar is busy from nine to ten');
  assert.ok(who('10:00').includes('Omar'), 'right after, when drive time is not known');
  assert.ok(
    !who('09:30').includes('Asha') &&
      who('10:00').includes('Asha') &&
      who('13:00').includes('Asha') &&
      !who('13:30').includes('Asha'),
    'Asha from ten, ending by two',
  );
  assert.equal(slotAt(answer, '16:30'), undefined, 'a 60-minute appointment must end by five');
  // Choosing people narrows the times to those they share.
  const both = (await find({ userIds: [users.omar.id, users.asha.id] })).data;
  assert.deepEqual(
    both.days[0].slots.map((slot) => local(slot.startAt)),
    ['10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '13:00'],
  );
  assert.ok(both.days[0].slots.every((slot) => slot.members.length === 2));
});

test("only people who edit everyone's schedule may ask, and the input is checked", async () => {
  for (const name of ['viewer', 'omar']) assert.equal((await find({}, cookies[name])).status, 403, name);
  for (const body of [
    { minutes: 10 },
    { minutes: 721 },
    { from: '2046-02-30' },
    { days: 8 },
    { step: 20 },
    { userIds: [users.omar.id, users.omar.id] },
    { extra: true },
  ])
    assert.equal((await find(body)).status, 400, JSON.stringify(body));
  assert.equal((await find({ userIds: [users.outsider.id] })).status, 400, "another company's person");
  assert.equal(
    (await find({ propertyId: places.target.id }, cookies.outsider)).status,
    404,
    "another company's property",
  );
  assert.equal(
    (
      await api('POST', '/schedule/feasibility', {
        startAt: iso('10:00'),
        endAt: iso('09:00'),
        userIds: [users.omar.id],
      })
    ).status,
    400,
    'ends before it starts',
  );
  assert.equal(
    (await api('POST', '/schedule/feasibility', { startAt: iso('10:00'), endAt: iso('11:00'), userIds: [] })).status,
    400,
    'someone to check',
  );
});

test('with drive time, a time that cannot fit the drive from the previous appointment is left out or flagged unfeasible', async () => {
  await stop();
  await start({ MAPS_MODE: 'fake' });
  const answer = (await find({ propertyId: places.target.id })).data;
  assert.equal(answer.driveTimes, 'ON');
  const omarAt = (clock) => slotAt(answer, clock)?.members.find((row) => row.name === 'Omar');
  assert.equal(omarAt('10:00'), undefined, 'no time to drive from Far hedges');
  assert.equal(omarAt('10:30'), undefined, '30 minutes is not enough for about 43');
  const eleven = omarAt('11:00');
  assert.ok(eleven, 'an hour is enough');
  assert.equal(eleven.previous.title, 'Far hedges');
  assert.equal(eleven.previous.gapSeconds, 3600);
  assert.ok(eleven.previous.seconds > 2400 && eleven.previous.seconds < 2800, `${eleven.previous.seconds}`);
  assert.equal(eleven.driveSeconds, eleven.previous.seconds);
  assert.equal(eleven.next, null, 'nothing after; no drive home is counted');
  const ashaTen = slotAt(answer, '10:00').members.find((row) => row.name === 'Asha');
  assert.deepEqual(
    [ashaTen.driveSeconds, ashaTen.previous, ashaTen.next],
    [null, null, null],
    'Asha has no other appointments',
  );
  const marked = answer.days[0].slots.flatMap((slot) => slot.members.filter((row) => row.best));
  assert.ok(
    marked.length &&
      marked.every(
        (row) =>
          row.driveSeconds ===
          Math.min(
            ...answer.days[0].slots
              .flatMap((slot) => slot.members.map((item) => item.driveSeconds))
              .filter((value) => value !== null),
          ),
      ),
    'the shortest drive is marked best',
  );
  // Omar alone: every drive is the same (from Far hedges), so none is singled out.
  const alone = (await find({ propertyId: places.target.id, userIds: [users.omar.id] })).data;
  assert.ok(alone.days[0].slots.length && alone.days[0].slots.every((slot) => slot.members.every((row) => !row.best)));
  const audit = await db.auditLog.findFirstOrThrow({
    where: { companyId: company.id, action: 'maps.drive_times' },
    orderBy: { createdAt: 'desc' },
  });
  assert.deepEqual(
    [audit.actorId, audit.entityId, audit.metadata],
    [users.admin.id, places.target.id, { provider: 'fake', places: 1, elements: 2 }],
  );
  // Without a property, or with one without a pin, there is no drive time to work out.
  assert.equal((await find({})).data.driveTimes, 'NO_PROPERTY');
  const bare = (await find({ propertyId: places.bare.id })).data;
  assert.equal(bare.driveTimes, 'NO_PIN');
  assert.ok(
    slotAt(bare, '10:00').members.some((row) => row.name === 'Omar'),
    'only the clock counts then',
  );
});

test('a chosen time is available, unavailable or unfeasible for each person', async () => {
  const check = async (from, to, ids, extra = {}) =>
    (
      await ok('POST', '/schedule/feasibility', {
        startAt: iso(from),
        endAt: iso(to),
        userIds: ids,
        propertyId: places.target.id,
        ...extra,
      })
    ).members;
  const pair = await check('10:15', '11:00', [users.omar.id, users.asha.id]);
  assert.deepEqual(
    pair.map((row) => row.name),
    ['Asha', 'Omar'],
    'in name order',
  );
  const [asha, omar] = pair;
  assert.deepEqual(
    [omar.name, omar.status, omar.reason, omar.previous.title, omar.previous.gapSeconds],
    ['Omar', 'UNFEASIBLE', 'DRIVE_FROM', 'Far hedges', 900],
  );
  assert.deepEqual([asha.name, asha.status, asha.driveSeconds], ['Asha', 'AVAILABLE', null]);
  const [busy] = await check('09:30', '10:30', [users.omar.id]);
  assert.deepEqual(
    [busy.status, busy.reason, busy.conflict],
    ['UNAVAILABLE', 'CONFLICT', { id: busyVisit.id, title: 'Far hedges' }],
  );
  const [early] = await check('09:00', '10:00', [users.asha.id]);
  assert.deepEqual([early.status, early.reason], ['UNAVAILABLE', 'OUTSIDE_HOURS']);
  // Moving the busy visit itself is not a conflict with itself.
  const [self] = await check('09:30', '10:30', [users.omar.id], { exceptVisitId: busyVisit.id });
  assert.equal(self.status, 'AVAILABLE');
  // The other direction: the drive to the next appointment.
  const [before] = await check('08:00', '08:45', [users.omar.id]);
  assert.deepEqual(
    [before.status, before.reason, before.next.title, before.next.gapSeconds],
    ['UNFEASIBLE', 'DRIVE_TO', 'Far hedges', 900],
  );
});

test('a timed event keeps everyone busy', async () => {
  await ok('POST', '/schedule-events', {
    title: `Safety meeting ${suffix}`,
    startAt: iso('12:00'),
    endAt: iso('13:00'),
  });
  const answer = (await find({})).data;
  assert.equal(slotAt(answer, '12:00'), undefined);
  assert.equal(slotAt(answer, '11:30'), undefined, 'an hour from 11:30 would run into it');
  assert.ok(slotAt(answer, '13:00'));
  const [omar] = (
    await ok('POST', '/schedule/feasibility', { startAt: iso('12:15'), endAt: iso('12:45'), userIds: [users.omar.id] })
  ).members;
  assert.deepEqual(
    [omar.status, omar.reason, omar.conflict.title],
    ['UNAVAILABLE', 'CONFLICT', `Safety meeting ${suffix}`],
  );
});
