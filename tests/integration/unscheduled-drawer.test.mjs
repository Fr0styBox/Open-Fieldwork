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
const password = `Unscheduled-drawer-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users,
  cookies = {},
  crew,
  visits = {},
  assessments = {};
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
const unscheduled = (jobId, assignedUserIds = []) =>
  ok('POST', `/jobs/${jobId}/visits`, { schedule: 'UNSCHEDULED', assignedUserIds });
const ids = (rows) => rows.map((row) => row.id).sort();

before(async () => {
  company = await db.company.create({
    data: { name: `Unscheduled drawer verification ${suffix}`, timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  users = {
    admin: await user('ud-admin', 'ADMIN'),
    office: await user('ud-office', 'OFFICE'),
    crewField: await user('ud-crew-field', 'FIELD'),
    otherField: await user('ud-other-field', 'FIELD'),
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
    if (server.exitCode !== null) throw new Error(`Unscheduled drawer API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Unscheduled drawer API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
  // A view-only office user without Show pricing.
  await ok('PUT', `/users/${users.office.id}/permissions`, {
    permissions: {
      clients: 'VIEW',
      requests: 'VIEW',
      quotes: 'VIEW',
      jobs: 'VIEW',
      invoices: 'VIEW',
      schedule: 'VIEW_ALL',
      timesheets: 'OWN',
      showPricing: false,
      payments: false,
      jobCosting: false,
      reports: false,
      clientCommunications: false,
    },
  });
  crew = await ok('POST', '/crews', { name: `North crew ${suffix}`, memberIds: [users.crewField.id] });
  const client = await ok('POST', '/clients', {
    name: `Drawer client ${suffix}`,
    email: `drawer-${suffix}@example.invalid`,
  });
  const job = (title, cents) =>
    ok('POST', '/jobs', {
      clientId: client.id,
      title,
      lineItems: [{ name: title, quantity: 1, unitPriceCents: cents }],
    });
  const [gutters, hedge, fence] = [
    await job('Gutter clean', 12000),
    await job('Hedge trim', 4500),
    await job('Fence repair', 30000),
  ];
  visits.crew = await unscheduled(gutters.id, [users.crewField.id]);
  visits.unassigned = await unscheduled(hedge.id);
  visits.other = await unscheduled(fence.id, [users.otherField.id]);
  visits.dated = await ok('POST', `/jobs/${fence.id}/visits`, {
    startAt: '2040-03-01T04:30:00.000Z',
    endAt: '2040-03-01T05:30:00.000Z',
    assignedUserIds: [users.otherField.id],
  });
  const request = (title) => ok('POST', '/requests', { clientId: client.id, title });
  assessments.other = await ok('POST', `/requests/${(await request('Assess the fence')).id}/assessment`, {
    schedule: 'UNSCHEDULED',
    assignedUserIds: [users.otherField.id],
  });
  assessments.unassigned = await ok('POST', `/requests/${(await request('Assess the hedge')).id}/assessment`, {
    schedule: 'UNSCHEDULED',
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

// The drawer of work without a date.
test('unscheduled drawer', async (t) => {
  await t.test('a crew filter shows that crew’s unscheduled work and everything unassigned', async () => {
    assert.deepEqual(
      ids(await ok('GET', '/visits?unscheduled=true')),
      ids([visits.crew, visits.unassigned, visits.other]),
    );
    assert.deepEqual(
      ids(await ok('GET', `/visits?unscheduled=true&crewId=${crew.id}`)),
      ids([visits.crew, visits.unassigned]),
      'unassigned visits are never hidden',
    );
    assert.deepEqual(
      ids(await ok('GET', `/assessments?unscheduled=true&crewId=${crew.id}`)),
      ids([assessments.unassigned]),
    );
    assert.deepEqual(
      ids(await ok('GET', '/assessments?unscheduled=true')),
      ids([assessments.other, assessments.unassigned]),
    );
    // The calendar's crew filter is unchanged: dated work of other people stays out.
    assert.deepEqual(
      await ok('GET', `/visits?from=2040-03-01T00:00:00.000Z&to=2040-03-02T00:00:00.000Z&crewId=${crew.id}`),
      [],
    );
    assert.deepEqual(
      ids(await ok('GET', '/visits?unscheduled=true', undefined, cookies.crewField)),
      ids([visits.crew]),
      'field users see their own',
    );
  });

  await t.test('staff see each job’s value; office users without Show pricing and field users do not', async () => {
    const admin = await ok('GET', '/visits?unscheduled=true');
    assert.deepEqual(Object.fromEntries(admin.map((row) => [row.job.title, row.job.totalCents])), {
      'Gutter clean': 12000,
      'Hedge trim': 4500,
      'Fence repair': 30000,
    });
    const office = await ok('GET', '/visits?unscheduled=true', undefined, cookies.office);
    assert.equal(office.length, 3);
    assert.ok(
      office.every((row) => !('totalCents' in row.job)),
      'removed without Show pricing',
    );
    const field = await ok('GET', '/visits?unscheduled=true', undefined, cookies.crewField);
    assert.ok(
      field.every((row) => !('totalCents' in row.job)),
      'field users get no job value',
    );
    const calendar = await ok('GET', '/visits?from=2040-03-01T00:00:00.000Z&to=2040-03-02T00:00:00.000Z');
    assert.ok(
      calendar.every((row) => !('totalCents' in row.job)),
      'the calendar is unchanged',
    );
  });

  await t.test('the manual order is shared, checked, and a visit leaves it when it gets a date', async () => {
    const saved = await ok('PUT', '/visits/unscheduled-order', {
      visitIds: [visits.other.id, visits.crew.id, visits.unassigned.id],
    });
    assert.deepEqual(saved.visitIds, [visits.other.id, visits.crew.id, visits.unassigned.id]);
    const positions = async (cookie = cookies.admin) =>
      Object.fromEntries(
        (await ok('GET', '/visits?unscheduled=true', undefined, cookie)).map((row) => [row.id, row.queuePosition]),
      );
    assert.deepEqual(
      await positions(cookies.office),
      { [visits.other.id]: 0, [visits.crew.id]: 1, [visits.unassigned.id]: 2 },
      'everyone sees the same order',
    );
    const audit = await db.auditLog.findFirst({
      where: { companyId: company.id, action: 'visit.unscheduled_reordered' },
    });
    assert.deepEqual(audit.metadata.visitIds, saved.visitIds);
    assert.equal(
      (await api('PUT', '/visits/unscheduled-order', { visitIds: [visits.crew.id] }, cookies.office)).status,
      403,
      'needs schedule editing',
    );
    assert.equal(
      (await api('PUT', '/visits/unscheduled-order', { visitIds: [visits.crew.id] }, cookies.crewField)).status,
      403,
      'not for field users',
    );
    assert.equal(
      (await api('PUT', '/visits/unscheduled-order', { visitIds: [visits.crew.id, visits.crew.id] })).status,
      400,
      'each visit once',
    );
    assert.equal((await api('PUT', '/visits/unscheduled-order', { visitIds: ['missing-visit'] })).status, 404);
    const dated = await api('PUT', '/visits/unscheduled-order', { visitIds: [visits.dated.id] });
    assert.deepEqual(
      [dated.status, dated.data.message],
      [409, 'Only unscheduled visits can be ordered; refresh the list and try again'],
    );
    // Saving a shorter list takes the others out of the order (they follow, oldest first).
    await ok('PUT', '/visits/unscheduled-order', { visitIds: [visits.unassigned.id, visits.crew.id] });
    assert.deepEqual(await positions(), { [visits.other.id]: null, [visits.crew.id]: 1, [visits.unassigned.id]: 0 });
    await ok('PATCH', `/visits/${visits.unassigned.id}`, {
      schedule: 'TIMED',
      startAt: '2040-03-02T04:30:00.000Z',
      endAt: '2040-03-02T05:30:00.000Z',
    });
    assert.equal(
      (await db.visit.findUnique({ where: { id: visits.unassigned.id } })).queuePosition,
      null,
      'a visit given a date leaves the order',
    );
    const later = await unscheduled((await db.visit.findUnique({ where: { id: visits.crew.id } })).jobId);
    assert.equal(later.queuePosition ?? null, null, 'a new unscheduled visit is not placed yet');
    await ok('PUT', '/visits/unscheduled-order', { visitIds: [] });
    assert.equal(
      await db.visit.count({ where: { companyId: company.id, queuePosition: { not: null } } }),
      0,
      'an empty list clears the order',
    );
  });
});
