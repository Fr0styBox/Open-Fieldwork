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
const password = `Profit-alert-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreign,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  users,
  client,
  alerts,
  mailWorker;
async function api(method, path, body, cookie = adminCookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.arrayBuffer();
  const text = Buffer.from(raw).toString('utf8');
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data, type: response.headers.get('content-type'), bytes: raw.byteLength };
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

before(async () => {
  company = await db.company.create({
    data: { name: `Profit alert verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreign = await db.company.create({ data: { name: `Profit alert isolation ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, admin2, retired, office, field, outsider] = await Promise.all([
    user('pa-admin', 'ADMIN'),
    user('pa-admin2', 'ADMIN'),
    user('pa-retired', 'ADMIN', company.id, false),
    user('pa-office', 'OFFICE'),
    user('pa-field', 'FIELD'),
    user('pa-outsider', 'ADMIN', foreign.id),
  ]);
  users = { admin, admin2, retired, office, field, outsider };
  // The API's own automatic check stays out of the way; this suite runs the check and the digest at chosen times.
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled', PROFIT_ALERT_SWEEP_MS: '86400000' },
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
    if (server.exitCode !== null) throw new Error(`Profit alert API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Profit alert API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', { name: `Alert client ${suffix}`, email: `pa-${suffix}@example.invalid` });
  process.env.PROFIT_ALERT_SWEEP_MS = '0';
  delete process.env.PROFIT_DIGEST_HOUR;
  process.env.MAIL_MODE = 'local';
  const { ProfitAlertsService } = require('../../apps/api/dist/operations/profit-alerts.module.js');
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  const { LocalMailAdapter } = require('../../apps/api/dist/communications/local-mail.adapter.js');
  alerts = new ProfitAlertsService(db);
  mailWorker = new CommunicationsService(
    db,
    new LocalMailAdapter(),
    undefined,
    undefined,
    undefined,
    undefined,
    alerts,
  );
});
after(async () => {
  // Later suites' workers must not check or mail this company.
  for (const row of [company, foreign])
    if (row) {
      await db.company.update({ where: { id: row.id }, data: { profitAlertBps: null } });
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
    }
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

// The contract in docs/features/job-costing.md.
const key = () => randomUUID();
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
/** A company-local instant: day offset and HH:MM in Asia/Kolkata. */
const at = (offset, clock) => new Date(`${day(offset)}T${clock}:00+05:30`);
const expense = (jobId, amountCents) =>
  ok('POST', '/expenses', {
    name: `Supplies ${key().slice(0, 6)}`,
    amountCents,
    expenseDate: day(0),
    idempotencyKey: key(),
    jobId,
  });
const newJob = (title, unitPriceCents, unitCostCents) =>
  ok('POST', '/jobs', {
    clientId: client.id,
    title: `${title} ${key().slice(0, 6)}`,
    lineItems: [{ name: title, quantity: 1, unitPriceCents, unitCostCents }],
  });
const notices = () =>
  db.auditLog.findMany({ where: { companyId: company.id, action: 'job.profit_alert' }, orderBy: { createdAt: 'asc' } });
const digests = () =>
  db.outboxEvent.findMany({
    where: { companyId: company.id, type: 'job.profit_digest' },
    orderBy: { createdAt: 'asc' },
  });
const flagOf = (jobId) => db.jobProfitFlag.findUnique({ where: { jobId } });
const alertOf = async (jobId, cookie) => (await ok('GET', `/jobs/${jobId}/costing`, undefined, cookie)).profitAlert;

test('job profit alerts', async (t) => {
  let jobA, jobB, jobC, jobD, jobE;
  await t.test(
    'setting the alert re-evaluates every one-off job at once, quietly, and shows on the job and the report',
    async () => {
      jobA = await newJob('Patio', 10000, 7000);
      jobB = await newJob('Hedge', 10000, 2000);
      jobD = await newJob('Advice', 0, 0);
      jobE = await newJob('Fence', 10000, 9000);
      await ok('POST', `/jobs/${jobE.id}/complete`, {});
      jobC = await newJob('Lawn', 4000, 3900);
      await ok('POST', `/jobs/${jobC.id}/recurrence`, {
        startAt: at(30, '09:00').toISOString(),
        endAt: at(30, '10:00').toISOString(),
        frequency: 'WEEKLY',
        occurrences: 2,
        assignedUserIds: [],
      });
      assert.deepEqual(await ok('GET', '/settings/profit-alert'), { thresholdBps: null, flaggedJobs: 0 });
      assert.equal(await alertOf(jobA.id), null, 'no alert, no label');
      // A 30% job and a closed 10% job are below 50%; an 80% job, a recurring job and a job without a price are not.
      assert.deepEqual(await ok('PUT', '/settings/profit-alert', { thresholdBps: 5000 }, officeCookie), {
        thresholdBps: 5000,
        flaggedJobs: 2,
      });
      assert.deepEqual(await ok('GET', '/settings/profit-alert', undefined, officeCookie), {
        thresholdBps: 5000,
        flaggedJobs: 2,
      });
      assert.deepEqual(
        (await db.jobProfitFlag.findMany({ where: { companyId: company.id }, orderBy: { marginBps: 'asc' } })).map(
          (flag) => [flag.jobId, flag.marginBps, flag.thresholdBps],
        ),
        [
          [jobE.id, 1000, 5000],
          [jobA.id, 3000, 5000],
        ],
      );
      assert.equal((await notices()).length, 0, 'changing the alert announces nothing per job');
      const updated = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'settings.profit_alert_updated' },
      });
      assert.deepEqual(
        [updated.actorId, updated.metadata],
        [users.office.id, { from: null, to: 5000, flaggedJobs: 2 }],
      );
      assert.deepEqual(await alertOf(jobA.id), {
        thresholdBps: 5000,
        below: true,
        label: '30% – 20pts below your 50% alert',
      });
      assert.deepEqual(await alertOf(jobE.id), {
        thresholdBps: 5000,
        below: true,
        label: '10% – 40pts below your 50% alert',
      });
      assert.deepEqual(await alertOf(jobB.id), { thresholdBps: 5000, below: false, label: null });
      assert.deepEqual(
        await alertOf(jobD.id),
        { thresholdBps: 5000, below: false, label: null },
        'no price, no margin',
      );
      assert.equal(await alertOf(jobC.id), null, 'recurring jobs are not covered');
      const report = await ok('GET', '/reports');
      const row = (id) => report.jobs.find((job) => job.id === id);
      assert.equal(report.profitAlertBps, 5000);
      assert.deepEqual(row(jobA.id).profitAlert, {
        marginBps: 3000,
        thresholdBps: 5000,
        label: '30% – 20pts below your 50% alert',
      });
      assert.equal(row(jobB.id).profitAlert, null);
    },
  );

  await t.test('the automatic check announces a job that drops below once, and keeps flags current', async () => {
    await alerts.sweepOnce(at(1, '07:00'));
    assert.equal((await notices()).length, 0, 'jobs flagged by the change are not announced again');
    assert.equal((await digests()).length, 0, 'no digest before 08:00');
    await expense(jobB.id, 4000);
    await alerts.sweepOnce(at(1, '07:30'));
    const [notice] = await notices();
    assert.deepEqual(
      [notice.actorId, notice.entityType, notice.entityId, notice.metadata],
      [null, 'job', jobB.id, { jobNumber: jobB.number, clientName: client.name, marginBps: 4000, thresholdBps: 5000 }],
    );
    assert.equal((await flagOf(jobB.id)).flaggedAt.toISOString(), at(1, '07:30').toISOString());
    // activity feed: staff with Job costing see the notice; others do not.
    const activity = async (cookie) =>
      (await ok('GET', '/dashboard', undefined, cookie)).recentActivity
        .filter((row) => row.action === 'job.profit_alert')
        .map((row) => row.entityId);
    assert.deepEqual(await activity(officeCookie), [jobB.id]);
    // A crew lead who may see reports, but not job costing.
    await ok('PUT', `/users/${users.office.id}/permissions`, {
      permissions: {
        clients: 'EDIT',
        requests: 'EDIT',
        quotes: 'EDIT',
        jobs: 'EDIT',
        invoices: 'EDIT',
        schedule: 'EDIT_ALL',
        timesheets: 'ALL',
        showPricing: true,
        payments: true,
        jobCosting: false,
        reports: true,
        clientCommunications: true,
      },
    });
    assert.deepEqual(await activity(officeCookie), [], 'no notice without Job costing');
    assert.equal((await api('GET', '/settings/profit-alert', undefined, officeCookie)).status, 403);
    assert.equal((await api('PUT', '/settings/profit-alert', { thresholdBps: 4000 }, officeCookie)).status, 403);
    const hidden = await ok('GET', '/reports', undefined, officeCookie);
    assert.deepEqual([hidden.jobs.length, 'profitAlertBps' in hidden], [0, false]);
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    const raised = await flagOf(jobA.id);
    await expense(jobA.id, 1000);
    await alerts.sweepOnce(at(1, '07:45'));
    assert.equal((await notices()).length, 1, 'a job that stays below is not announced again');
    const kept = await flagOf(jobA.id);
    assert.deepEqual(
      [raised.marginBps, kept.marginBps, kept.flaggedAt.toISOString()],
      [3000, 2000, raised.flaggedAt.toISOString()],
      'the margin is current and the flag keeps when it was raised',
    );
  });

  await t.test(
    'the daily digest goes to every active administrator once a local day, and a recovery re-arms the notice',
    async () => {
      await alerts.sweepOnce(at(1, '08:30'));
      let events = await digests();
      assert.equal(events.length, 1);
      assert.deepEqual(
        [[...events[0].payload.jobIds].sort(), events[0].payload.thresholdBps, events[0].payload.date],
        [[jobA.id, jobB.id, jobE.id].sort(), 5000, day(1)],
        'the first digest lists every flagged job',
      );
      assert.equal(
        (await db.company.findUniqueOrThrow({ where: { id: company.id } })).profitDigestSentAt.toISOString(),
        at(1, '08:30').toISOString(),
      );
      assert.equal(await mailWorker.runOnce(at(1, '08:31'), events[0].id), true);
      assert.equal((await db.outboxEvent.findUniqueOrThrow({ where: { id: events[0].id } })).status, 'DELIVERED_LOCAL');
      const mailbox = await (await fetch('http://127.0.0.1:58025/api/v1/messages?limit=500')).json();
      const summary = mailbox.messages.find((row) => row.MessageID === `outbox-${events[0].id}@open-fieldwork.invalid`);
      assert.ok(summary, 'captured in the local Mailpit sandbox');
      assert.deepEqual(
        summary.To.map((row) => row.Address).sort(),
        [users.admin.email, users.admin2.email].sort(),
        'active administrators only',
      );
      assert.equal(summary.Subject, '[Local sandbox] 3 jobs dropped below your 50% profit alert');
      const message = await (await fetch(`http://127.0.0.1:58025/api/v1/message/${summary.ID}`)).json();
      assert.match(
        message.Text,
        new RegExp(
          `Job #${jobA.number} – Patio \\w+ \\(Alert client ${suffix}\\): 20% – 30pts below your 50% alert\\r?\\nhttp://localhost:3100/jobs/${jobA.id}`,
        ),
      );
      assert.match(
        message.Text,
        new RegExp(`Job #${jobE.number} – Fence \\w+ \\(Alert client ${suffix}\\): 10% – 40pts below your 50% alert`),
      );
      await alerts.sweepOnce(at(1, '21:00'));
      assert.equal((await digests()).length, 1, 'one digest a day');
      await expense(jobB.id, -3000);
      await alerts.sweepOnce(at(1, '21:30'));
      assert.equal(await flagOf(jobB.id), null, 'a recovered job loses its flag');
      await expense(jobB.id, 3000);
      await alerts.sweepOnce(at(1, '22:00'));
      assert.deepEqual(
        (await notices()).map((row) => row.entityId),
        [jobB.id, jobB.id],
        'a later drop is announced again',
      );
      await alerts.sweepOnce(at(2, '08:15'));
      events = await digests();
      assert.deepEqual(
        events[1].payload.jobIds,
        [jobB.id],
        'the next digest lists only jobs that dropped since the last one',
      );
      // A digest whose jobs have all recovered by delivery is cancelled.
      await expense(jobB.id, -3000);
      await alerts.sweepOnce(at(2, '08:20'));
      assert.equal(await mailWorker.runOnce(at(2, '08:21'), events[1].id), true);
      const cancelled = await db.outboxEvent.findUniqueOrThrow({ where: { id: events[1].id } });
      assert.deepEqual([cancelled.status, cancelled.lastError], ['CANCELED', 'PROFIT_DIGEST_JOBS_RECOVERED']);
    },
  );

  await t.test('turning the alert off clears every flag and stops the digest', async () => {
    await expense(jobB.id, 3000);
    await alerts.sweepOnce(at(3, '08:05'));
    const pending = (await digests()).at(-1);
    assert.deepEqual([pending.status, pending.payload.jobIds], ['PENDING', [jobB.id]]);
    assert.deepEqual(await ok('PUT', '/settings/profit-alert', { thresholdBps: null }), {
      thresholdBps: null,
      flaggedJobs: 0,
    });
    assert.equal(await db.jobProfitFlag.count({ where: { companyId: company.id } }), 0);
    const stopped = await db.outboxEvent.findUniqueOrThrow({ where: { id: pending.id } });
    assert.deepEqual([stopped.status, stopped.lastError], ['CANCELED', 'PROFIT_ALERT_OFF']);
    assert.equal(await alertOf(jobA.id), null);
    const report = await ok('GET', '/reports');
    assert.deepEqual([report.profitAlertBps, report.jobs.find((job) => job.id === jobA.id).profitAlert], [null, null]);
    const [noticeCount, digestCount] = [(await notices()).length, (await digests()).length];
    await alerts.sweepOnce(at(3, '09:00'));
    assert.deepEqual(
      [(await notices()).length, (await digests()).length],
      [noticeCount, digestCount],
      'no check runs while the alert is off',
    );
  });

  await t.test('the alert is office-only, needs Job costing, is validated and is per company', async () => {
    assert.equal((await api('GET', '/settings/profit-alert', undefined, null)).status, 401);
    for (const method of ['GET', 'PUT'])
      assert.equal(
        (
          await api(
            method,
            '/settings/profit-alert',
            method === 'PUT' ? { thresholdBps: 5000 } : undefined,
            fieldCookie,
          )
        ).status,
        403,
      );
    for (const body of [
      { thresholdBps: 0 },
      { thresholdBps: 10001 },
      { thresholdBps: 50.5 },
      {},
      { thresholdBps: '5000' },
      { thresholdBps: 5000, notify: true },
    ])
      assert.equal((await api('PUT', '/settings/profit-alert', body)).status, 400, JSON.stringify(body));
    await ok('PUT', '/settings/profit-alert', { thresholdBps: 2500 }, foreignCookie);
    assert.deepEqual(
      await ok('GET', '/settings/profit-alert'),
      { thresholdBps: null, flaggedJobs: 0 },
      "another company's alert is its own",
    );
    assert.equal(await alertOf(jobA.id), null);
  });
});
