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
const password = `Request-status-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie,
  users,
  client,
  other,
  home,
  shop,
  otherProperty;
async function api(method, path, body, cookie = adminCookie) {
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
async function ok(method, path, body, cookie = adminCookie) {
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
// Dates in the company time zone (Asia/Kolkata, UTC+05:30 all year).
const localDate = (instant) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
const shift = (date, days) => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const at = (date, time) => new Date(`${date}T${time}:00+05:30`).toISOString();
const today = localDate(new Date());
const newRequest = (title, extra = {}) =>
  ok('POST', '/requests', { clientId: client.id, title: `${title} ${suffix}`, ...extra });
const assess = (request, body) => ok('POST', `/requests/${request.id}/assessment`, body);
const shown = async (request) => (await ok('GET', `/requests/${request.id}`)).displayStatus;

before(async () => {
  company = await db.company.create({
    data: { name: `Request status verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field] = await Promise.all([
    user('rs-admin', 'ADMIN'),
    user('rs-office', 'OFFICE'),
    user('rs-field', 'FIELD'),
  ]);
  users = { admin, office, field };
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
    if (server.exitCode !== null) throw new Error(`Request status API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Request status API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie] = await Promise.all([admin, office, field].map(login));
  client = await ok('POST', '/clients', {
    name: `Request status client ${suffix}`,
    email: `rs-${suffix}@example.invalid`,
  });
  other = await ok('POST', '/clients', {
    name: `Request status other ${suffix}`,
    email: `rs-other-${suffix}@example.invalid`,
  });
  home = await ok('POST', `/clients/${client.id}/properties`, { name: 'Home', address: '4 Synthetic Road' });
  shop = await ok('POST', `/clients/${client.id}/properties`, { name: 'Shop', address: '5 Synthetic Road' });
  otherProperty = await ok('POST', `/clients/${other.id}/properties`, {
    name: 'Elsewhere',
    address: '6 Synthetic Road',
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

test('request statuses and assessment scheduling', async (t) => {
  const requests = {};
  await t.test('each request shows its derived status, and list filters agree', async () => {
    requests.fresh = await newRequest('New');
    requests.later = await newRequest('Unscheduled', { propertyId: home.id });
    await assess(requests.later, { schedule: 'UNSCHEDULED', instructions: 'Bring the ladder' });
    requests.today = await newRequest('Today');
    await assess(requests.today, { date: today });
    requests.upcoming = await newRequest('Upcoming');
    await assess(requests.upcoming, {
      startAt: at(shift(today, 1), '10:00'),
      endAt: at(shift(today, 1), '11:00'),
      assignedUserIds: [users.field.id],
    });
    requests.late = await newRequest('Overdue timed');
    await assess(requests.late, { startAt: at(shift(today, -2), '10:00'), endAt: at(shift(today, -2), '11:00') });
    requests.lateDay = await newRequest('Overdue anytime');
    await assess(requests.lateDay, { date: shift(today, -1) });
    requests.assessed = await newRequest('Assessed');
    const done = await assess(requests.assessed, {
      startAt: at(shift(today, -3), '09:00'),
      endAt: at(shift(today, -3), '10:00'),
    });
    await ok('PATCH', `/assessments/${done.id}`, { status: 'COMPLETED' });
    requests.converted = await newRequest('Converted');
    await ok('POST', `/requests/${requests.converted.id}/convert`, { target: 'quote' });
    requests.archived = await newRequest('Archived');
    await ok('PATCH', `/requests/${requests.archived.id}`, { action: 'archive' });
    requests.cancelled = await newRequest('Cancelled assessment');
    const cancelled = await assess(requests.cancelled, { date: shift(today, 2) });
    await ok('PATCH', `/assessments/${cancelled.id}`, { status: 'CANCELLED' });
    const expected = {
      fresh: 'NEW',
      later: 'UNSCHEDULED',
      today: 'TODAY',
      upcoming: 'UPCOMING',
      late: 'OVERDUE',
      lateDay: 'OVERDUE',
      assessed: 'ASSESSMENT_COMPLETED',
      converted: 'CONVERTED',
      archived: 'ARCHIVED',
      cancelled: 'NEW',
    };
    for (const [key, status] of Object.entries(expected)) assert.equal(await shown(requests[key]), status, key);
    const ours = new Set(Object.values(requests).map((request) => request.id));
    for (const status of new Set(Object.values(expected))) {
      const listed = (await ok('GET', `/requests?status=${status}`)).filter((row) => ours.has(row.id));
      assert.ok(
        listed.every((row) => row.displayStatus === status),
        status,
      );
      assert.deepEqual(
        listed.map((row) => row.id).sort(),
        Object.keys(expected)
          .filter((key) => expected[key] === status)
          .map((key) => requests[key].id)
          .sort(),
        status,
      );
    }
    assert.equal((await api('GET', '/requests?status=PENDING')).status, 400);
    const profile = await ok('GET', `/clients/${client.id}`);
    assert.equal(profile.requests.find((row) => row.id === requests.late.id).displayStatus, 'OVERDUE');
    const history = await ok('GET', `/properties/${home.id}`);
    assert.equal(history.requests.find((row) => row.id === requests.later.id).displayStatus, 'UNSCHEDULED');
    assert.equal(history.assessments.find((row) => row.requestId === requests.later.id).startAt, null);
  });

  await t.test(
    'assessments are timed, anytime or unscheduled; only dated ones start, complete or get reminders',
    async () => {
      const assessment = (await ok('GET', `/requests/${requests.later.id}`)).assessment;
      assert.deepEqual(
        [assessment.startAt, assessment.endAt, assessment.anytime, assessment.instructions],
        [null, null, false, 'Bring the ladder'],
      );
      for (const status of ['IN_PROGRESS', 'COMPLETED']) {
        const refused = await api('PATCH', `/assessments/${assessment.id}`, { status });
        assert.equal(refused.status, 409);
        assert.match(refused.data.message, /Schedule this assessment before starting or completing it/);
      }
      assert.match(
        (await api('GET', `/assessments/${assessment.id}/reminders`)).data.message,
        /Schedule this assessment to plan its reminders/,
      );
      assert.ok((await ok('GET', '/assessments?unscheduled=true')).some((row) => row.id === assessment.id));
      assert.equal(
        (await api('GET', `/assessments?unscheduled=true&from=${encodeURIComponent(at(today, '00:00'))}`)).status,
        400,
      );
      assert.equal(
        (
          await api('POST', `/requests/${requests.fresh.id}/assessment`, {
            schedule: 'TIMED',
            startAt: at(today, '10:00'),
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await api('POST', `/requests/${requests.fresh.id}/assessment`, {
            date: today,
            startAt: at(today, '10:00'),
            endAt: at(today, '11:00'),
          })
        ).status,
        400,
      );
      // An anytime date: the assessment spans the local day and does not block the field user's timed assessment that day.
      const scheduled = await ok('PATCH', `/assessments/${assessment.id}`, {
        schedule: 'ANYTIME',
        date: shift(today, 1),
        assignedUserIds: [users.field.id],
      });
      assert.deepEqual(
        [scheduled.anytime, scheduled.startAt, scheduled.endAt],
        [true, at(shift(today, 1), '00:00').replace('.000Z', '.000Z'), at(shift(today, 2), '00:00')],
      );
      assert.equal(await shown(requests.later), 'UPCOMING');
      assert.ok(!(await ok('GET', '/assessments?unscheduled=true')).some((row) => row.id === assessment.id));
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'assessment.updated', entityId: assessment.id },
        orderBy: { createdAt: 'desc' },
      });
      assert.deepEqual(
        [audit.metadata.scheduleBefore, audit.metadata.scheduleAfter],
        [null, { anytime: shift(today, 1) }],
      );
      // Timed assessments still conflict with each other.
      const clash = await newRequest('Clash');
      const conflict = await api('POST', `/requests/${clash.id}/assessment`, {
        startAt: at(shift(today, 1), '10:30'),
        endAt: at(shift(today, 1), '11:30'),
        assignedUserIds: [users.field.id],
      });
      assert.equal(conflict.status, 409);
      assert.match(conflict.data.message, /already has an assessment|assessment at this time/);
      // Instructions are schedule editing: office staff change them, field users cannot.
      assert.equal(
        (await api('PATCH', `/assessments/${assessment.id}`, { instructions: 'Gate code 1234' }, fieldCookie)).status,
        403,
      );
      assert.equal(
        (await ok('PATCH', `/assessments/${assessment.id}`, { instructions: null }, officeCookie)).instructions,
        null,
      );
      // A started assessment keeps its date.
      await ok('PATCH', `/assessments/${assessment.id}`, { status: 'IN_PROGRESS' }, fieldCookie);
      const unschedule = await api('PATCH', `/assessments/${assessment.id}`, { schedule: 'UNSCHEDULED' });
      assert.equal(unschedule.status, 409);
      assert.match(unschedule.data.message, /in progress cannot be unscheduled/);
    },
  );

  await t.test("a request keeps its client and moves only between that client's properties", async () => {
    const moved = await api('PATCH', `/requests/${requests.fresh.id}`, {
      clientId: other.id,
      propertyId: otherProperty.id,
    });
    assert.equal(moved.status, 409);
    assert.match(moved.data.message, /keeps its client/);
    assert.equal(
      (await ok('PATCH', `/requests/${requests.fresh.id}`, { clientId: client.id, title: `Renamed ${suffix}` })).title,
      `Renamed ${suffix}`,
    );
    assert.equal((await ok('PATCH', `/requests/${requests.fresh.id}`, { propertyId: shop.id })).propertyId, shop.id);
    assert.ok(
      (await api('PATCH', `/requests/${requests.fresh.id}`, { propertyId: otherProperty.id })).status >= 400,
      "another client's property is refused",
    );
    await assert.rejects(
      db.serviceRequest.update({ where: { id: requests.fresh.id }, data: { clientId: other.id, propertyId: null } }),
      /ServiceRequest_client_check/,
    );
    const kept = await db.serviceRequest.findUniqueOrThrow({ where: { id: requests.fresh.id } });
    assert.deepEqual([kept.clientId, kept.propertyId], [client.id, shop.id]);
  });

  await t.test(
    'stored statuses move only along the allowed transitions, and the database refuses the rest',
    async () => {
      assert.equal((await api('PATCH', `/requests/${requests.converted.id}`, { title: 'Late edit' })).status, 409);
      assert.equal((await api('PATCH', `/requests/${requests.converted.id}`, { action: 'archive' })).status, 409);
      assert.equal((await api('POST', `/requests/${requests.archived.id}/convert`, { target: 'job' })).status, 409);
      assert.equal((await api('POST', `/requests/${requests.archived.id}/assessment`, { date: today })).status, 409);
      const quote = (await ok('GET', `/requests/${requests.converted.id}`)).convertedQuoteId;
      assert.equal(
        (await ok('POST', `/requests/${requests.converted.id}/convert`, { target: 'quote' })).id,
        quote,
        'converting again returns the same quote',
      );
      // Cancelling returns a request to new; rescheduling the cancelled assessment brings it back.
      const cancelled = (await ok('GET', `/requests/${requests.cancelled.id}`)).assessment;
      await ok('PATCH', `/assessments/${cancelled.id}`, { status: 'SCHEDULED', date: shift(today, 3) });
      assert.deepEqual(
        [
          (await db.serviceRequest.findUniqueOrThrow({ where: { id: requests.cancelled.id } })).status,
          await shown(requests.cancelled),
        ],
        ['ASSESSMENT', 'UPCOMING'],
      );
      await assert.rejects(
        db.serviceRequest.update({
          where: { id: requests.converted.id },
          data: { status: 'NEW', convertedQuoteId: null },
        }),
        /ServiceRequest_status_transition_check/,
      );
      await assert.rejects(
        db.serviceRequest.update({ where: { id: requests.assessed.id }, data: { status: 'ASSESSMENT' } }),
        /ServiceRequest_status_transition_check/,
      );
      await assert.rejects(
        db.serviceRequest.create({
          data: { companyId: company.id, clientId: client.id, title: 'Born converted', status: 'ARCHIVED' },
        }),
        /ServiceRequest_status_transition_check/,
      );
      await assert.rejects(
        db.serviceRequest.update({ where: { id: requests.fresh.id }, data: { status: 'CONVERTED' } }),
        /ServiceRequest_conversion_check/,
      );
      await assert.rejects(
        db.requestAssessment.update({
          where: { id: cancelled.id },
          data: { startAt: null, endAt: null, anytime: false, status: 'IN_PROGRESS' },
        }),
        /RequestAssessment_schedule_check/,
      );
      assert.equal(
        (await db.serviceRequest.findUniqueOrThrow({ where: { id: requests.converted.id } })).status,
        'CONVERTED',
      );
    },
  );
});
