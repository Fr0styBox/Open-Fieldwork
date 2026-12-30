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
const password = `Assessment-confirmation-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users,
  cookies = {},
  client,
  otherClient,
  token,
  otherToken;
async function api(method, path, body, cookie = cookies.admin, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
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
const portalAs = (secret) => (method, path) =>
  api(method, path, method === 'GET' ? undefined : {}, null, { 'x-portal-token': secret });
const linkFor = async (clientId) =>
  new URLSearchParams(new URL((await ok('POST', `/clients/${clientId}/portal-access`, {})).url).hash.slice(1)).get(
    'token',
  );
const assess = async (clientId, body) => {
  const request = await ok('POST', '/requests', { clientId, title: `Survey ${randomUUID().slice(0, 6)}` });
  return { request, assessment: await ok('POST', `/requests/${request.id}/assessment`, body) };
};
const confirmed = (id) =>
  db.requestAssessment.findUniqueOrThrow({ where: { id } }).then((row) => row.clientConfirmedAt);

before(async () => {
  company = await db.company.create({
    data: { name: `Assessment confirmation verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  users = {
    admin: await user('ac-admin', 'ADMIN'),
    office: await user('ac-office', 'OFFICE'),
    field: await user('ac-field', 'FIELD'),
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
    if (server.exitCode !== null) throw new Error(`Assessment confirmation API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Assessment confirmation API readiness failed: ${logs}`);
  for (const [name, value] of Object.entries(users)) cookies[name] = await login(value);
  await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
  client = await ok('POST', '/clients', {
    name: `Confirming client ${suffix}`,
    email: `ac-client-${suffix}@example.invalid`,
  });
  otherClient = await ok('POST', '/clients', {
    name: `Other client ${suffix}`,
    email: `ac-other-${suffix}@example.invalid`,
  });
  [token, otherToken] = [await linkFor(client.id), await linkFor(otherClient.id)];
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

// Docs/features/appointment-reminders.md.
test('clients confirm assessments in the client hub', async (t) => {
  let upcoming, property;
  await t.test('the client hub lists dated assessments without internal details; unscheduled ones wait', async () => {
    property = await ok('POST', `/clients/${client.id}/properties`, {
      name: 'Home',
      address: '12 Lake Road',
      city: 'Pune',
    });
    const request = await ok('POST', '/requests', {
      clientId: client.id,
      title: `Garden survey ${suffix}`,
      propertyId: property.id,
    });
    upcoming = await ok('POST', `/requests/${request.id}/assessment`, {
      startAt: '2040-03-05T04:30:00.000Z',
      endAt: '2040-03-05T05:30:00.000Z',
      assignedUserIds: [users.field.id],
      instructions: 'Internal: gate code 2468',
    });
    const later = await assess(client.id, { schedule: 'UNSCHEDULED' });
    const hub = await portalAs(token)('GET', '/portal');
    assert.equal(hub.status, 200);
    const row = hub.data.assessments.find((item) => item.id === upcoming.id);
    assert.deepEqual(
      [row.title, row.property?.address, row.status, row.clientConfirmedAt, row.awaitingApproval, row.startAt],
      [`Garden survey ${suffix}`, '12 Lake Road', 'SCHEDULED', null, false, '2040-03-05T04:30:00.000Z'],
    );
    assert.deepEqual(
      Object.keys(row).filter((key) =>
        ['instructions', 'assignments', 'request', 'companyId', 'requestId'].includes(key),
      ),
      [],
      'no internal fields',
    );
    assert.equal(
      hub.data.assessments.some((item) => item.id === later.assessment.id),
      false,
      'an unscheduled assessment is not shown',
    );
    assert.equal(
      (await portalAs(otherToken)('GET', '/portal')).data.assessments.some((item) => item.id === upcoming.id),
      false,
      'another client does not see it',
    );
  });

  await t.test('the client confirms an upcoming assessment once; others cannot', async () => {
    const portal = portalAs(token);
    const first = await portal('POST', `/portal/assessments/${upcoming.id}/confirm`);
    assert.equal(first.status, 201, JSON.stringify(first.data));
    assert.ok(first.data.clientConfirmedAt);
    assert.equal(
      (await portal('POST', `/portal/assessments/${upcoming.id}/confirm`)).data.clientConfirmedAt,
      first.data.clientConfirmedAt,
      'repeating keeps the first confirmation',
    );
    assert.equal(
      (await portal('GET', '/portal')).data.assessments.find((item) => item.id === upcoming.id).clientConfirmedAt,
      first.data.clientConfirmedAt,
    );
    assert.equal(
      (await portalAs(otherToken)('POST', `/portal/assessments/${upcoming.id}/confirm`)).status,
      404,
      'another client',
    );
    const past = await assess(client.id, { startAt: '2020-01-06T04:30:00.000Z', endAt: '2020-01-06T05:30:00.000Z' });
    const cancelled = await assess(client.id, {
      startAt: '2040-04-01T04:30:00.000Z',
      endAt: '2040-04-01T05:30:00.000Z',
    });
    await ok('PATCH', `/assessments/${cancelled.assessment.id}`, { status: 'CANCELLED' });
    const later = await assess(client.id, { schedule: 'UNSCHEDULED' });
    // A held online booking is checked in tests/integration/online-booking.test.mjs (it needs a real booking).
    assert.deepEqual(
      await Promise.all(
        [past, cancelled, later].map(
          async (item) => (await portal('POST', `/portal/assessments/${item.assessment.id}/confirm`)).status,
        ),
      ),
      [409, 409, 409],
    );
    assert.equal(
      (await api('POST', `/portal/assessments/${upcoming.id}/confirm`, {}, null)).status,
      401,
      'a portal link is needed',
    );
    const audit = await db.auditLog.findFirstOrThrow({
      where: { entityId: upcoming.id, action: 'assessment.portal_confirmed' },
    });
    assert.deepEqual(
      [audit.actorId, audit.metadata.clientId, audit.metadata.startAt],
      [null, client.id, '2040-03-05T04:30:00.000Z'],
    );
  });

  await t.test('staff see the confirmation; a new time clears it, a new team does not', async () => {
    const detail = await ok('GET', `/assessments/${upcoming.id}/reminders`, undefined, cookies.office);
    assert.ok(detail.clientConfirmedAt, 'the reminders panel shows the confirmation');
    const activity = await ok('GET', `/requests/${upcoming.requestId}/activity`);
    const entry = activity.items.find((item) => item.action === 'assessment.portal_confirmed');
    assert.deepEqual(
      [entry.summary, entry.by, entry.subject],
      ['Confirmed the assessment in the client portal', 'Client (client portal)', 'assessment'],
    );
    await ok('PATCH', `/assessments/${upcoming.id}`, { assignedUserIds: [users.office.id] });
    assert.ok(await confirmed(upcoming.id), 'a team change keeps the confirmation');
    const before = await confirmed(upcoming.id);
    await ok('PATCH', `/assessments/${upcoming.id}`, {
      startAt: '2040-03-06T04:30:00.000Z',
      endAt: '2040-03-06T05:30:00.000Z',
    });
    assert.equal(await confirmed(upcoming.id), null, 'a new time clears it');
    const audit = await db.auditLog.findFirstOrThrow({
      where: {
        entityId: upcoming.id,
        action: 'assessment.updated',
        metadata: { path: ['clientConfirmationCleared'], not: 'null' },
      },
      orderBy: { createdAt: 'desc' },
    });
    assert.equal(audit.metadata.clientConfirmationCleared, before.toISOString());
    // Confirmed again, then moved with Reschedule & reassign or to "Schedule later": cleared both ways.
    await portalAs(token)('POST', `/portal/assessments/${upcoming.id}/confirm`);
    assert.ok(await confirmed(upcoming.id));
    const moved = await api('POST', '/schedule/reschedule-reassign', {
      assessmentIds: [upcoming.id],
      date: '2040-03-09',
    });
    assert.equal(moved.status, 201, JSON.stringify(moved.data));
    assert.equal(await confirmed(upcoming.id), null, 'a bulk move clears it too');
    await portalAs(token)('POST', `/portal/assessments/${upcoming.id}/confirm`);
    await ok('PATCH', `/assessments/${upcoming.id}`, { schedule: 'UNSCHEDULED' });
    assert.deepEqual(
      [
        await confirmed(upcoming.id),
        (await db.requestAssessment.findUniqueOrThrow({ where: { id: upcoming.id } })).startAt,
      ],
      [null, null],
      'Schedule later clears it',
    );
  });

  // Notify client?: the web's reschedule notice for an assessment (apps/web/lib/visit-edit.ts rescheduleNotice).
  await t.test('an administrator emails the client the new time of a rescheduled assessment', async () => {
    const notice = {
      subject: 'Your {{appointment_type}} has been rescheduled',
      body: 'Hi {{client_name}},\n\nYour {{appointment_type}} with {{company_name}} is now scheduled for {{appointment_date}} at {{appointment_time}}{{property_address}}.\n\nIf the new time does not work for you, please contact us.',
    };
    const { assessment } = await assess(client.id, {
      startAt: '2040-06-01T04:30:00.000Z',
      endAt: '2040-06-01T05:30:00.000Z',
    });
    await ok('PATCH', `/assessments/${assessment.id}`, {
      startAt: '2040-06-02T05:30:00.000Z',
      endAt: '2040-06-02T06:30:00.000Z',
    });
    assert.equal(
      (await api('POST', `/assessments/${assessment.id}/reminders`, notice, cookies.office)).status,
      403,
      'administrators only, as for visits',
    );
    const sent = await ok('POST', `/assessments/${assessment.id}/reminders`, notice);
    assert.deepEqual([sent.manual, sent.state, sent.subject], [true, 'QUEUED', 'Your assessment has been rescheduled']);
    const row = await db.appointmentReminder.findUniqueOrThrow({ where: { id: sent.id } });
    assert.match(
      row.body,
      new RegExp(
        `Your assessment with Assessment confirmation verification ${suffix} is now scheduled for Saturday, June 2, 2040 at 11:00 AM`,
      ),
    );
  });
});
