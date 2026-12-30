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
const password = `Job-metrics-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users,
  cookies = {},
  client,
  jobs = {};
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
// Company-local days (Asia/Kolkata) relative to today.
function day(offset = 0) {
  const text = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const date = new Date(`${text}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
const timed = (offset, clock = '10:00') => ({
  startAt: new Date(`${day(offset)}T${clock}:00+05:30`).toISOString(),
  endAt: new Date(
    `${day(offset)}T${clock.replace(/^\d+/, (hour) => String(Number(hour) + 1).padStart(2, '0'))}:00+05:30`,
  ).toISOString(),
});
const newJob = (title, cents) =>
  ok('POST', '/jobs', {
    clientId: client.id,
    title: `${title} ${suffix}`,
    lineItems: [{ name: title, quantity: 1, unitPriceCents: cents }],
  });
const addVisit = (job, offset, assignedUserIds = []) =>
  ok(
    'POST',
    `/jobs/${job.id}/visits`,
    offset === null ? { schedule: 'UNSCHEDULED', assignedUserIds } : { ...timed(offset), assignedUserIds },
  );

before(async () => {
  company = await db.company.create({
    data: { name: `Job metrics verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  users = {
    admin: await user('jm-admin', 'ADMIN'),
    office: await user('jm-office', 'OFFICE'),
    viewer: await user('jm-viewer', 'OFFICE'),
    field: await user('jm-field', 'FIELD'),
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
    if (server.exitCode !== null) throw new Error(`Job metrics API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Job metrics API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
  // An office user without Show pricing, and a view-only Viewer.
  await ok('PUT', `/users/${users.office.id}/permissions`, {
    permissions: {
      clients: 'EDIT',
      requests: 'EDIT',
      quotes: 'EDIT',
      jobs: 'EDIT',
      invoices: 'VIEW',
      schedule: 'EDIT_ALL',
      timesheets: 'OWN',
      showPricing: false,
      payments: false,
      jobCosting: false,
      reports: false,
      clientCommunications: false,
    },
  });
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { preset: 'VIEWER' });
  client = await ok('POST', '/clients', { name: `Metrics client ${suffix}`, email: `jm-${suffix}@example.invalid` });
  // A: visits 10 days ago (completed), in 3 days and in 40 days: it does not end within 30 days.
  jobs.long = await newJob('Long project', 9000);
  const done = await addVisit(jobs.long, -10);
  await ok('PATCH', `/visits/${done.id}`, { status: 'COMPLETED' });
  await addVisit(jobs.long, 3);
  await addVisit(jobs.long, 40);
  // B: its only visit is in 5 days, so it ends within 30 days.
  jobs.ending = await newJob('Ending soon', 4000);
  await addVisit(jobs.ending, 5);
  // C: only a missed visit two days ago (Late, not ending).
  jobs.late = await newJob('Missed', 2000);
  await addVisit(jobs.late, -2);
  // D: billed per visit; each visit carries its own captured lines.
  jobs.perVisit = await newJob('Per visit', 1500);
  await db.job.update({ where: { id: jobs.perVisit.id }, data: { billingBasis: 'PER_VISIT' } });
  await addVisit(jobs.perVisit, -1);
  await addVisit(jobs.perVisit, 1);
  // E: a placeholder keeps it from ending.
  jobs.placeholder = await newJob('Placeholder', 3000);
  await addVisit(jobs.placeholder, 4);
  await addVisit(jobs.placeholder, null);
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

// Ending within 30 days: docs/features/job-statuses.md.
test('jobs: ending within 30 days, key metrics and deleting a visit', async (t) => {
  await t.test('ending within 30 days is a flag on each job and a list filter', async () => {
    const list = await ok('GET', '/jobs');
    const flag = Object.fromEntries(list.map((job) => [job.title.replace(` ${suffix}`, ''), job.endingSoon]));
    assert.deepEqual(flag, {
      'Long project': false,
      'Ending soon': true,
      Missed: false,
      'Per visit': true,
      Placeholder: false,
    });
    assert.deepEqual((await ok('GET', '/jobs?status=ENDING_SOON')).map((job) => job.title).sort(), [
      `Ending soon ${suffix}`,
      `Per visit ${suffix}`,
    ]);
  });

  await t.test('key metrics count jobs by status and value the last and next 30 days of visits', async () => {
    const metrics = await ok('GET', '/jobs/metrics');
    // The counts overlap like the list filters: the placeholder job is also Unscheduled, and the missed visit's job also needs
    // action (it has nothing upcoming).
    assert.deepEqual(metrics.overview, {
      ACTIVE: 5,
      ENDING_SOON: 2,
      LATE: 2,
      TODAY: 0,
      UPCOMING: 4,
      UNSCHEDULED: 1,
      ACTION_REQUIRED: 1,
      REQUIRES_INVOICING: 0,
    });
    // Long project: 9000 over three visits (3000 each); Missed: 2000; Per visit: 1500 per visit; Ending soon: 4000;
    // Placeholder: 3000 over two visits (1500 each).
    assert.deepEqual(metrics.recentVisits, { count: 3, valueCents: 3000 + 2000 + 1500 }, 'ten, two and one day ago');
    assert.deepEqual(
      metrics.scheduledVisits,
      { count: 4, valueCents: 3000 + 4000 + 1500 + 1500 },
      'in 1, 3, 4 and 5 days; not 40 days out or the placeholder',
    );
    assert.equal(metrics.windowDays, 30);
    const office = await ok('GET', '/jobs/metrics', undefined, cookies.office);
    assert.deepEqual(
      [office.recentVisits, office.scheduledVisits],
      [{ count: 3 }, { count: 4 }],
      'counts without values without Show pricing',
    );
    assert.equal((await api('GET', '/jobs/metrics', undefined, cookies.field)).status, 403);
  });

  await t.test(
    'a visit with nothing recorded is deleted; one with records is refused with what blocks it',
    async () => {
      const spare = await addVisit(jobs.ending, 6, [users.field.id]);
      assert.equal(
        (await api('DELETE', `/visits/${spare.id}`, undefined, cookies.viewer)).status,
        403,
        'needs schedule editing',
      );
      assert.equal((await api('DELETE', `/visits/${spare.id}`, undefined, cookies.field)).status, 403);
      assert.equal((await api('DELETE', `/visits/missing-visit`)).status, 404);
      const removed = await ok('DELETE', `/visits/${spare.id}`);
      assert.deepEqual([removed.deleted, removed.jobId], [true, jobs.ending.id]);
      assert.equal(await db.visit.count({ where: { id: spare.id } }), 0);
      assert.equal(await db.visitAssignment.count({ where: { visitId: spare.id } }), 0, 'its team goes with it');
      assert.equal(await db.visitLineItem.count({ where: { visitId: spare.id } }), 0, 'and its prices');
      const audit = await db.auditLog.findFirst({
        where: { companyId: company.id, action: 'visit.deleted', entityId: spare.id },
      });
      assert.equal(audit.metadata.jobId, jobs.ending.id);
      // Completed: refused.
      const longVisits = await db.visit.findMany({ where: { jobId: jobs.long.id }, orderBy: { startAt: 'asc' } });
      const completed = await api('DELETE', `/visits/${longVisits[0].id}`);
      assert.deepEqual(
        [completed.status, completed.data.code, completed.data.message],
        [
          409,
          'VISIT_HAS_RECORDS',
          'This visit has 1 start or completion, so it cannot be deleted. Cancel it instead to keep its records.',
        ],
      );
      // Time recorded against it: refused.
      const categories = await ok('GET', '/time-categories');
      const visitCategory = categories.find((category) => category.code === 'VISIT');
      await ok('POST', '/time-entries', {
        categoryId: visitCategory.id,
        visitId: longVisits[1].id,
        startedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
        endedAt: new Date(Date.now() - 3600_000).toISOString(),
      });
      const timed = await api('DELETE', `/visits/${longVisits[1].id}`);
      assert.deepEqual([timed.status, timed.data.blockers], [409, ['1 time entry']]);
      assert.equal(await db.visit.count({ where: { jobId: jobs.long.id } }), 3, 'refusals change nothing');
      // The placeholder can be deleted; the job then ends within 30 days.
      const placeholder = await db.visit.findFirst({ where: { jobId: jobs.placeholder.id, startAt: null } });
      await ok('DELETE', `/visits/${placeholder.id}`);
      assert.equal(
        (await ok('GET', '/jobs?status=ENDING_SOON')).some((job) => job.id === jobs.placeholder.id),
        true,
      );
    },
  );
});
