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
const password = `Bulk-schedule-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users,
  cookies = {},
  client,
  job,
  request,
  visits = {},
  assessment;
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
const localDay = (offset) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + offset * 86_400_000));
const ist = (day, clock) => new Date(`${day}T${clock}:00+05:30`).toISOString();
const tomorrow = localDay(1),
  target = localDay(7),
  later = localDay(9),
  yesterday = localDay(-1);
const bulk = (body, cookie) => api('POST', '/schedule/reschedule-reassign', body, cookie);
const visitAt = (start, end, assignedUserIds) =>
  ok('POST', `/jobs/${job.id}/visits`, { startAt: start, endAt: end, assignedUserIds });
async function state(id, kind = 'visit') {
  const row =
    kind === 'visit'
      ? await db.visit.findUniqueOrThrow({ where: { id }, include: { assignments: true } })
      : await db.requestAssessment.findUniqueOrThrow({ where: { id }, include: { assignments: true } });
  return {
    startAt: row.startAt?.toISOString() ?? null,
    endAt: row.endAt?.toISOString() ?? null,
    anytime: row.anytime,
    team: row.assignments.map((item) => item.userId).sort(),
  };
}
const allDay = (day) => ({
  startAt: ist(day, '00:00'),
  endAt: new Date(new Date(ist(day, '00:00')).getTime() + 86_400_000).toISOString(),
  anytime: true,
});

before(async () => {
  company = await db.company.create({
    data: { name: `Bulk schedule verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({
    data: { name: `Other company ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, passwordHash, active, email: `${name}-${suffix}@example.invalid` },
    });
  users = {
    admin: await user('bs-admin', 'ADMIN'),
    office: await user('bs-office', 'OFFICE'),
    viewer: await user('bs-viewer', 'OFFICE'),
    own: await user('bs-own', 'OFFICE'),
    ana: await user('bs-ana', 'FIELD'),
    ben: await user('bs-ben', 'FIELD'),
    cai: await user('bs-cai', 'FIELD'),
    gone: await user('bs-gone', 'FIELD', company.id, false),
    foreign: await user('bs-foreign', 'ADMIN', other.id),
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
    if (server.exitCode !== null) throw new Error(`Bulk schedule API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Bulk schedule API readiness failed: ${logs}`);
  for (const name of ['admin', 'office', 'viewer', 'own', 'ana', 'foreign']) cookies[name] = await login(users[name]);
  await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { preset: 'VIEWER' });
  await ok('PUT', `/users/${users.own.id}/permissions`, {
    permissions: {
      clients: 'EDIT',
      requests: 'EDIT',
      quotes: 'EDIT',
      jobs: 'EDIT',
      invoices: 'EDIT',
      schedule: 'EDIT_OWN',
      timesheets: 'OWN',
      showPricing: true,
      payments: false,
      jobCosting: false,
      reports: false,
      clientCommunications: false,
      filesAndMedia: false,
    },
  });
  client = await ok('POST', '/clients', {
    name: `Bulk client ${suffix}`,
    email: `bs-client-${suffix}@example.invalid`,
  });
  job = await ok('POST', '/jobs', {
    clientId: client.id,
    title: `Hedges ${suffix}`,
    lineItems: [{ name: 'Visit', quantity: 1, unitPriceCents: 1000 }],
  });
  visits.morning = await visitAt(ist(tomorrow, '10:00'), ist(tomorrow, '11:00'), [users.ana.id]);
  visits.afternoon = await visitAt(ist(tomorrow, '14:00'), ist(tomorrow, '15:30'), [users.ana.id]);
  visits.anytime = await ok('POST', `/jobs/${job.id}/visits`, { date: tomorrow, assignedUserIds: [users.ben.id] });
  visits.waiting = await ok('POST', `/jobs/${job.id}/visits`, { schedule: 'UNSCHEDULED', assignedUserIds: [] });
  visits.done = await ok('POST', `/jobs/${job.id}/visits`, { date: localDay(0), assignedUserIds: [] });
  await ok('PATCH', `/visits/${visits.done.id}`, { status: 'COMPLETED' });
  request = await ok('POST', '/requests', { clientId: client.id, title: `Survey ${suffix}` });
  assessment = await ok('POST', `/requests/${request.id}/assessment`, {
    startAt: ist(tomorrow, '12:00'),
    endAt: ist(tomorrow, '13:00'),
    assignedUserIds: [users.ben.id],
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
test('bulk reschedule and reassign', async (t) => {
  await t.test(
    'chosen visits and assessments move to one day keeping their times; anytime stays anytime, unscheduled becomes anytime',
    async () => {
      await db.visit.update({ where: { id: visits.morning.id }, data: { clientConfirmedAt: new Date() } });
      const result = await bulk(
        {
          visitIds: [visits.morning.id, visits.afternoon.id, visits.anytime.id, visits.waiting.id],
          assessmentIds: [assessment.id],
          date: target,
        },
        cookies.office,
      );
      assert.equal(result.status, 201, JSON.stringify(result.data));
      assert.deepEqual(
        [result.data.visits.length, result.data.assessments, result.data.unchanged],
        [4, [assessment.id], 0],
      );
      assert.deepEqual(await state(visits.morning.id), {
        startAt: ist(target, '10:00'),
        endAt: ist(target, '11:00'),
        anytime: false,
        team: [users.ana.id],
      });
      assert.deepEqual(await state(visits.afternoon.id), {
        startAt: ist(target, '14:00'),
        endAt: ist(target, '15:30'),
        anytime: false,
        team: [users.ana.id],
      });
      assert.deepEqual(await state(visits.anytime.id), { ...allDay(target), team: [users.ben.id] });
      assert.deepEqual(await state(visits.waiting.id), { ...allDay(target), team: [] });
      assert.deepEqual(await state(assessment.id, 'assessment'), {
        startAt: ist(target, '12:00'),
        endAt: ist(target, '13:00'),
        anytime: false,
        team: [users.ben.id],
      });
      assert.equal(
        (await db.visit.findUniqueOrThrow({ where: { id: visits.morning.id } })).clientConfirmedAt,
        null,
        'a confirmation was for the old time',
      );
      const audits = await db.auditLog.findMany({
        where: {
          companyId: company.id,
          action: { in: ['visit.updated', 'assessment.updated', 'schedule.bulk_updated'] },
        },
      });
      const bulkOnes = (action) => audits.filter((row) => row.action === action && row.metadata?.bulk === true).length;
      assert.deepEqual(
        [
          bulkOnes('visit.updated'),
          bulkOnes('assessment.updated'),
          audits.filter((row) => row.action === 'schedule.bulk_updated').length,
        ],
        [4, 1, 1],
        'each change and one summary are recorded',
      );
      const morningAudit = audits.find((row) => row.entityId === visits.morning.id && row.metadata?.bulk);
      assert.deepEqual(
        [
          morningAudit.metadata.from.startAt,
          morningAudit.metadata.to.startAt,
          !!morningAudit.metadata.clientConfirmationCleared,
        ],
        [ist(tomorrow, '10:00'), ist(target, '10:00'), true],
      );
    },
  );

  await t.test(
    'a new team alone keeps the times; the unscheduled list keeps the team; repeating changes nothing more',
    async () => {
      const team = await bulk({
        visitIds: [visits.morning.id, visits.afternoon.id],
        assignedUserIds: [users.cai.id, users.ben.id],
      });
      assert.equal(team.status, 201);
      assert.deepEqual(await state(visits.morning.id), {
        startAt: ist(target, '10:00'),
        endAt: ist(target, '11:00'),
        anytime: false,
        team: [users.ben.id, users.cai.id].sort(),
      });
      assert.deepEqual((await state(visits.afternoon.id)).team, [users.ben.id, users.cai.id].sort());
      const crew = await ok('POST', '/crews', { name: `Crew ${suffix}`, memberIds: [users.ana.id] });
      const both = await bulk({
        assessmentIds: [assessment.id],
        date: later,
        crewIds: [crew.id],
        assignedUserIds: [users.ben.id],
      });
      assert.equal(both.status, 201, JSON.stringify(both.data));
      assert.deepEqual(
        await state(assessment.id, 'assessment'),
        {
          startAt: ist(later, '12:00'),
          endAt: ist(later, '13:00'),
          anytime: false,
          team: [users.ana.id, users.ben.id].sort(),
        },
        'a crew adds its members to the people chosen',
      );
      const away = await bulk({ visitIds: [visits.anytime.id], unschedule: true });
      assert.equal(away.status, 201);
      assert.deepEqual(await state(visits.anytime.id), {
        startAt: null,
        endAt: null,
        anytime: false,
        team: [users.ben.id],
      });
      const again = await bulk({ visitIds: [visits.morning.id, visits.afternoon.id], date: target });
      assert.deepEqual([again.status, again.data.visits, again.data.unchanged], [201, [], 2]);
    },
  );

  await t.test(
    'a conflict with an appointment that stays, or among the chosen ones, refuses the whole change',
    async () => {
      const otherJob = await ok('POST', '/jobs', {
        clientId: client.id,
        title: `Other ${suffix}`,
        lineItems: [{ name: 'Visit', quantity: 1, unitPriceCents: 1000 }],
      });
      const fixed = await ok('POST', `/jobs/${otherJob.id}/visits`, {
        startAt: ist(later, '10:30'),
        endAt: ist(later, '11:30'),
        assignedUserIds: [users.cai.id],
      });
      const beforeMorning = await state(visits.morning.id),
        beforeAfternoon = await state(visits.afternoon.id);
      const refused = await bulk({ visitIds: [visits.afternoon.id, visits.morning.id], date: later });
      assert.equal(refused.status, 409);
      assert.match(refused.data.message, /already scheduled at the new time of the visit “Hedges/);
      assert.equal(refused.data.conflictingVisitId, fixed.id);
      assert.deepEqual(
        [await state(visits.morning.id), await state(visits.afternoon.id)],
        [beforeMorning, beforeAfternoon],
        'nothing moved',
      );
      // The assessment now at 12:00–13:00 on `later` (Ana and Ben) and a visit given 12:30–13:30 would overlap once Ana does both.
      const lunch = await visitAt(ist(target, '12:30'), ist(target, '13:30'), [users.cai.id]);
      const clash = await bulk({
        visitIds: [lunch.id],
        assessmentIds: [assessment.id],
        date: later,
        assignedUserIds: [users.ana.id],
      });
      assert.equal(clash.status, 409);
      assert.match(clash.data.message, /would overlap for the same team member/);
      // Anytime work never conflicts with timed work.
      const anytime = await bulk({ visitIds: [visits.waiting.id], date: later, assignedUserIds: [users.cai.id] });
      assert.equal(anytime.status, 201, JSON.stringify(anytime.data));
    },
  );

  await t.test('only scheduled appointments, today or later, a real change and a real team are accepted', async () => {
    const statuses = await Promise.all([
      bulk({ visitIds: [visits.done.id], date: target }),
      bulk({ visitIds: [visits.morning.id], date: yesterday }),
      bulk({ visitIds: [visits.morning.id], date: target, unschedule: true }),
      bulk({ visitIds: [visits.morning.id] }),
      bulk({ visitIds: [], assessmentIds: [], date: target }),
      bulk({ visitIds: [visits.morning.id, visits.morning.id], date: target }),
      bulk({ visitIds: [randomUUID()], date: target }),
      bulk({ visitIds: [visits.morning.id], assignedUserIds: [] }),
      bulk({ visitIds: [visits.morning.id], assignedUserIds: [users.gone.id] }),
      bulk({ visitIds: [visits.morning.id], assignedUserIds: [users.foreign.id] }),
      bulk({ visitIds: Array.from({ length: 101 }, () => randomUUID()), date: target }),
    ]);
    assert.deepEqual(
      statuses.map((result) => result.status),
      [409, 400, 400, 400, 400, 400, 404, 400, 400, 400, 400],
    );
    assert.match(
      statuses[0].data.message,
      /Only scheduled appointments can be rescheduled or reassigned; the visit “Hedges .*” on \d{4}-\d{2}-\d{2} is completed/,
    );
    assert.equal(statuses[1].data.message, 'Appointments move to today or a later day');
    assert.equal(statuses[7].data.message, 'Choose at least one team member');
  });

  await t.test("everyone's schedule is needed; other companies' appointments are not found", async () => {
    for (const [cookie, status] of [
      [cookies.viewer, 403],
      [cookies.own, 403],
      [cookies.ana, 403],
      [null, 401],
    ])
      assert.equal((await bulk({ visitIds: [visits.morning.id], date: target }, cookie)).status, status);
    assert.equal((await bulk({ visitIds: [visits.morning.id], date: target }, cookies.foreign)).status, 404);
  });
});
