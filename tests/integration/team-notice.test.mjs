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
const password = `Team-notice-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
const delivered = [];
let server,
  logs = '',
  company,
  users,
  cookies = {},
  client,
  property,
  job,
  worker;
async function api(method, path, body, cookie = cookies.admin) {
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
const notices = (id) =>
  db.outboxEvent.findMany({
    where: { companyId: company.id, type: 'team.assignment_notice', payload: { path: ['id'], equals: id } },
    orderBy: { createdAt: 'asc' },
  });
async function deliver(event) {
  delivered.length = 0;
  assert.equal(
    await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), event.id),
    true,
    `deliver ${event.type}`,
  );
  return { message: delivered.at(-1), row: await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } }) };
}

before(async () => {
  company = await db.company.create({
    data: { name: `Team notice verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, active = true) =>
    db.user.create({
      data: { name, role, active, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  users = {
    admin: await user('tn-admin', 'ADMIN'),
    ana: await user('tn-ana', 'FIELD'),
    ben: await user('tn-ben', 'FIELD'),
    cai: await user('tn-cai', 'FIELD'),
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
    if (server.exitCode !== null) throw new Error(`Team notice API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Team notice API readiness failed: ${logs}`);
  cookies.admin = await login(users.admin);
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
  client = await ok('POST', '/clients', {
    name: `Notice client ${suffix}`,
    email: `tn-client-${suffix}@example.invalid`,
  });
  property = await ok('POST', `/clients/${client.id}/properties`, {
    name: 'Home',
    address: '12 Lake Road',
    city: 'Pune',
    postalCode: '411001',
  });
  job = await ok('POST', '/jobs', {
    clientId: client.id,
    propertyId: property.id,
    title: `Hedges ${suffix}`,
    lineItems: [{ name: 'Visit', quantity: 1, unitPriceCents: 1000 }],
  });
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

// Docs/features/visit-scheduling.md.
test('emailing the team when assigned (team notice)', async (t) => {
  await t.test(
    'an assessment saved with the option emails its team the client, place, time, instructions and a link',
    async () => {
      const request = await ok('POST', '/requests', {
        clientId: client.id,
        propertyId: property.id,
        title: `Garden survey ${suffix}`,
      });
      const assessment = await ok('POST', `/requests/${request.id}/assessment`, {
        startAt: '2040-03-05T04:30:00.000Z',
        endAt: '2040-03-05T05:30:00.000Z',
        assignedUserIds: [users.ben.id, users.ana.id],
        instructions: 'Ring the bell twice',
        notifyTeam: true,
      });
      const [event] = await notices(assessment.id);
      assert.deepEqual(event.payload, {
        kind: 'ASSESSMENT',
        id: assessment.id,
        userIds: [users.ana.id, users.ben.id].sort(),
      });
      const { message, row } = await deliver(event);
      assert.equal(row.status, 'DELIVERED_LOCAL');
      assert.deepEqual(message.to, [users.ana.email, users.ben.email].sort());
      assert.equal(
        message.subject,
        `New assessment: Garden survey ${suffix}, Monday, 5 March 2040 at 10:00 (Asia/Kolkata)`,
      );
      for (const line of [
        `You have been assigned to the assessment for Notice client ${suffix}.`,
        'Where: 12 Lake Road, Pune, 411001',
        'Instructions: Ring the bell twice',
        `/requests/${request.id}`,
      ])
        assert.ok(message.text.includes(line), line);
      // Without the option, or without a date, nobody is emailed.
      const quiet = await ok(
        'POST',
        `/requests/${(await ok('POST', '/requests', { clientId: client.id, title: 'Quiet' })).id}/assessment`,
        { startAt: '2040-03-06T04:30:00.000Z', endAt: '2040-03-06T05:30:00.000Z', assignedUserIds: [users.ana.id] },
      );
      const later = await ok(
        'POST',
        `/requests/${(await ok('POST', '/requests', { clientId: client.id, title: 'Later' })).id}/assessment`,
        { schedule: 'UNSCHEDULED', assignedUserIds: [users.ana.id], notifyTeam: true },
      );
      assert.deepEqual([(await notices(quiet.id)).length, (await notices(later.id)).length], [0, 0]);
      // A later edit tells only the person it adds.
      await ok('PATCH', `/assessments/${assessment.id}`, {
        assignedUserIds: [users.ana.id, users.ben.id, users.cai.id],
        notifyTeam: true,
      });
      const added = (await notices(assessment.id))[1];
      assert.deepEqual(added.payload.userIds, [users.cai.id]);
      assert.deepEqual((await deliver(added)).message.to, [users.cai.email]);
    },
  );

  await t.test(
    'visits: new visits and added people are emailed, crews included; time-only edits and unchanged teams are not',
    async () => {
      const crew = await ok('POST', '/crews', { name: `Crew ${suffix}`, memberIds: [users.cai.id] });
      const visit = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: '2040-04-01T04:30:00.000Z',
        endAt: '2040-04-01T06:00:00.000Z',
        assignedUserIds: [users.ana.id],
        crewIds: [crew.id],
        notifyTeam: true,
      });
      const [event] = await notices(visit.id);
      assert.deepEqual(event.payload.userIds, [users.ana.id, users.cai.id].sort());
      const { message } = await deliver(event);
      assert.equal(
        message.subject,
        `New visit: Job #${job.number} Hedges ${suffix}, Sunday, 1 April 2040 at 10:00 (Asia/Kolkata)`,
      );
      assert.ok(message.text.includes(`/jobs/${job.id}`));
      await ok('PATCH', `/visits/${visit.id}`, {
        startAt: '2040-04-02T04:30:00.000Z',
        endAt: '2040-04-02T06:00:00.000Z',
        notifyTeam: true,
      });
      await ok('PATCH', `/visits/${visit.id}`, { assignedUserIds: [users.ana.id, users.cai.id], notifyTeam: true });
      assert.equal((await notices(visit.id)).length, 1, 'no new people, no email');
      await ok('PATCH', `/visits/${visit.id}`, { assignedUserIds: [users.ben.id], notifyTeam: true });
      assert.deepEqual((await notices(visit.id))[1].payload.userIds, [users.ben.id]);
      const anytime = await ok('POST', `/jobs/${job.id}/visits`, {
        date: '2040-04-05',
        assignedUserIds: [users.ana.id],
        notifyTeam: true,
      });
      assert.match(
        (await deliver((await notices(anytime.id))[0])).message.subject,
        /Thursday, 5 April 2040, any time that day \(Asia\/Kolkata\)$/,
      );
    },
  );

  await t.test(
    'the email checks again when it goes: a cancelled appointment or someone no longer assigned is not emailed',
    async () => {
      const visit = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: '2040-05-01T04:30:00.000Z',
        endAt: '2040-05-01T05:30:00.000Z',
        assignedUserIds: [users.ana.id],
        notifyTeam: true,
      });
      await ok('PATCH', `/visits/${visit.id}`, { status: 'CANCELLED' });
      const cancelled = await deliver((await notices(visit.id))[0]);
      assert.deepEqual(
        [cancelled.row.status, cancelled.row.lastError, cancelled.message],
        ['NEEDS_CONFIGURATION', 'APPOINTMENT_NOT_SCHEDULED', undefined],
      );
      const moved = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: '2040-05-02T04:30:00.000Z',
        endAt: '2040-05-02T05:30:00.000Z',
        assignedUserIds: [users.ana.id],
        notifyTeam: true,
      });
      await ok('PATCH', `/visits/${moved.id}`, { assignedUserIds: [users.ben.id] });
      const reassigned = await deliver((await notices(moved.id))[0]);
      assert.deepEqual(
        [reassigned.row.status, reassigned.row.lastError],
        ['NEEDS_CONFIGURATION', 'TEAM_NOTICE_RECIPIENT_MISSING'],
      );
      assert.equal(
        (await api('POST', `/jobs/${job.id}/visits`, { date: '2040-05-03', notifyTeam: 'yes' })).status,
        400,
      );
    },
  );
});
