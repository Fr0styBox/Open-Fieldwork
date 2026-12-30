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
const password = `Insights-jobs-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users,
  adminCookie,
  officeCookie,
  fieldCookie,
  client;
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
// Company-local (Asia/Kolkata) calendar days; 04:30 UTC is 10:00 there.
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const shift = (day, count) => {
  const value = new Date(`${day}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
};
const monthStart = (day, offset) => {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + offset, 1)).toISOString().slice(0, 10);
};
const weekday = new Date(`${today}T00:00:00Z`).getUTCDay(),
  weekStart = shift(today, -((weekday - 1 + 7) % 7));
const at = (day) => `${day}T04:30:00.000Z`,
  until = (day) => `${day}T05:30:00.000Z`;
const job = (title, unitPriceCents) =>
  ok('POST', '/jobs', {
    clientId: client.id,
    title: `${title} ${suffix}`,
    lineItems: [{ name: title, quantity: 1, unitPriceCents }],
  });
const visit = (jobId, day, assignedUserIds = []) =>
  ok('POST', `/jobs/${jobId}/visits`, { startAt: at(day), endAt: until(day), assignedUserIds });
// Past visits are recorded by moving a scheduled one (the API schedules forward).
const moveTo = (visitId, day) =>
  db.visit.update({ where: { id: visitId }, data: { startAt: new Date(at(day)), endAt: new Date(until(day)) } });

