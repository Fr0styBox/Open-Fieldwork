import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaClient } = require('@prisma/client');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
if (!/^\/open_fieldwork_test(_\d+)?$/.test(new URL(process.env.DATABASE_URL).pathname))
  throw new Error('Time tests only run against open_fieldwork_test');
const db = new PrismaClient();
const suffix = randomUUID().slice(0, 8);
const password = `Time-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`;
const origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  otherCompany,
  admin,
  office,
  field,
  coworker,
  otherAdmin;
let adminCookie, officeCookie, fieldCookie, coworkerCookie, otherCookie, client, job, visit, request, assessment;

async function api(method, path, body, cookie = adminCookie) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: await response.json(), headers: response.headers };
}
async function ok(method, path, body, cookie = adminCookie) {
  const response = await api(method, path, body, cookie);
  assert.ok(
    response.status >= 200 && response.status < 300,
    `${method} ${path}: ${response.status} ${JSON.stringify(response.data)}`,
  );
  return response.data;
}
async function login(user) {
  const response = await api('POST', '/auth/login', { email: user.email, password }, null);
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}
before(async () => {
  company = await db.company.create({
    data: { name: `Time verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  otherCompany = await db.company.create({ data: { name: `Time isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  async function user(name, role, companyId = company.id) {
    return db.user.create({
      data: { companyId, name, role, email: `${name}-${suffix}@example.invalid`, passwordHash, hourlyCostCents: 3600 },
    });
  }
  [admin, office, field, coworker, otherAdmin] = await Promise.all([
    user('time-admin', 'ADMIN'),
    user('time-office', 'OFFICE'),
    user('time-field', 'FIELD'),
    user('time-coworker', 'FIELD'),
    user('time-other', 'ADMIN', otherCompany.id),
  ]);
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: process.env,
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
  for (let attempt = 0; attempt < 240; attempt++) {
    if (server.exitCode !== null) throw new Error(`Time test API exited: ${logs}`);
    try {
      if ((await fetch(base + '/health')).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(250);
  }
  assert.ok(ready, `Time test API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, coworkerCookie, otherCookie] = await Promise.all(
    [admin, office, field, coworker, otherAdmin].map(login),
  );
  client = await ok('POST', '/clients', { name: `Timer client ${suffix}` });
  job = await ok('POST', '/jobs', {
    clientId: client.id,
    title: 'Persistent timer verification',
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 10000 }],
  });
  visit = await ok('POST', `/jobs/${job.id}/visits`, {
    startAt: '2039-01-10T04:30:00.000Z',
    endAt: '2039-01-10T05:30:00.000Z',
    assignedUserIds: [field.id],
  });
  request = await ok('POST', '/requests', { clientId: client.id, title: 'Assessment time verification' });
  assessment = await ok('POST', `/requests/${request.id}/assessment`, {
    startAt: '2039-01-11T04:30:00.000Z',
    endAt: '2039-01-11T05:30:00.000Z',
    assignedUserIds: [field.id],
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

let categories, customCategory, categoryEntry, firstTimer, secondTimer;
const category = (code) => {
  const result = categories.find((item) => item.code === code);
  assert.ok(result, `Missing ${code} category`);
  return result;
};
const key = () => randomUUID();
const dayQuery = (date, userId = field.id, view = 'day') => `/timesheets?date=${date}&view=${view}&userId=${userId}`;

test('time configuration, historical labels and role boundaries', async (t) => {
  await t.test("default activities are company scoped and settings need everyone's timesheets", async () => {
    categories = await ok('GET', '/time-categories', undefined, fieldCookie);
    for (const code of ['JOB', 'VISIT', 'ASSESSMENT', 'GENERAL', 'DRIVING', 'OFFICE', 'SUPPLIES', 'BREAK'])
      category(code);
    assert.equal(category('BREAK').payable, false);
    assert.equal(category('GENERAL').payable, true);
    const otherCategories = await ok('GET', '/time-categories', undefined, otherCookie);
    assert.ok(otherCategories.every((item) => !categories.some((own) => own.id === item.id)));
    const settings = await ok('GET', '/time-settings');
    assert.equal(
      (await api('PATCH', '/time-settings', { version: settings.version, weekStartsOn: 1 }, fieldCookie)).status,
      403,
    );
    // Changing settings needs the "Manage everyone's timesheets, timesheet settings and pay periods"
    // permission: an office user with own time only is refused; one with everyone's timesheets
    // (the default office preset) changes the settings.
    const ownTimeOffice = await db.user.create({
      data: {
        companyId: company.id,
        name: 'time-office-own',
        role: 'OFFICE',
        email: `time-office-own-${suffix}@example.invalid`,
        passwordHash: await hashPassword(password),
      },
    });
    await ok('PUT', `/users/${ownTimeOffice.id}/permissions`, {
      permissions: {
        clients: 'EDIT',
        requests: 'EDIT',
        quotes: 'EDIT',
        jobs: 'EDIT',
        invoices: 'EDIT',
        schedule: 'EDIT_ALL',
        timesheets: 'OWN',
        showPricing: true,
        payments: true,
        jobCosting: false,
        reports: false,
        clientCommunications: true,
      },
    });
    const ownTimeCookie = await login(ownTimeOffice);
    assert.equal(
      (await api('PATCH', '/time-settings', { version: settings.version, weekStartsOn: 1 }, ownTimeCookie)).status,
      403,
    );
    assert.equal((await api('POST', '/time-categories', { name: 'Own time only' }, ownTimeCookie)).status, 403);
    assert.equal(
      (
        await api(
          'PATCH',
          `/time-categories/${category('OFFICE').id}`,
          { version: category('OFFICE').version, name: 'Desk' },
          ownTimeCookie,
        )
      ).status,
      403,
    );
    const changed = await ok(
      'PATCH',
      '/time-settings',
      { version: settings.version, weekStartsOn: 1, displayFormat: 'DECIMAL' },
      officeCookie,
    );
    assert.equal(changed.weekStartsOn, 1);
    assert.equal(changed.displayFormat, 'DECIMAL');
    assert.equal((await api('PATCH', '/time-settings', { version: settings.version, weekStartsOn: 6 })).status, 409);
    assert.equal((await api('POST', '/time-categories', { name: 'Unauthorized' }, fieldCookie)).status, 403);
    assert.ok(
      [400, 409].includes(
        (
          await api('PATCH', `/time-categories/${category('GENERAL').id}`, {
            version: category('GENERAL').version,
            active: false,
          })
        ).status,
      ),
    );
  });
  await t.test('custom labels have a six-label bound and historical entries retain their original name', async () => {
    customCategory = await ok('POST', '/time-categories', { name: 'Equipment maintenance' });
    categoryEntry = await ok(
      'POST',
      '/time-entries',
      {
        categoryId: customCategory.id,
        startedAt: '2024-01-02T03:30:00.000Z',
        endedAt: '2024-01-02T03:31:01.000Z',
        note: 'Original label snapshot',
      },
      fieldCookie,
    );
    assert.equal(categoryEntry.categoryName, 'Equipment maintenance');
    assert.equal(categoryEntry.durationSeconds, 61);
    const renamed = await ok('PATCH', `/time-categories/${customCategory.id}`, {
      version: customCategory.version,
      name: 'Workshop maintenance',
    });
    customCategory = renamed;
    const sheet = await ok('GET', dayQuery('2024-01-02'));
    assert.equal(sheet.entries.find((item) => item.id === categoryEntry.id).categoryName, 'Equipment maintenance');
    // Custom labels only; blank clears.
    const detailed = await ok(
      'PATCH',
      `/time-categories/${customCategory.id}`,
      { version: customCategory.version, description: '  Servicing mowers and trimmers ', icon: 'wrench' },
      officeCookie,
    );
    assert.deepEqual(
      [detailed.description, detailed.icon, detailed.name],
      ['Servicing mowers and trimmers', 'wrench', 'Workshop maintenance'],
    );
    assert.equal(
      (await api('PATCH', `/time-categories/${customCategory.id}`, { version: detailed.version, icon: 'rocket' }))
        .status,
      400,
    );
    assert.equal(
      (
        await api('PATCH', `/time-categories/${customCategory.id}`, {
          version: detailed.version,
          description: 'x'.repeat(201),
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await api('PATCH', `/time-categories/${category('OFFICE').id}`, {
          version: category('OFFICE').version,
          icon: 'phone',
        })
      ).status,
      400,
      'built-in activities have no icon',
    );
    assert.equal(
      (
        await api('PATCH', `/time-categories/${category('OFFICE').id}`, {
          version: category('OFFICE').version,
          description: 'Desk work',
        })
      ).status,
      400,
      'or description',
    );
    const cleared = await ok('PATCH', `/time-categories/${customCategory.id}`, {
      version: detailed.version,
      description: ' ',
      icon: null,
    });
    assert.deepEqual([cleared.description, cleared.icon], [null, null]);
    customCategory = await ok('PATCH', `/time-categories/${customCategory.id}`, {
      version: cleared.version,
      description: 'Servicing mowers and trimmers',
      icon: 'wrench',
    });
    assert.equal(
      (await ok('GET', '/time-categories', undefined, fieldCookie)).find((item) => item.id === customCategory.id)
        .description,
      'Servicing mowers and trimmers',
      'field users see the description when choosing',
    );
    const second = await ok(
      'POST',
      '/time-categories',
      { name: 'Custom activity 2', description: 'Loading the van', icon: 'truck' },
      officeCookie,
    );
    assert.deepEqual([second.description, second.icon], ['Loading the van', 'truck']);
    assert.equal(
      (await db.auditLog.findFirstOrThrow({ where: { action: 'time.category.created', entityId: second.id } })).actorId,
      office.id,
    );
    for (let number = 3; number <= 6; number++)
      await ok('POST', '/time-categories', { name: `Custom activity ${number}` });
    assert.ok([400, 409].includes((await api('POST', '/time-categories', { name: 'Seventh activity' })).status));
    assert.equal(
      (await api('PATCH', `/time-categories/${categoryEntry.categoryId}`, { version: 1, name: 'Stale edit' })).status,
      409,
    );
    assert.ok(
      [400, 404].includes(
        (
          await api(
            'POST',
            '/time-entries',
            {
              categoryId: (await ok('GET', '/time-categories', undefined, otherCookie))[0].id,
              startedAt: '2024-01-02T04:30:00.000Z',
              endedAt: '2024-01-02T04:31:00.000Z',
            },
            fieldCookie,
          )
        ).status,
      ),
    );
  });
});

test('persistent timer switching, concurrency and work authorization', async (t) => {
  let firstKey;
  await t.test('same start key creates one assigned-visit timer and survives an API process restart', async () => {
    firstKey = key();
    const input = {
      categoryId: category('VISIT').id,
      visitId: visit.id,
      expectedActiveId: null,
      idempotencyKey: firstKey,
    };
    assert.equal((await api('POST', '/timers/start', { ...input, idempotencyKey: key() }, coworkerCookie)).status, 400);
    assert.ok(
      [400, 404].includes(
        (await api('POST', '/timers/start', { ...input, idempotencyKey: key() }, otherCookie)).status,
      ),
    );
    assert.equal((await api('GET', `/timers/active?userId=${field.id}`, undefined, coworkerCookie)).status, 403);
    const starts = await Promise.all([
      ok('POST', '/timers/start', input, fieldCookie),
      ok('POST', '/timers/start', input, fieldCookie),
    ]);
    firstTimer = starts[0].entry;
    assert.equal(firstTimer.id, starts[1].entry.id);
    assert.equal(firstTimer.jobId, job.id);
    assert.equal(firstTimer.visitId, visit.id);
    assert.equal(firstTimer.endedAt, null);
    assert.equal(firstTimer.hourlyCostCents, undefined);
    assert.equal(firstTimer.costCents, undefined);
    const exit = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exit;
    logs = '';
    server = spawn(process.execPath, ['apps/api/dist/main.js'], {
      env: process.env,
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
    for (let attempt = 0; attempt < 240; attempt++) {
      if (server.exitCode !== null) throw new Error(`Restart failed: ${logs}`);
      try {
        if ((await fetch(base + '/health')).ok) {
          ready = true;
          break;
        }
      } catch {}
      await delay(250);
    }
    assert.ok(ready, logs);
    const recovered = await ok('GET', '/timers/active', undefined, fieldCookie);
    assert.equal(recovered.entry.id, firstTimer.id);
    assert.equal(recovered.entry.startedAt, firstTimer.startedAt);
    assert.ok(recovered.entry.elapsedSeconds >= 0);
  });
  await t.test(
    'manual overlap is rejected and switching uses one boundary without rewriting wage snapshots',
    async () => {
      const now = new Date();
      assert.equal(
        (
          await api(
            'POST',
            '/time-entries',
            {
              jobId: job.id,
              startedAt: new Date(Date.parse(firstTimer.startedAt) - 1000).toISOString(),
              endedAt: now.toISOString(),
            },
            fieldCookie,
          )
        ).status,
        409,
      );
      await ok('PATCH', `/users/${field.id}`, { hourlyCostCents: 7200 });
      // A rate change must not alter the already-running entry's wage snapshot.
      fieldCookie = await login(field);
      const switched = await ok(
        'POST',
        '/timers/start',
        {
          categoryId: category('BREAK').id,
          expectedActiveId: firstTimer.id,
          idempotencyKey: key(),
        },
        fieldCookie,
      );
      secondTimer = switched.entry;
      assert.equal(switched.stoppedEntry.id, firstTimer.id);
      assert.equal(switched.stoppedEntry.endedAt, secondTimer.startedAt);
      assert.equal(secondTimer.payable, false);
      const persistedFirst = await db.timeEntry.findUnique({ where: { id: firstTimer.id } });
      assert.equal(persistedFirst.hourlyCostCents, 3600);
      assert.ok(persistedFirst.durationSeconds >= 0);
      const replay = await ok(
        'POST',
        '/timers/start',
        {
          categoryId: category('VISIT').id,
          visitId: visit.id,
          expectedActiveId: null,
          idempotencyKey: firstKey,
        },
        fieldCookie,
      );
      assert.equal(replay.entry.id, firstTimer.id);
      assert.ok(replay.entry.endedAt);
      assert.equal((await ok('GET', '/timers/active', undefined, fieldCookie)).entry.id, secondTimer.id);
      assert.equal(
        (
          await api(
            'POST',
            '/timers/start',
            {
              categoryId: category('GENERAL').id,
              expectedActiveId: firstTimer.id,
              idempotencyKey: key(),
            },
            fieldCookie,
          )
        ).status,
        409,
      );
      await ok('POST', `/timers/${firstTimer.id}/stop`, { idempotencyKey: key() }, fieldCookie);
      assert.equal((await ok('GET', '/timers/active', undefined, fieldCookie)).entry.id, secondTimer.id);
    },
  );
  await t.test('a current timer allows notes/start edits but prevents category changes and deletion', async () => {
    const changed = await ok(
      'PATCH',
      `/time-entries/${secondTimer.id}`,
      { version: secondTimer.version, note: 'Unpaid break' },
      fieldCookie,
    );
    secondTimer = changed;
    assert.equal(
      (
        await api(
          'PATCH',
          `/time-entries/${secondTimer.id}`,
          { version: secondTimer.version, categoryId: category('GENERAL').id },
          fieldCookie,
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await api(
          'POST',
          `/time-entries/${secondTimer.id}/delete`,
          { version: secondTimer.version, idempotencyKey: key() },
          fieldCookie,
        )
      ).status,
      403,
    );
    const stopKey = key();
    const stops = await Promise.all([
      ok('POST', `/timers/${secondTimer.id}/stop`, { idempotencyKey: stopKey }, fieldCookie),
      ok('POST', `/timers/${secondTimer.id}/stop`, { idempotencyKey: stopKey }, fieldCookie),
    ]);
    assert.equal(stops[0].entry.endedAt, stops[1].entry.endedAt);
    assert.equal((await ok('GET', '/timers/active', undefined, fieldCookie)).entry, null);
    const stoppedBreak = await db.timeEntry.findUnique({ where: { id: secondTimer.id } });
    assert.equal(stoppedBreak.payable, false);
    const report = await ok('GET', '/reports');
    const storedWork = await db.timeEntry.findUnique({ where: { id: firstTimer.id } });
    assert.equal(
      report.jobs.find((item) => item.id === job.id).laborCostCents,
      Math.round((storedWork.durationSeconds * 3600) / 3600),
    );
  });
  await t.test('different start keys from the same stale device state cannot create two live timers', async () => {
    const attempts = await Promise.all(
      ['GENERAL', 'DRIVING'].map((code) =>
        api(
          'POST',
          '/timers/start',
          {
            categoryId: category(code).id,
            expectedActiveId: null,
            idempotencyKey: key(),
          },
          fieldCookie,
        ),
      ),
    );
    assert.deepEqual(attempts.map((item) => item.status).sort(), [201, 409]);
    const active = attempts.find((item) => item.status === 201).data.entry;
    assert.equal(
      await db.timeEntry.count({ where: { companyId: company.id, userId: field.id, endedAt: null, deletedAt: null } }),
      1,
    );
    const otherEmployee = await ok(
      'POST',
      '/timers/start',
      { categoryId: category('GENERAL').id, expectedActiveId: null, idempotencyKey: key() },
      coworkerCookie,
    );
    assert.equal((await ok('GET', '/timers/active', undefined, coworkerCookie)).entry.id, otherEmployee.entry.id);
    await ok('POST', `/timers/${active.id}/stop`, { idempotencyKey: key() }, fieldCookie);
    await ok('POST', `/timers/${otherEmployee.entry.id}/stop`, { idempotencyKey: key() }, coworkerCookie);
  });
  await t.test('assessment timers preserve their separate work reference and ownership', async () => {
    const input = {
      categoryId: category('ASSESSMENT').id,
      assessmentId: assessment.id,
      expectedActiveId: null,
      idempotencyKey: key(),
    };
    assert.equal((await api('POST', '/timers/start', input, coworkerCookie)).status, 400);
    const started = await ok('POST', '/timers/start', input, fieldCookie);
    assert.equal(started.entry.assessmentId, assessment.id);
    assert.equal(started.entry.jobId, null);
    await ok('POST', `/timers/${started.entry.id}/stop`, { idempotencyKey: key() }, fieldCookie);
    assert.equal(
      (await api('GET', `/time-entries/${started.entry.id}/history`, undefined, coworkerCookie)).status,
      404,
    );
    assert.equal((await api('GET', `/time-entries/${started.entry.id}/history`, undefined, otherCookie)).status, 404);
  });
});

test('time edits, approval and payroll confirmation preserve audit and cost boundaries', async (t) => {
  let manual, approved, directPaid;
  await t.test("supervisors can record another employee's time; own-time users cannot reassign it", async () => {
    const input = {
      userId: coworker.id,
      jobId: job.id,
      categoryId: category('JOB').id,
      startedAt: '2024-02-01T04:30:00.000Z',
      endedAt: '2024-02-01T05:30:00.000Z',
      note: 'Review fixture',
    };
    assert.equal((await api('POST', '/time-entries', input, fieldCookie)).status, 403);
    assert.equal((await api('POST', '/time-entries', { ...input, userId: otherAdmin.id }, officeCookie)).status, 404);
    manual = await ok('POST', '/time-entries', input, officeCookie);
    assert.equal(manual.userId, coworker.id);
    assert.equal(manual.durationSeconds, 3600);
    assert.equal(manual.hourlyCostCents, 3600);
    assert.equal(manual.status, 'UNAPPROVED');
    const changed = await ok(
      'PATCH',
      `/time-entries/${manual.id}`,
      { version: manual.version, note: 'Verified work notes' },
      coworkerCookie,
    );
    assert.equal(changed.note, 'Verified work notes');
    assert.equal(changed.hourlyCostCents, undefined);
    assert.equal(
      (
        await api(
          'PATCH',
          `/time-entries/${manual.id}`,
          { version: manual.version, note: 'Stale change' },
          coworkerCookie,
        )
      ).status,
      409,
    );
    manual = changed;
    assert.equal(
      (await api('PATCH', `/time-entries/${manual.id}`, { version: manual.version, userId: field.id }, coworkerCookie))
        .status,
      403,
    );
    assert.equal(
      (await api('PATCH', `/time-entries/${manual.id}`, { version: manual.version, hourlyCostCents: 1 }, officeCookie))
        .status,
      400,
    );
    const ownHistory = await ok('GET', `/time-entries/${manual.id}/history`, undefined, coworkerCookie);
    assert.ok(ownHistory.items.length >= 2);
    assert.ok(
      ownHistory.items.some(
        (item) => item.before?.note === 'Review fixture' && item.after?.note === 'Verified work notes',
      ),
    );
    assert.equal(JSON.stringify(ownHistory).includes('hourlyCostCents'), false);
    assert.equal(JSON.stringify(ownHistory).includes('costCents'), false);
  });
  await t.test('approval is supervisor-only and approved entries remain editable only by supervisors', async () => {
    const input = { userIds: [coworker.id], throughDate: '2024-02-01', idempotencyKey: key() };
    assert.equal((await api('POST', '/timesheets/approve', input, coworkerCookie)).status, 403);
    assert.equal(
      (
        await api(
          'POST',
          '/timesheets/approve',
          { ...input, userIds: [otherAdmin.id], idempotencyKey: key() },
          officeCookie,
        )
      ).status,
      404,
    );
    const result = await ok('POST', '/timesheets/approve', input, officeCookie);
    assert.equal(result.updatedCount, 1);
    assert.equal((await ok('POST', '/timesheets/approve', input, officeCookie)).updatedCount, 1);
    approved = (await ok('GET', dayQuery('2024-02-01', coworker.id))).entries.find((item) => item.id === manual.id);
    assert.equal(approved.status, 'APPROVED');
    assert.ok(approved.approvedAt);
    assert.equal(
      (
        await api(
          'PATCH',
          `/time-entries/${manual.id}`,
          { version: approved.version, note: 'Unapproved employee edit' },
          coworkerCookie,
        )
      ).status,
      403,
    );
    const supervisorEdit = await ok(
      'PATCH',
      `/time-entries/${manual.id}`,
      { version: approved.version, note: 'Supervisor correction' },
      officeCookie,
    );
    assert.equal(supervisorEdit.status, 'APPROVED');
    assert.equal(supervisorEdit.hourlyCostCents, 3600);
    approved = supervisorEdit;
  });
  await t.test('administrative payroll confirmation is idempotent and also approves unapproved entries', async () => {
    directPaid = await ok(
      'POST',
      '/time-entries',
      {
        userId: coworker.id,
        categoryId: category('GENERAL').id,
        startedAt: '2024-02-02T04:30:00.000Z',
        endedAt: '2024-02-02T04:45:00.000Z',
      },
      officeCookie,
    );
    const input = { userIds: [coworker.id], throughDate: '2024-02-02', idempotencyKey: key() };
    assert.equal((await api('POST', '/timesheets/confirm-payroll', input, officeCookie)).status, 403);
    assert.equal((await api('POST', '/timesheets/confirm-payroll', input, coworkerCookie)).status, 403);
    const results = await Promise.all([
      ok('POST', '/timesheets/confirm-payroll', input),
      ok('POST', '/timesheets/confirm-payroll', input),
    ]);
    assert.equal(results[0].updatedCount, 2);
    assert.deepEqual(results[0], results[1]);
    const sheet = await ok('GET', dayQuery('2024-02-02', coworker.id));
    directPaid = sheet.entries.find((item) => item.id === directPaid.id);
    assert.equal(directPaid.status, 'PAID');
    assert.ok(directPaid.approvedAt && directPaid.paidAt);
    assert.equal(
      (
        await api(
          'PATCH',
          `/time-entries/${directPaid.id}`,
          { version: directPaid.version, note: 'Rewrite paid history' },
          officeCookie,
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await api(
          'POST',
          `/time-entries/${directPaid.id}/delete`,
          { version: directPaid.version, idempotencyKey: key() },
          officeCookie,
        )
      ).status,
      403,
    );
  });
  await t.test(
    'paid correction retains deleted history while removing the entry from labor and timesheet totals',
    async () => {
      const paid = (await ok('GET', dayQuery('2024-02-01', coworker.id))).entries.find((item) => item.id === manual.id);
      const beforeReport = await ok('GET', '/reports');
      const laborBefore = beforeReport.jobs.find((item) => item.id === job.id).laborCostCents;
      const input = { version: paid.version, idempotencyKey: key() };
      await ok('POST', `/time-entries/${paid.id}/delete`, input);
      await ok('POST', `/time-entries/${paid.id}/delete`, input);
      const stored = await db.timeEntry.findUnique({ where: { id: paid.id } });
      assert.ok(stored.deletedAt);
      assert.equal(stored.durationSeconds, 3600);
      assert.equal(stored.hourlyCostCents, 3600);
      assert.equal(stored.status, 'PAID');
      const remaining = await ok('GET', dayQuery('2024-02-01', coworker.id));
      assert.equal(
        remaining.entries.some((item) => item.id === paid.id),
        false,
      );
      assert.equal(remaining.totals.payableSeconds, 0);
      const afterReport = await ok('GET', '/reports');
      assert.equal(afterReport.jobs.find((item) => item.id === job.id).laborCostCents, laborBefore - 3600);
      const history = await ok('GET', `/time-entries/${paid.id}/history`);
      assert.ok(history.items.some((item) => item.action.includes('delet')));
      assert.equal((await api('GET', `/time-entries/${paid.id}/history`, undefined, otherCookie)).status, 404);
    },
  );
});

test('calendar allocation, unpaid breaks and retained historical records', async (t) => {
  await t.test('overnight entries conserve seconds and payroll cutoff includes the exact boundary only', async () => {
    const entry = await ok(
      'POST',
      '/time-entries',
      {
        categoryId: category('GENERAL').id,
        startedAt: '2024-03-10T18:29:59.400Z',
        endedAt: '2024-03-10T18:30:00.600Z',
      },
      fieldCookie,
    );
    assert.equal(entry.durationSeconds, 1);
    const first = await ok('GET', dayQuery('2024-03-10'));
    const second = await ok('GET', dayQuery('2024-03-11'));
    assert.equal(first.totals.payableSeconds + second.totals.payableSeconds, 1);
    const exact = await ok('POST', '/time-entries', {
      userId: office.id,
      categoryId: category('GENERAL').id,
      startedAt: '2024-03-10T18:29:00.000Z',
      endedAt: '2024-03-10T18:30:00.000Z',
    });
    const afterBoundary = await ok('POST', '/time-entries', {
      userId: admin.id,
      categoryId: category('GENERAL').id,
      startedAt: '2024-03-10T18:29:00.000Z',
      endedAt: '2024-03-10T18:30:00.001Z',
    });
    const review = await ok(
      'POST',
      '/timesheets/approve',
      { userIds: [office.id, admin.id], throughDate: '2024-03-10', idempotencyKey: key() },
      officeCookie,
    );
    assert.equal(review.updatedCount, 1);
    assert.equal((await db.timeEntry.findUnique({ where: { id: exact.id } })).status, 'APPROVED');
    assert.equal((await db.timeEntry.findUnique({ where: { id: afterBoundary.id } })).status, 'UNAPPROVED');
  });
  await t.test('legacy rounded duration and wages survive a notes-only correction', async () => {
    const entry = await ok(
      'POST',
      '/time-entries',
      {
        categoryId: category('GENERAL').id,
        startedAt: '2024-04-01T04:30:00.000Z',
        endedAt: '2024-04-01T04:30:01.600Z',
      },
      fieldCookie,
    );
    // Emulate a migrated entry from the original nearest-second rounding policy.
    await db.timeEntry.update({ where: { id: entry.id }, data: { durationSeconds: 2, hourlyCostCents: 3600 } });
    assert.equal((await ok('GET', dayQuery('2024-04-01'))).totals.payableSeconds, 2);
    const changed = await ok(
      'PATCH',
      `/time-entries/${entry.id}`,
      { version: entry.version, note: 'Historical note correction' },
      officeCookie,
    );
    assert.equal(changed.durationSeconds, 2);
    assert.equal(changed.hourlyCostCents, 3600);
    assert.equal(changed.costCents, 2);
  });
  await t.test('a timer left running for more than 24 hours can still be stopped', async () => {
    const started = await ok('POST', '/timers/start', {
      userId: office.id,
      categoryId: category('GENERAL').id,
      expectedActiveId: null,
      idempotencyKey: key(),
    });
    const priorStart = new Date(Date.now() - 48 * 3600000).toISOString();
    await ok(
      'PATCH',
      `/time-entries/${started.entry.id}`,
      { version: started.entry.version, startedAt: priorStart },
      officeCookie,
    );
    const stopped = await ok('POST', `/timers/${started.entry.id}/stop`, { idempotencyKey: key() }, officeCookie);
    assert.ok(stopped.entry.durationSeconds >= 48 * 3600);
    assert.equal(stopped.entry.isRunning, false);
    const current = await ok('GET', '/timers/active', undefined, officeCookie);
    assert.equal(current.entry, null);
  });
  await t.test('stopped breaks can be corrected but remain excluded from payable totals', async () => {
    assert.equal(
      (
        await api(
          'POST',
          '/time-entries',
          {
            categoryId: category('BREAK').id,
            startedAt: '2024-05-01T04:30:00.000Z',
            endedAt: '2024-05-01T04:45:00.000Z',
          },
          fieldCookie,
        )
      ).status,
      400,
    );
    const started = await ok(
      'POST',
      '/timers/start',
      { categoryId: category('BREAK').id, expectedActiveId: null, idempotencyKey: key() },
      fieldCookie,
    );
    const stopped = await ok('POST', `/timers/${started.entry.id}/stop`, { idempotencyKey: key() }, fieldCookie);
    const changed = await ok(
      'PATCH',
      `/time-entries/${stopped.entry.id}`,
      {
        version: stopped.entry.version,
        startedAt: '2024-05-01T04:30:00.000Z',
        endedAt: '2024-05-01T04:45:00.000Z',
      },
      fieldCookie,
    );
    assert.equal(changed.payable, false);
    const sheet = await ok('GET', dayQuery('2024-05-01'));
    assert.equal(sheet.totals.totalSeconds, 900);
    assert.equal(sheet.totals.unpaidSeconds, 900);
    assert.equal(sheet.totals.payableSeconds, 0);
    assert.equal(sheet.entries.find((item) => item.id === changed.id).costCents, 0);
  });
  await t.test('company-local weeks handle daylight saving and inactive staff retain historical totals', async () => {
    await db.company.update({ where: { id: company.id }, data: { timeZone: 'America/New_York' } });
    try {
      const entry = await ok(
        'POST',
        '/time-entries',
        {
          userId: coworker.id,
          categoryId: category('GENERAL').id,
          startedAt: '2024-03-10T05:00:00.000Z',
          endedAt: '2024-03-11T04:00:00.000Z',
        },
        officeCookie,
      );
      assert.equal(entry.durationSeconds, 23 * 3600);
      const day = await ok('GET', dayQuery('2024-03-10', coworker.id));
      assert.equal(day.from, '2024-03-10T05:00:00.000Z');
      assert.equal(day.to, '2024-03-11T04:00:00.000Z');
      assert.equal(day.totals.payableSeconds, 23 * 3600);
      const week = await ok('GET', dayQuery('2024-03-10', coworker.id, 'week'));
      assert.deepEqual(week.days, [
        '2024-03-04',
        '2024-03-05',
        '2024-03-06',
        '2024-03-07',
        '2024-03-08',
        '2024-03-09',
        '2024-03-10',
      ]);
      assert.equal(week.totals.payableSeconds, day.totals.payableSeconds);
      await db.user.update({ where: { id: coworker.id }, data: { active: false } });
      const team = await ok('GET', '/timesheets?date=2024-03-10&view=day');
      assert.equal(team.users.find((item) => item.id === coworker.id).payableSeconds, 23 * 3600);
    } finally {
      await db.company.update({ where: { id: company.id }, data: { timeZone: 'Asia/Kolkata' } });
      await db.user.update({ where: { id: coworker.id }, data: { active: true } });
    }
    assert.equal((await api('GET', '/timesheets?date=2024-02-30&view=day')).status, 400);
  });
  await t.test(
    'an exactly zero-length stopped timer occupies no interval while positive overlaps remain blocked',
    async () => {
      const started = await ok(
        'POST',
        '/timers/start',
        { categoryId: category('GENERAL').id, expectedActiveId: null, idempotencyKey: key() },
        fieldCookie,
      );
      const stopped = await ok('POST', `/timers/${started.entry.id}/stop`, { idempotencyKey: key() }, fieldCookie);
      const instant = '2024-06-01T04:30:00.000Z';
      const zero = await ok(
        'PATCH',
        `/time-entries/${stopped.entry.id}`,
        { version: stopped.entry.version, startedAt: instant, endedAt: instant },
        fieldCookie,
      );
      assert.equal(zero.durationSeconds, 0);
      const body = {
        categoryId: category('GENERAL').id,
        startedAt: '2024-06-01T04:29:00.000Z',
        endedAt: '2024-06-01T04:31:00.000Z',
      };
      const surrounding = await ok('POST', '/time-entries', body, fieldCookie);
      assert.equal(surrounding.durationSeconds, 120);
      assert.equal((await api('POST', '/time-entries', body, fieldCookie)).status, 409);
      assert.equal((await ok('GET', dayQuery('2024-06-01'))).totals.payableSeconds, 120);
    },
  );
});

// Prevent worker edits after authorized approval: a worker's edit that races a supervisor's approval
// either lands before it (and the approval records it) or is refused; no worker change follows an approval.
test("a worker's edit racing an approval never changes approved time", async () => {
  const worker = await db.user.create({
    data: {
      companyId: company.id,
      name: `race-worker-${suffix}`,
      role: 'FIELD',
      email: `race-worker-${suffix}@example.invalid`,
      passwordHash: await hashPassword(password),
      hourlyCostCents: 3600,
    },
  });
  const workerCookie = await login(worker);
  const outcomes = [];
  for (let index = 1; index <= 6; index++) {
    const day = `2024-08-0${index}`;
    const entry = await ok(
      'POST',
      '/time-entries',
      {
        userId: worker.id,
        categoryId: category('GENERAL').id,
        startedAt: `${day}T04:30:00.000Z`,
        endedAt: `${day}T05:30:00.000Z`,
        note: 'Before the race',
      },
      officeCookie,
    );
    const note = `Race ${index}`;
    const [approval, edit] = await Promise.all([
      api(
        'POST',
        '/timesheets/approve',
        { userIds: [worker.id], throughDate: day, idempotencyKey: key() },
        officeCookie,
      ),
      api('PATCH', `/time-entries/${entry.id}`, { version: entry.version, note }, workerCookie),
    ]);
    assert.ok(
      approval.status >= 200 && approval.status < 300,
      `approval ${approval.status} ${JSON.stringify(approval.data)}`,
    );
    assert.ok([200, 403, 409].includes(edit.status), `edit ${edit.status} ${JSON.stringify(edit.data)}`);
    const after = (await ok('GET', dayQuery(day, worker.id))).entries.find((item) => item.id === entry.id);
    assert.equal(after.status, 'APPROVED');
    const approvedAudit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'time.approved', entityId: entry.id },
    });
    if (edit.status === 200) {
      // The edit was serialized first: the approval approved the edited entry.
      assert.equal(approvedAudit.metadata.before.note, note);
      assert.equal(after.note, note);
    } else {
      assert.equal(after.note, 'Before the race', 'a refused edit leaves the approved entry as approved');
      assert.equal(approvedAudit.metadata.after.note, 'Before the race');
    }
    const edits = await db.auditLog.findMany({
      where: { companyId: company.id, action: 'time.updated', entityId: entry.id },
      orderBy: { createdAt: 'asc' },
    });
    assert.ok(
      edits.every((row) => row.createdAt <= approvedAudit.createdAt),
      'no worker change is recorded after the approval',
    );
    assert.equal(
      (
        await api(
          'PATCH',
          `/time-entries/${entry.id}`,
          { version: after.version, note: 'After approval' },
          workerCookie,
        )
      ).status,
      403,
    );
    outcomes.push(edit.status);
  }
  assert.equal(outcomes.length, 6);
  console.log(`approval race outcomes (edit status per round): ${outcomes.join(', ')}`);
});
