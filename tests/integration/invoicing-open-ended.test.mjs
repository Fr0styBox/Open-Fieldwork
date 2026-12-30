// Calendar invoicing plans with no end date keep a year of staff reminders ahead.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const { extendPlan, InvoicingExtensionService } = require('../../apps/api/dist/invoicing/invoicing-extension.js');
const { generateInvoicingWindows, openEndedThrough } = require('../../apps/api/dist/invoicing/invoicing-policy.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Open-ended-invoicing-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100',
  timeZone = 'Asia/Kolkata';
let server,
  logs = '',
  company,
  admin,
  adminCookie,
  client;
const key = () => randomUUID();
async function api(method, path, body, cookie = adminCookie) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    data = raw;
  }
  return { status: response.status, data, headers: response.headers };
}
async function ok(method, path, body, cookie = adminCookie) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
  );
  return result.data;
}
const localDay = (at = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
const plan = (id) => ok('GET', `/jobs/${id}/invoicing-plan`);
async function recurring(basis = 'FIXED_PERIOD') {
  const job = await ok('POST', '/jobs', {
    clientId: client.id,
    title: `Retainer ${key()}`,
    lineItems: [{ name: 'Monthly care', quantity: 1, unitPriceCents: 5000 }],
  });
  await ok('POST', `/jobs/${job.id}/recurrence`, {
    startAt: '2042-05-01T04:30:00Z',
    endAt: '2042-05-01T05:30:00Z',
    frequency: 'WEEKLY',
    occurrences: 2,
    assignedUserIds: [],
  });
  await ok('PATCH', `/jobs/${job.id}/billing`, { basis });
  return job;
}
const calendarReminders = (jobId, planId) =>
  db.invoicingReminder.findMany({
    where: { jobId, planId, source: 'CALENDAR', state: { not: 'CANCELED' } },
    orderBy: { dueDate: 'asc' },
  });

before(async () => {
  company = await db.company.create({ data: { name: `Open-ended invoicing ${suffix}`, currency: 'INR', timeZone } });
  admin = await db.user.create({
    data: {
      name: 'open-ended-admin',
      role: 'ADMIN',
      companyId: company.id,
      passwordHash: await hashPassword(password),
      email: `open-ended-admin-${suffix}@example.invalid`,
    },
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
    if (server.exitCode !== null) throw new Error(`Open-ended invoicing API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Open-ended invoicing API readiness failed: ${logs}`);
  const login = await api('POST', '/auth/login', { email: admin.email, password }, null);
  assert.equal(login.status, 201);
  adminCookie = login.headers.get('set-cookie').split(';')[0];
  client = await ok('POST', '/clients', {
    name: `Retainer client ${suffix}`,
    email: `retainer-${suffix}@example.invalid`,
  });
});
after(async () => {
  await db.outboxEvent.updateMany({
    where: { companyId: company.id, status: 'PENDING' },
    data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
  });
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('invoicing plans with no end date', async (t) => {
  await t.test('a month-end plan with no end date starts with a year of reminders', async () => {
    const job = await recurring(),
      current = await plan(job.id),
      today = localDay();
    const input = { version: current.version, mode: 'MONTH_END', startDate: today };
    const expected = generateInvoicingWindows(
      { mode: 'MONTH_END', startDate: today, endDate: openEndedThrough(today, today) },
      timeZone,
      today,
    ).map((window) => window.dueDate);
    assert.ok(expected.length >= 11 && expected.length <= 13, `about a year of month ends: ${expected.length}`);
    const preview = await ok('POST', `/jobs/${job.id}/invoicing-plan/preview`, input);
    assert.deepEqual(
      preview.dates.map((row) => row.dueDate),
      expected,
    );
    const saved = await ok('PATCH', `/jobs/${job.id}/invoicing-plan`, input);
    assert.deepEqual(
      [saved.mode, saved.endDate, saved.openEnded, saved.generatedThrough],
      ['MONTH_END', null, true, expected.at(-1)],
    );
    assert.deepEqual(
      saved.reminders.filter((row) => row.state === 'OPEN').map((row) => row.dueDate),
      expected,
    );
    assert.equal((await db.jobInvoicingPlan.findUniqueOrThrow({ where: { jobId: job.id } })).endDate, null);
    // A plan without a start, or with a range over five years, is still refused.
    for (const bad of [
      { mode: 'MONTH_END' },
      { mode: 'MONTH_END', startDate: today, endDate: `${Number(today.slice(0, 4)) + 6}${today.slice(4)}` },
    ])
      assert.equal(
        (await api('POST', `/jobs/${job.id}/invoicing-plan/preview`, { version: saved.version, ...bad })).status,
        400,
        JSON.stringify(bad),
      );
  });

  await t.test('the extension adds the windows that come into the year ahead, without gaps, once', async () => {
    const job = await recurring(),
      today = localDay();
    const saved = await ok('PATCH', `/jobs/${job.id}/invoicing-plan`, {
      version: (await plan(job.id)).version,
      mode: 'MONTH_END',
      startDate: today,
    });
    const stored = await db.jobInvoicingPlan.findUniqueOrThrow({ where: { jobId: job.id } });
    const before = await calendarReminders(job.id, stored.id);
    const later = new Date(Date.now() + 75 * 86400000),
      laterDay = localDay(later);
    const expected = generateInvoicingWindows(
      { mode: 'MONTH_END', startDate: today, endDate: openEndedThrough(today, laterDay) },
      timeZone,
      laterDay,
      before.at(-1).coverageEndDate,
      true,
    ).map((window) => window.dueDate);
    assert.ok(expected.length >= 2, `two or three more month ends: ${expected}`);
    assert.equal(await db.serial((tx) => extendPlan(tx, stored.id, later)), expected.length);
    const afterRows = await calendarReminders(job.id, stored.id);
    const added = afterRows.slice(before.length);
    assert.deepEqual(
      added.map((row) => row.dueDate),
      expected,
    );
    assert.equal(
      added[0].coverageStartDate,
      before.at(-1).coverageEndDate,
      'the next window starts where the last one ended',
    );
    assert.deepEqual([...new Set(added.map((row) => row.planVersion))], [stored.version]);
    assert.ok(
      added.every(
        (row) => row.createdById === null && row.sourceKey === `plan:${stored.id}:${stored.version}:${row.dueDate}`,
      ),
      'created by the system, keyed by plan, version and date',
    );
    assert.equal(await db.serial((tx) => extendPlan(tx, stored.id, later)), 0, 'running again adds nothing');
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'invoicing.plan_extended', entityId: job.id },
    });
    assert.deepEqual(
      [audit.actorId, audit.metadata.added, audit.metadata.through],
      [null, expected.length, expected.at(-1)],
    );
    assert.equal((await plan(job.id)).generatedThrough, expected.at(-1));
    assert.equal(saved.openEnded, true);
    // The hourly pass does the same for every open plan of the company; this one has nothing more to add now.
    const service = new InvoicingExtensionService(db);
    assert.ok((await service.extendOnce(later, company.id)) >= 0);
    assert.equal((await calendarReminders(job.id, stored.id)).length, afterRows.length);
  });

  await t.test('a custom rule keeps its rhythm, and other coverage of the job is never billed twice', async () => {
    const job = await recurring(),
      today = localDay();
    const custom = { unit: 'WEEK', interval: 2, weekdays: [1] };
    const saved = await ok('PATCH', `/jobs/${job.id}/invoicing-plan`, {
      version: (await plan(job.id)).version,
      mode: 'CUSTOM',
      startDate: today,
      custom,
      includePast: true,
    });
    const stored = await db.jobInvoicingPlan.findUniqueOrThrow({ where: { jobId: job.id } });
    const first = await calendarReminders(job.id, stored.id);
    assert.ok(first.length >= 25 && first.length <= 27, `about 26 fortnightly reminders: ${first.length}`);
    const gaps = first
      .slice(1)
      .map((row, index) => (Date.parse(row.dueDate) - Date.parse(first[index].dueDate)) / 86400000);
    assert.deepEqual([...new Set(gaps)], [14], 'every second Monday');
    // A manual period reminder covering the next fortnight after the year keeps that window out of the extension.
    const later = new Date(Date.now() + 30 * 86400000),
      laterDay = localDay(later);
    const next = generateInvoicingWindows(
      { mode: 'CUSTOM', startDate: today, endDate: openEndedThrough(today, laterDay), custom },
      timeZone,
      laterDay,
      first.at(-1).coverageEndDate,
      true,
    );
    assert.ok(next.length >= 2, JSON.stringify(next.map((window) => window.dueDate)));
    await ok('POST', '/invoicing-reminders', {
      jobId: job.id,
      dueDate: next[0].dueDate,
      coverage: 'PERIOD',
      coverageStartDate: next[0].coverageStartDate,
      coverageEndDate: next[0].coverageEndDate,
      idempotencyKey: key(),
    });
    const added = await db.serial((tx) => extendPlan(tx, stored.id, later));
    assert.equal(added, next.length - 1, 'the window a manual reminder covers is left out');
    const keys = (await calendarReminders(job.id, stored.id)).map((row) => row.dueDate);
    assert.ok(!keys.includes(next[0].dueDate) && keys.includes(next[1].dueDate));
    assert.equal(saved.mode, 'CUSTOM');
  });

  await t.test('an end date stops the extension, and so does completing or archiving the job', async () => {
    const job = await recurring(),
      today = localDay();
    await ok('PATCH', `/jobs/${job.id}/invoicing-plan`, {
      version: (await plan(job.id)).version,
      mode: 'MONTH_END',
      startDate: today,
    });
    const endDate = generateInvoicingWindows(
      { mode: 'MONTH_END', startDate: today, endDate: openEndedThrough(today, today) },
      timeZone,
      today,
    )[2].dueDate;
    const finite = await ok('PATCH', `/jobs/${job.id}/invoicing-plan`, {
      version: (await plan(job.id)).version,
      mode: 'MONTH_END',
      startDate: today,
      endDate,
    });
    assert.deepEqual([finite.openEnded, finite.endDate], [false, endDate]);
    assert.ok(
      finite.reminders.filter((row) => row.state === 'OPEN').every((row) => row.dueDate <= endDate),
      'nothing open after the new end',
    );
    const stored = await db.jobInvoicingPlan.findUniqueOrThrow({ where: { jobId: job.id } });
    assert.equal(
      await db.serial((tx) => extendPlan(tx, stored.id, new Date(Date.now() + 400 * 86400000))),
      0,
      'a plan with an end date is not extended',
    );
    // Back to no end date, then the job is completed.
    const reopened = await ok('PATCH', `/jobs/${job.id}/invoicing-plan`, {
      version: finite.version,
      mode: 'MONTH_END',
      startDate: today,
    });
    assert.equal(reopened.openEnded, true);
    await db.job.update({ where: { id: job.id }, data: { status: 'COMPLETED' } });
    const again = await db.jobInvoicingPlan.findUniqueOrThrow({ where: { jobId: job.id } });
    assert.equal(
      await db.serial((tx) => extendPlan(tx, again.id, new Date(Date.now() + 120 * 86400000))),
      0,
      'a completed job is not extended',
    );
  });
});