before(async () => {
  company = await db.company.create({
    data: { name: `Insights jobs verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field] = await Promise.all([
    user('ij-admin', 'ADMIN'),
    user('ij-office', 'OFFICE'),
    user('ij-field', 'FIELD'),
  ]);
  users = { admin, office, field };
  await db.timeSettings.upsert({
    where: { companyId: company.id },
    create: { companyId: company.id, weekStartsOn: 1 },
    update: { weekStartsOn: 1 },
  });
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
    if (server.exitCode !== null) throw new Error(`Insights jobs API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Insights jobs API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie] = await Promise.all([admin, office, field].map(login));
  client = await ok('POST', '/clients', {
    name: `Insights jobs client ${suffix}`,
    email: `ij-${suffix}@example.invalid`,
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

test('insights jobs and profit', async (t) => {
  await t.test(
    'scheduled job value: one-off shares, fixed-price reminders, by week from this week, against the four weeks before',
    async () => {
      const single = await job('Single', 10000);
      await visit(single.id, shift(weekStart, 8));
      const split = await job('Split', 9001);
      await visit(split.id, shift(weekStart, 1));
      await visit(split.id, shift(weekStart, 15));
      const fixed = await job('Fixed', 20000);
      await ok('POST', `/jobs/${fixed.id}/recurrence`, {
        startAt: at(shift(weekStart, 60)),
        endAt: until(shift(weekStart, 60)),
        frequency: 'MONTHLY',
        occurrences: 2,
        assignedUserIds: [],
      });
      await ok('PATCH', `/jobs/${fixed.id}/billing`, { basis: 'FIXED_PERIOD' });
      await ok('POST', '/invoicing-reminders', {
        jobId: fixed.id,
        dueDate: shift(weekStart, 22),
        coverage: 'PERIOD',
        coverageStartDate: shift(weekStart, 22),
        coverageEndDate: shift(weekStart, 52),
        idempotencyKey: randomUUID(),
      });
      const past = await job('Past', 8000);
      const pastVisit = await visit(past.id, shift(today, 1));
      await moveTo(pastVisit.id, shift(weekStart, -7));
      const weeks = await ok('GET', '/insights/scheduled-value');
      assert.deepEqual(
        [weeks.range, weeks.unit, weeks.buckets.map((bucket) => bucket.start)],
        ['NEXT_4_WEEKS', 'WEEK', [weekStart, shift(weekStart, 7), shift(weekStart, 14), shift(weekStart, 21)]],
      );
      // 9001 splits 4501 / 4500 over its two visits (the remainder on the first).
      assert.deepEqual(
        weeks.buckets.map((bucket) => bucket.cents),
        [4501, 10000, 4500, 20000],
      );
      assert.deepEqual(
        [weeks.totalCents, weeks.averageWeeklyCents],
        [39001, 2000],
        'the past week of 8000 averages 2000 over four',
      );
      const days = await ok('GET', '/insights/scheduled-value?range=NEXT_14_DAYS');
      assert.deepEqual(
        [days.unit, days.buckets.length, days.buckets[1].cents, days.buckets[8].cents],
        ['DAY', 14, 4501, 10000],
      );
      const months = await ok('GET', '/insights/scheduled-value?range=NEXT_4_MONTHS');
      assert.deepEqual([months.unit, months.buckets[0].start], ['MONTH', monthStart(today, 0)]);
      assert.equal((await api('GET', '/insights/scheduled-value?range=NEXT_YEAR')).status, 400);
    },
  );

  await t.test(
    'jobs: recurring vs one-off visits, average job value with a trend, monthly recurring value and top performers',
    async () => {
      const recent = await job('Recent', 5000);
      const recentVisit = await visit(recent.id, shift(today, 1), [users.field.id]);
      await moveTo(recentVisit.id, shift(today, -3));
      const older = await job('Older', 3000);
      const olderVisit = await visit(older.id, shift(today, 1), [users.office.id]);
      await moveTo(olderVisit.id, shift(today, -40));
      const weekly = await job('Weekly', 2500);
      const series = await ok('POST', `/jobs/${weekly.id}/recurrence`, {
        startAt: at(shift(today, 1)),
        endAt: until(shift(today, 1)),
        frequency: 'WEEKLY',
        occurrences: 2,
        assignedUserIds: [users.admin.id],
      });
      await ok('PATCH', `/jobs/${weekly.id}/billing`, { basis: 'PER_VISIT' });
      const weeklyVisits = await db.visit.findMany({
        where: { jobId: weekly.id },
        orderBy: { startAt: 'asc' },
        include: { lineItems: true },
      });
      assert.equal(weeklyVisits.length, 2, JSON.stringify(series).slice(0, 200));
      const perVisit = weeklyVisits[0].lineItems.reduce((sum, line) => sum + line.totalCents, 0);
      await moveTo(weeklyVisits[0].id, shift(today, -2));
      const lastMonthDay = shift(monthStart(today, -1), 14);
      await moveTo(weeklyVisits[1].id, lastMonthDay);
      await db.visit.update({
        where: { id: weeklyVisits[1].id },
        data: { status: 'COMPLETED', completedAt: new Date(at(lastMonthDay)) },
      });
      const insight = await ok('GET', '/insights/jobs');
      const { oneOff, recurring } = insight.recurringVsOneOff;
      // The last 30 days, today included: "Recent" (5000), "Past" from the first case (8000, a week before this week), the
      // first "Split" visit (4501) once this week's Tuesday has come, and one weekly visit.
      const pastInWindow = shift(weekStart, -7) >= shift(today, -29),
        splitStarted = shift(weekStart, 1) <= today;
      assert.ok(pastInWindow);
      assert.deepEqual([oneOff.visits, oneOff.cents], splitStarted ? [3, 17501] : [2, 13000]);
      // Early in a month the 15th of last month is still within the last 30 days, so the second weekly visit counts too.
      const recurringVisits = lastMonthDay >= shift(today, -29) ? 2 : 1;
      assert.deepEqual([recurring.visits, recurring.cents], [recurringVisits, recurringVisits * perVisit]);
      assert.equal(perVisit, 2500, "a per-visit recurring job's visit carries the job's line items");
      const average = insight.averageJobValue.oneOff;
      assert.deepEqual(
        [average.averageCents, average.jobs, average.previousAverageCents],
        pastInWindow ? [6500, 2, 3000] : [5000, 1, 3000],
      );
      assert.equal(average.trendBps, pastInWindow ? 11667 : 6667);
      assert.deepEqual(
        [insight.averageJobValue.recurring.averageCents, insight.averageJobValue.recurring.jobs],
        [2500, 1],
      );
      assert.deepEqual(
        [
          insight.monthlyRecurringValue.month,
          insight.monthlyRecurringValue.cents,
          insight.monthlyRecurringValue.previousCents,
          insight.monthlyRecurringValue.trendBps,
        ],
        [monthStart(today, -1), 2500, 0, null],
      );
      assert.deepEqual([insight.topPerformers.activeUsers, insight.topPerformers.shown], [3, true]);
      assert.deepEqual(
        insight.topPerformers.rows.map((row) => [row.name, row.cents, row.visits]),
        recurringVisits === 2
          ? [
              ['ij-admin', 5000, 2],
              ['ij-field', 5000, 1],
            ]
          : [
              ['ij-field', 5000, 1],
              ['ij-admin', 2500, 1],
            ],
        'visit value in the last 30 days, by assignee',
      );
      await db.user.update({ where: { id: users.field.id }, data: { active: false } });
      try {
        const fewer = await ok('GET', '/insights/jobs');
        assert.deepEqual(
          [fewer.topPerformers.shown, fewer.topPerformers.rows],
          [false, []],
          'hidden below three active users',
        );
      } finally {
        await db.user.update({ where: { id: users.field.id }, data: { active: true } });
      }
    },
  );

  await t.test(
    'profit and loss: completed one-off jobs with profit and the alert, active ones with costs so far; job costing needed',
    async () => {
      // A line item costing 4000 of its 10000: a 60% margin, below a 90% alert.
      const done = await ok('POST', '/jobs', {
        clientId: client.id,
        title: `Done ${suffix}`,
        lineItems: [{ name: 'Install', quantity: 1, unitPriceCents: 10000, unitCostCents: 4000 }],
      });
      await db.job.update({ where: { id: done.id }, data: { status: 'COMPLETED', completedAt: new Date() } });
      await db.company.update({ where: { id: company.id }, data: { profitAlertBps: 9000 } });
      const completed = await ok('GET', '/insights/profit');
      const row = completed.rows.find((item) => item.jobId === done.id);
      assert.ok(row, JSON.stringify(completed.rows));
      assert.deepEqual(
        [
          completed.view,
          completed.profitAlertBps,
          row.revenueCents,
          row.profitPercent === null,
          row.alert?.thresholdBps,
        ],
        ['COMPLETED', 9000, 10000, false, 9000],
      );
      assert.deepEqual(
        [row.costCents, row.profitCents, row.profitPercent, row.alert.below],
        [4000, 6000, 60, true],
        'below the 90% alert',
      );
      await db.company.update({ where: { id: company.id }, data: { profitAlertBps: 5000 } });
      assert.equal(
        (await ok('GET', '/insights/profit')).rows.find((item) => item.jobId === done.id).alert.below,
        false,
        'above a 50% alert',
      );
      const active = await ok('GET', '/insights/profit?view=ACTIVE');
      assert.ok(
        active.rows.length >= 1 &&
          active.rows.every(
            (item) => item.profitPercent === null && item.alert === null && typeof item.costCents === 'number',
          ),
      );
      assert.ok(!active.rows.some((item) => item.jobId === done.id));
      await ok('PUT', `/users/${users.office.id}/permissions`, {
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
          reports: true,
          clientCommunications: false,
          filesAndMedia: false,
        },
      });
      assert.equal(
        (await api('GET', '/insights/profit', undefined, officeCookie)).status,
        403,
        'Reports without Job costing',
      );
      assert.equal(
        (await api('GET', '/insights/jobs', undefined, officeCookie)).status,
        200,
        'the Jobs section needs Reports only',
      );
      for (const route of ['/insights/scheduled-value', '/insights/jobs', '/insights/profit']) {
        assert.equal((await api('GET', route, undefined, fieldCookie)).status, 403, `field ${route}`);
        assert.equal((await api('GET', route, undefined, null)).status, 401, `signed out ${route}`);
      }
    },
  );
});
