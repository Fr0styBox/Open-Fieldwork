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
const password = `Team-reminder-verification-${randomUUID()}`;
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
const reminders = (id) =>
  db.outboxEvent.findMany({
    where: { companyId: company.id, type: 'team.reminder', payload: { path: ['id'], equals: id } },
    orderBy: { createdAt: 'asc' },
  });
const minutes = (iso, offset) => new Date(new Date(iso).getTime() + offset * 60_000);
let queueDue;
const queue = (now) => queueDue(db, now, company.id);
async function deliver(event, now = new Date()) {
  delivered.length = 0;
  assert.equal(
    await worker.runOnce(new Date(Math.max(now.getTime(), event.availableAt.getTime())), event.id),
    true,
    `deliver ${event.type}`,
  );
  return { message: delivered.at(-1), row: await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } }) };
}

before(async () => {
  company = await db.company.create({
    data: { name: `Team reminder verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, active = true) =>
    db.user.create({
      data: { name, role, active, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  users = {
    admin: await user('tr-admin', 'ADMIN'),
    ana: await user('tr-ana', 'FIELD'),
    ben: await user('tr-ben', 'FIELD'),
    cai: await user('tr-cai', 'FIELD'),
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
    if (server.exitCode !== null) throw new Error(`Team reminder API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Team reminder API readiness failed: ${logs}`);
  cookies.admin = await login(users.admin);
  cookies.ana = await login(users.ana);
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  ({ queueDueTeamReminders: queueDue } = require('../../apps/api/dist/scheduling/team-reminder.js'));
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
  client = await ok('POST', '/clients', {
    name: `Reminder client ${suffix}`,
    email: `tr-client-${suffix}@example.invalid`,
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
test('team reminders before the start', async (t) => {
  await t.test(
    'an assessment and a visit remind their team once, when due, with the client, place, time and a link',
    async () => {
      const request = await ok('POST', '/requests', {
        clientId: client.id,
        propertyId: property.id,
        title: `Garden survey ${suffix}`,
      });
      const start = '2040-06-01T04:30:00.000Z';
      const assessment = await ok('POST', `/requests/${request.id}/assessment`, {
        startAt: start,
        endAt: '2040-06-01T05:30:00.000Z',
        assignedUserIds: [users.ben.id, users.ana.id],
        instructions: 'Ring the bell twice',
        teamReminderMinutes: 60,
      });
      const visit = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: start,
        endAt: '2040-06-01T06:00:00.000Z',
        assignedUserIds: [users.cai.id],
        teamReminderMinutes: 0,
      });
      assert.deepEqual([assessment.teamReminderMinutes, visit.teamReminderMinutes], [60, 0]);
      assert.equal(await queue(minutes(start, -61)), 0, 'not yet due');
      assert.equal(await queue(minutes(start, -60)), 1, 'the assessment is due an hour before');
      assert.equal(await queue(minutes(start, -30)), 0, 'once per start');
      const [event] = await reminders(assessment.id);
      assert.deepEqual(event.payload, { kind: 'ASSESSMENT', id: assessment.id, startAt: start, minutesBefore: 60 });
      const { message, row } = await deliver(event, minutes(start, -60));
      assert.equal(row.status, 'DELIVERED_LOCAL');
      assert.deepEqual(message.to, [users.ana.email, users.ben.email].sort());
      assert.equal(
        message.subject,
        `Reminder: Garden survey ${suffix} (assessment), Friday, 1 June 2040 at 10:00 (Asia/Kolkata)`,
      );
      for (const line of [
        `A reminder that you are assigned to the assessment for Reminder client ${suffix}.`,
        'When: Friday, 1 June 2040 at 10:00 (Asia/Kolkata)',
        'Where: 12 Lake Road, Pune, 411001',
        'Instructions: Ring the bell twice',
        `/requests/${request.id}`,
      ])
        assert.ok(message.text.includes(line), line);
      // "At start" is due at the start.
      assert.equal(await queue(minutes(start, -1)), 0);
      assert.equal(await queue(new Date(start)), 1);
      const visitReminder = await deliver((await reminders(visit.id))[0], new Date(start));
      assert.deepEqual(
        [visitReminder.row.status, visitReminder.message.to, visitReminder.message.subject],
        [
          'DELIVERED_LOCAL',
          [users.cai.email],
          `Reminder: Job #${job.number} Hedges ${suffix} (visit), Friday, 1 June 2040 at 10:00 (Asia/Kolkata)`,
        ],
      );
      assert.ok(visitReminder.message.text.includes(`/jobs/${job.id}`));
      // Two workers at the same moment queue it once (the database refuses the second).
      const both = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: '2040-06-01T08:30:00.000Z',
        endAt: '2040-06-01T09:00:00.000Z',
        assignedUserIds: [users.ana.id],
        teamReminderMinutes: 30,
      });
      const counts = await Promise.all([
        queue(minutes('2040-06-01T08:30:00.000Z', -30)),
        queue(minutes('2040-06-01T08:30:00.000Z', -30)),
        queue(minutes('2040-06-01T08:30:00.000Z', -30)),
      ]);
      assert.equal(
        counts.reduce((sum, count) => sum + count, 0),
        1,
      );
      assert.equal((await reminders(both.id)).length, 1);
    },
  );

  await t.test(
    'a new time gets its own reminder; the one for the old time, a turned-off reminder and late ones are not sent',
    async () => {
      const first = '2040-06-02T04:30:00.000Z',
        second = '2040-06-04T04:30:00.000Z';
      const visit = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: first,
        endAt: '2040-06-02T05:30:00.000Z',
        assignedUserIds: [users.ana.id],
        teamReminderMinutes: 120,
      });
      assert.equal(await queue(minutes(first, -120)), 1);
      await ok('PATCH', `/visits/${visit.id}`, { startAt: second, endAt: '2040-06-04T05:30:00.000Z' });
      const old = await deliver((await reminders(visit.id))[0], minutes(first, -119));
      assert.deepEqual([old.row.status, old.row.lastError, old.message], ['CANCELED', 'RESCHEDULED', undefined]);
      assert.equal(await queue(minutes(second, -121)), 0);
      assert.equal(await queue(minutes(second, -120)), 1);
      const moved = (await reminders(visit.id))[1];
      assert.equal(moved.payload.startAt, second);
      assert.equal((await deliver(moved, minutes(second, -120))).row.status, 'DELIVERED_LOCAL');
      // Turned off after it was queued.
      const off = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: '2040-06-05T04:30:00.000Z',
        endAt: '2040-06-05T05:30:00.000Z',
        assignedUserIds: [users.ana.id],
        teamReminderMinutes: 1440,
      });
      assert.equal(await queue(minutes('2040-06-05T04:30:00.000Z', -1440)), 1);
      assert.equal((await ok('PATCH', `/visits/${off.id}`, { teamReminderMinutes: null })).teamReminderMinutes, null);
      assert.deepEqual(
        (
          await db.auditLog.findFirstOrThrow({
            where: { companyId: company.id, entityId: off.id, action: 'visit.updated' },
          })
        ).metadata.teamReminderMinutes,
        { from: 1440, to: null },
      );
      const turnedOff = await deliver((await reminders(off.id))[0], minutes('2040-06-05T04:30:00.000Z', -1000));
      assert.deepEqual([turnedOff.row.status, turnedOff.row.lastError], ['CANCELED', 'REMINDER_TURNED_OFF']);
      assert.equal(await queue(minutes('2040-06-05T04:30:00.000Z', -10)), 0, 'nothing is queued while it is off');
      // Late: queued within 15 minutes of the start, not after; one that waits past that is cancelled.
      const late = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: '2040-06-05T08:30:00.000Z',
        endAt: '2040-06-05T09:30:00.000Z',
        assignedUserIds: [users.ben.id],
        teamReminderMinutes: 30,
      });
      assert.equal(await queue(minutes('2040-06-05T08:30:00.000Z', 15)), 0, 'more than 15 minutes after the start');
      assert.equal(await queue(minutes('2040-06-05T08:30:00.000Z', 14)), 1);
      const tooLate = await deliver((await reminders(late.id))[0], minutes('2040-06-05T08:30:00.000Z', 15));
      assert.deepEqual([tooLate.row.status, tooLate.row.lastError], ['CANCELED', 'TOO_LATE']);
    },
  );

  await t.test(
    'only scheduled, timed work with a team is reminded; the choices are checked and need everyone’s schedule',
    async () => {
      const at = '2040-06-08T04:30:00.000Z';
      const anytime = await ok('POST', `/jobs/${job.id}/visits`, {
        date: '2040-06-08',
        assignedUserIds: [users.ana.id],
        teamReminderMinutes: 60,
      });
      const later = await ok(
        'POST',
        `/requests/${(await ok('POST', '/requests', { clientId: client.id, title: 'Later' })).id}/assessment`,
        { schedule: 'UNSCHEDULED', assignedUserIds: [users.ana.id], teamReminderMinutes: 60 },
      );
      const nobody = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: at,
        endAt: '2040-06-08T05:30:00.000Z',
        teamReminderMinutes: 30,
      });
      const cancelled = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: '2040-06-08T06:30:00.000Z',
        endAt: '2040-06-08T07:30:00.000Z',
        assignedUserIds: [users.ben.id],
        teamReminderMinutes: 120,
      });
      const removed = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: '2040-06-08T08:30:00.000Z',
        endAt: '2040-06-08T09:30:00.000Z',
        assignedUserIds: [users.cai.id],
        teamReminderMinutes: 300,
      });
      assert.equal(await queue(minutes(at, -24 * 60)), 0, 'anytime and unscheduled work is never due');
      assert.equal(await queue(new Date(at)), 3);
      assert.deepEqual([(await reminders(anytime.id)).length, (await reminders(later.id)).length], [0, 0]);
      const noTeam = await deliver((await reminders(nobody.id))[0], new Date(at));
      await ok('PATCH', `/visits/${cancelled.id}`, { status: 'CANCELLED' });
      const closed = await deliver((await reminders(cancelled.id))[0], new Date(at));
      await ok('DELETE', `/visits/${removed.id}`, {});
      const gone = await deliver((await reminders(removed.id))[0], new Date(at));
      assert.deepEqual(
        [noTeam.row.lastError, closed.row.lastError, gone.row.lastError],
        ['NO_TEAM', 'APPOINTMENT_CLOSED', 'APPOINTMENT_REMOVED'],
      );
      assert.deepEqual(
        [noTeam, closed, gone].map((result) => [result.row.status, result.message]),
        [
          ['CANCELED', undefined],
          ['CANCELED', undefined],
          ['CANCELED', undefined],
        ],
      );
      // Choices and permissions.
      const refused = await api('POST', `/jobs/${job.id}/visits`, {
        startAt: '2040-06-09T04:30:00.000Z',
        endAt: '2040-06-09T05:30:00.000Z',
        teamReminderMinutes: 45,
      });
      assert.equal(refused.status, 400);
      assert.match(
        JSON.stringify(refused.data),
        /Choose a team reminder at the start or 30 minutes, 1, 2, 5 or 24 hours before/,
      );
      const request = await ok('POST', '/requests', { clientId: client.id, title: 'Checked' });
      assert.equal(
        (
          await api('POST', `/requests/${request.id}/assessment`, {
            schedule: 'UNSCHEDULED',
            teamReminderMinutes: 2880,
          })
        ).status,
        400,
      );
      const own = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: '2040-06-10T04:30:00.000Z',
        endAt: '2040-06-10T05:30:00.000Z',
        assignedUserIds: [users.ana.id],
      });
      assert.equal(
        (await api('PATCH', `/visits/${own.id}`, { teamReminderMinutes: 30 }, cookies.ana)).status,
        403,
        'field users only start or complete',
      );
      const assessment = await ok(
        'POST',
        `/requests/${(await ok('POST', '/requests', { clientId: client.id, title: 'Field' })).id}/assessment`,
        { startAt: '2040-06-10T08:30:00.000Z', endAt: '2040-06-10T09:30:00.000Z', assignedUserIds: [users.ana.id] },
      );
      assert.equal(assessment.teamReminderMinutes, null);
      assert.equal(
        (
          await api(
            'PATCH',
            `/assessments/${assessment.id}`,
            { status: 'IN_PROGRESS', teamReminderMinutes: 30 },
            cookies.ana,
          )
        ).status,
        403,
      );
      assert.equal(
        (await ok('PATCH', `/assessments/${assessment.id}`, { teamReminderMinutes: 300 })).teamReminderMinutes,
        300,
      );
      const audit = await db.auditLog.findMany({
        where: {
          companyId: company.id,
          entityId: { in: [own.id, assessment.id] },
          action: { in: ['visit.updated', 'assessment.updated'] },
        },
      });
      assert.equal(audit.length, 1, 'the refused field edit changed nothing; the office edit is audited');
      assert.deepEqual(
        audit[0].metadata.changes.find((change) => change.field === 'teamReminder'),
        { field: 'teamReminder', before: null, after: '5 hours before' },
      );
    },
  );
});
