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
const password = `Permission-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie,
  users;
const key = () => randomUUID();
async function api(method, path, body, cookie = adminCookie) {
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
const denied = async (method, path, body, message) => {
  const result = await api(method, path, body, officeCookie);
  assert.equal(result.status, 403, `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`);
  if (message) assert.match(JSON.stringify(result.data), message);
};
const setPermissions = (body) => ok('PUT', `/users/${users.office.id}/permissions`, body);
const hasMoney = (value) => JSON.stringify(value).match(/"[A-Za-z]*Cents"/);
const manager = {
  clients: 'DELETE',
  requests: 'DELETE',
  quotes: 'DELETE',
  jobs: 'DELETE',
  invoices: 'DELETE',
  schedule: 'DELETE_ALL',
  timesheets: 'ALL',
  expenses: 'ALL',
  showPricing: true,
  payments: true,
  jobCosting: true,
  reports: true,
  clientCommunications: true,
  filesAndMedia: true,
  notes: 'DELETE_ALL',
  menu: { clients: true, requests: true, quotes: true, jobs: true, invoices: true },
};
let client, quote, job, visit, invoice, request, fieldEntry;

before(async () => {
  company = await db.company.create({
    data: { name: `Permission verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field] = await Promise.all([
    user('perm-admin', 'ADMIN'),
    user('perm-office', 'OFFICE'),
    user('perm-field', 'FIELD'),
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
    if (server.exitCode !== null) throw new Error(`Permission API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Permission API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie] = await Promise.all([admin, office, field].map(login));
  client = await ok('POST', '/clients', {
    name: `Permission client ${suffix}`,
    email: `perm-client-${suffix}@example.invalid`,
  });
  const line = { name: 'Service', quantity: 1, unitPriceCents: 10000, unitCostCents: 4000 };
  quote = await ok('POST', '/quotes', { clientId: client.id, title: 'Permission quote', lineItems: [line] });
  job = await ok('POST', '/jobs', { clientId: client.id, title: 'Permission job', lineItems: [line] });
  visit = await ok('POST', `/jobs/${job.id}/visits`, {
    startAt: '2027-03-01T04:30:00.000Z',
    endAt: '2027-03-01T05:30:00.000Z',
    assignedUserIds: [],
  });
  invoice = await ok('POST', '/invoices', { clientId: client.id, title: 'Permission invoice', lineItems: [line] });
  await ok('POST', `/invoices/${invoice.id}/issue`, {});
  request = await ok('POST', '/requests', { clientId: client.id, title: 'Permission request' });
  fieldEntry = await ok('POST', '/time-entries', {
    userId: field.id,
    startedAt: '2026-10-01T04:00:00.000Z',
    endedAt: '2026-10-01T05:00:00.000Z',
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

test('office permissions', async (t) => {
  await t.test(
    'office users start as managers; only administrators read and change settings, for office users only',
    async () => {
      const detail = await ok('GET', `/users/${users.office.id}/permissions`);
      assert.deepEqual([detail.editable, detail.preset, detail.permissions], [true, 'MANAGER', manager]);
      const me = await ok('GET', '/auth/me', undefined, officeCookie);
      assert.deepEqual([me.permissions, me.permissionPreset], [manager, 'MANAGER']);
      assert.equal((await api('GET', `/users/${users.office.id}/permissions`, undefined, officeCookie)).status, 403);
      assert.equal(
        (await api('PUT', `/users/${users.office.id}/permissions`, { preset: 'VIEWER' }, officeCookie)).status,
        403,
      );
      assert.equal(
        (await api('PUT', `/users/${users.admin.id}/permissions`, { preset: 'VIEWER' })).status,
        409,
        'Administrators always have everything',
      );
      assert.equal(
        (await api('PUT', `/users/${users.field.id}/permissions`, { preset: 'MANAGER' })).status,
        409,
        'Field users keep the field crew scope',
      );
      assert.equal(
        (await api('PUT', `/users/${users.office.id}/permissions`, { permissions: { ...manager, sms: true } })).status,
        400,
      );
      assert.equal((await api('PUT', `/users/${users.office.id}/permissions`, { preset: 'OWNER' })).status, 400);
      const list = await ok('GET', '/users');
      assert.equal(list.find((row) => row.id === users.office.id).permissionPreset, 'MANAGER');
      assert.equal(list.find((row) => row.id === users.field.id).permissionPreset, null);
      assert.ok(
        list.every((row) => !('permissions' in row)),
        'Stored settings stay server-side in the team list',
      );
    },
  );

  await t.test(
    'dependencies: removing a prerequisite turns dependants off; enabling without prerequisites is refused',
    async () => {
      const lowered = await setPermissions({ permissions: { ...manager, showPricing: false } });
      assert.equal(lowered.preset, 'CUSTOM');
      assert.deepEqual([...lowered.turnedOff].sort(), [
        'Editing invoices',
        'Editing quotes',
        'Job costing',
        'Payments',
        'Reports',
      ]);
      assert.deepEqual([lowered.permissions.quotes, lowered.permissions.payments], ['VIEW', false]);
      const audit = await db.auditLog.findFirstOrThrow({
        where: { entityId: users.office.id, action: 'user.permissions_updated' },
        orderBy: { createdAt: 'desc' },
      });
      assert.equal(audit.metadata.from, 'MANAGER');
      assert.equal(audit.metadata.after.showPricing, false);
      assert.equal(audit.metadata.before.payments, true);
      await setPermissions({ preset: 'VIEWER' });
      const refused = await api('PUT', `/users/${users.office.id}/permissions`, {
        permissions: { ...manager, clients: 'VIEW', quotes: 'VIEW', invoices: 'VIEW', payments: true },
      });
      assert.equal(refused.status, 400);
      assert.match(JSON.stringify(refused.data), /Payments needs Edit clients and Edit quotes or invoices/);
      const stored = await db.user.findUniqueOrThrow({ where: { id: users.office.id } });
      assert.equal(stored.permissions.payments, false, 'A refused update changes nothing');
    },
  );

  await t.test('a viewer reads everything but changes nothing, on the same session', async () => {
    assert.equal(
      (await ok('GET', `/quotes/${quote.id}`, undefined, officeCookie)).totalCents,
      10000,
      'Viewers keep pricing',
    );
    await denied('POST', '/clients', { name: 'Blocked' }, /Edit clients permission required/);
    await denied('PATCH', `/clients/${client.id}`, { name: 'Blocked' });
    await denied('POST', `/clients/${client.id}/portal-access`, {});
    await denied('POST', '/requests', { clientId: client.id, title: 'Blocked' }, /Edit requests permission required/);
    await denied(
      'POST',
      '/quotes',
      { clientId: client.id, title: 'Blocked', lineItems: [{ name: 'x', quantity: 1, unitPriceCents: 1 }] },
      /Edit quotes permission required/,
    );
    await denied('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
    await denied('PATCH', `/jobs/${job.id}`, { title: 'Blocked' }, /Edit jobs permission required/);
    await denied(
      'POST',
      `/invoices/${invoice.id}/payments`,
      { amountCents: 100, method: 'CASH', idempotencyKey: key() },
      /Payments permission required/,
    );
    await denied(
      'POST',
      `/clients/${client.id}/deposits`,
      { amountCents: 100, method: 'CASH', receivedAt: '2026-10-16T00:00:00.000Z' },
      /Payments permission required/,
    );
    await denied(
      'POST',
      `/invoices/${invoice.id}/void`,
      { reason: 'DUPLICATE' },
      /Delete invoices permission required/,
    );
    await denied(
      'POST',
      `/jobs/${job.id}/visits`,
      { startAt: '2027-03-02T04:30:00.000Z', endAt: '2027-03-02T05:30:00.000Z', assignedUserIds: [] },
      /Edit schedule permission required/,
    );
    await denied(
      'PATCH',
      `/visits/${visit.id}`,
      { startAt: '2027-03-03T04:30:00.000Z', endAt: '2027-03-03T05:30:00.000Z' },
      /Edit schedule permission required/,
    );
    await denied('POST', `/requests/${request.id}/assessment`, {
      startAt: '2027-03-04T04:30:00.000Z',
      endAt: '2027-03-04T05:30:00.000Z',
    });
    await denied('PATCH', `/visits/${visit.id}`, { status: 'COMPLETED' }, /Edit jobs permission required/);
    await denied('GET', '/reports', undefined, /Reports permission required/);
    await denied('GET', '/expense-reports');
    await denied('GET', '/checklist-reports');
    await denied('POST', '/checklist-reports/email', {
      templateId: 'none',
      from: '2026-10-01T00:00:00.000Z',
      to: '2026-10-02T00:00:00.000Z',
    });
    await denied('GET', '/outbox', undefined, /Client communications permission required/);
    await denied('GET', `/invoices/${invoice.id}/reminders`);
    await denied('GET', `/visits/${visit.id}/reminders`);
    await denied(
      'POST',
      '/timesheets/approve',
      { userIds: [users.field.id], throughDate: '2026-10-31' },
      /Everyone's timesheets permission required/,
    );
    const clients = await ok('GET', '/clients', undefined, officeCookie);
    assert.ok((Array.isArray(clients) ? clients : clients.items).some((row) => row.id === client.id));
    assert.equal((await ok('GET', `/invoices/${invoice.id}`, undefined, officeCookie)).id, invoice.id);
    assert.equal(
      (await api('GET', `/invoices/${invoice.id}/pdf`, undefined, officeCookie)).status,
      200,
      'Viewers with pricing download PDFs',
    );
  });

  await t.test('own-time-only office users see and manage only their own time', async () => {
    await denied(
      'GET',
      `/time-entries?userId=${users.field.id}`,
      undefined,
      /Everyone's timesheets permission required/,
    );
    const own = await ok('GET', '/time-entries', undefined, officeCookie);
    const rows = Array.isArray(own) ? own : own.entries;
    assert.ok(
      Array.isArray(rows) && rows.every((row) => row.userId === users.office.id),
      'The unfiltered list is limited to their own entries',
    );
    assert.equal(
      (
        await api(
          'PATCH',
          `/time-entries/${fieldEntry.id}`,
          { version: fieldEntry.version, note: 'Blocked' },
          officeCookie,
        )
      ).status,
      404,
      "Another person's entry is not found",
    );
    await denied('POST', '/time-entries', {
      userId: users.field.id,
      startedAt: '2026-10-02T04:00:00.000Z',
      endedAt: '2026-10-02T05:00:00.000Z',
    });
    assert.ok(
      (
        await ok(
          'POST',
          '/time-entries',
          { startedAt: '2026-10-02T04:00:00.000Z', endedAt: '2026-10-02T05:00:00.000Z' },
          officeCookie,
        )
      ).id,
      'Their own time is still recorded',
    );
  });

  await t.test('without Show pricing, every money value is removed and documents are refused', async () => {
    await setPermissions({
      permissions: {
        clients: 'EDIT',
        requests: 'EDIT',
        quotes: 'VIEW',
        jobs: 'EDIT',
        invoices: 'VIEW',
        schedule: 'EDIT_ALL',
        timesheets: 'ALL',
        showPricing: false,
        payments: false,
        jobCosting: false,
        reports: false,
        clientCommunications: true,
      },
    });
    for (const path of [
      `/quotes/${quote.id}`,
      `/jobs/${job.id}`,
      `/invoices/${invoice.id}`,
      '/invoices',
      '/quotes',
      '/jobs',
      '/dashboard',
      `/clients/${client.id}`,
      `/clients/${client.id}/billing`,
      '/auth/me',
    ]) {
      const body = await ok('GET', path, undefined, officeCookie);
      assert.equal(hasMoney(body), null, `${path} leaked ${hasMoney(body)?.[0]}`);
    }
    assert.ok((await ok('GET', `/quotes/${quote.id}`)).totalCents, 'Administrators still see prices');
    await denied('GET', `/invoices/${invoice.id}/pdf`, undefined, /Show pricing permission required/);
    await denied('GET', `/quotes/${quote.id}/pdf`);
    // Closing or reopening collection follow-up edits the invoice record.
    await denied(
      'POST',
      `/invoices/${invoice.id}/collection-follow-up/close`,
      { reason: 'Disputed visit' },
      /Edit invoices permission required/,
    );
    await denied(
      'POST',
      `/invoices/${invoice.id}/collection-follow-up/reopen`,
      {},
      /Edit invoices permission required/,
    );
    await denied(
      'PATCH',
      `/jobs/${job.id}`,
      { lineItems: [{ name: 'x', quantity: 1, unitPriceCents: 1 }] },
      /Show pricing permission required/,
    );
    assert.equal(
      (await ok('PATCH', `/jobs/${job.id}`, { title: 'Renamed by office' }, officeCookie)).title,
      'Renamed by office',
      'Unpriced job details can still be edited',
    );
    const moved = await ok(
      'PATCH',
      `/visits/${visit.id}`,
      { startAt: '2027-03-05T04:30:00.000Z', endAt: '2027-03-05T05:30:00.000Z' },
      officeCookie,
    );
    assert.equal(moved.startAt, '2027-03-05T04:30:00.000Z', 'Schedule editing does not need pricing');
    assert.equal(
      (await db.job.findUniqueOrThrow({ where: { id: job.id } })).totalCents,
      10000,
      'Redaction never changes stored amounts',
    );
  });

  await t.test(
    'crew leads edit but do not delete, archive or see reports; record-area checks follow the body',
    async () => {
      await setPermissions({ preset: 'CREW_LEAD' });
      await denied(
        'POST',
        `/quotes/${quote.id}/transition`,
        { action: 'archive' },
        /Delete quotes permission required/,
      );
      await denied('PATCH', `/requests/${request.id}`, { action: 'archive' }, /Delete requests permission required/);
      await denied('POST', `/invoices/${invoice.id}/bad-debt`, {}, /Delete invoices permission required/);
      await denied('GET', '/reports');
      assert.equal(
        (await ok('PATCH', `/requests/${request.id}`, { title: 'Edited by crew lead' }, officeCookie)).title,
        'Edited by crew lead',
      );
      await ok(
        'POST',
        `/invoices/${invoice.id}/payments`,
        { amountCents: 2500, method: 'CASH', idempotencyKey: key() },
        officeCookie,
      );
      assert.equal(
        (await db.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).paidCents,
        2500,
        'Crew leads collect payments',
      );
      await setPermissions({
        permissions: {
          clients: 'EDIT',
          requests: 'EDIT',
          quotes: 'EDIT',
          jobs: 'VIEW',
          invoices: 'EDIT',
          schedule: 'EDIT_ALL',
          timesheets: 'ALL',
          showPricing: true,
          payments: true,
          jobCosting: false,
          reports: false,
          clientCommunications: true,
        },
      });
      await denied('POST', `/requests/${request.id}/convert`, { target: 'job' }, /Edit jobs permission required/);
      await denied('POST', `/quotes/${quote.id}/convert`, {}, /Edit jobs permission required/);
    },
  );

  await t.test('reports without job costing leave out job costs and profit', async () => {
    await setPermissions({ permissions: { ...manager, jobCosting: false } });
    const report = await ok('GET', '/reports', undefined, officeCookie);
    assert.deepEqual([report.jobCostingHidden, report.jobs], [true, []]);
    assert.equal('profitCents' in report.totals || 'laborCostCents' in report.totals, false);
    assert.ok(report.totals.revenueCents >= 0);
    assert.equal((await ok('GET', '/reports')).jobCostingHidden, false);
  });

  await t.test('a role change clears settings; returning to office starts from the manager preset', async () => {
    await setPermissions({ preset: 'VIEWER' });
    await ok('PATCH', `/users/${users.office.id}`, { role: 'FIELD' });
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: users.office.id } })).permissions, null);
    await ok('PATCH', `/users/${users.office.id}`, { role: 'OFFICE' });
    assert.equal((await ok('GET', `/users/${users.office.id}/permissions`)).preset, 'MANAGER');
    await assert.rejects(
      db.user.update({ where: { id: users.admin.id }, data: { permissions: manager } }),
      /User_permissions_check|check constraint/,
    );
  });

  // "On/off": docs/features/permissions.md.
  await t.test(
    'areas that are off: no list, record, document, report, nested view or form; clients stay; dependencies',
    async () => {
      const off = await db.user.create({
        data: {
          name: 'perm-off',
          role: 'OFFICE',
          companyId: company.id,
          passwordHash: await hashPassword(password),
          email: `perm-off-${suffix}@example.invalid`,
        },
      });
      const presets = (await ok('GET', `/users/${off.id}/permissions`)).presets;
      const saved = await ok('PUT', `/users/${off.id}/permissions`, {
        permissions: {
          ...presets.VIEWER,
          requests: 'NONE',
          quotes: 'NONE',
          jobs: 'NONE',
          invoices: 'NONE',
          reports: true,
        },
      });
      assert.deepEqual(
        [
          saved.permissions.requests,
          saved.permissions.quotes,
          saved.permissions.jobs,
          saved.permissions.invoices,
          saved.preset,
        ],
        ['NONE', 'NONE', 'NONE', 'NONE', 'CUSTOM'],
      );
      const cookie = await login(off);
      const status = async (path) => (await api('GET', path, undefined, cookie)).status;
      const refused = [
        '/requests',
        `/requests/${request.id}`,
        '/assessments',
        '/quotes',
        `/quotes/${quote.id}`,
        `/quotes/${quote.id}/pdf`,
        '/jobs',
        `/jobs/${job.id}`,
        `/jobs/${job.id}/attachments`,
        `/jobs/${job.id}/payment-schedule`,
        '/visits',
        `/visits/${visit.id}/pricing`,
        '/invoices',
        `/invoices/${invoice.id}`,
        `/invoices/${invoice.id}/pdf`,
        '/payments',
        `/clients/${client.id}/billing`,
        `/clients/${client.id}/statement`,
        '/pipeline',
        '/reports',
        '/reports/quotes',
        '/reports/invoices',
        '/reports/visits',
        '/reports/clients',
        '/reports/lead-sources',
      ];
      assert.deepEqual(
        await Promise.all(refused.map(status)),
        refused.map(() => 403),
        'every area route is refused',
      );
      assert.equal((await api('GET', '/quotes', undefined, cookie)).data.message, 'View quotes permission required');
      assert.equal(
        (
          await api(
            'POST',
            '/quotes',
            { clientId: client.id, title: 'Not allowed', lineItems: [{ name: 'x', quantity: 1, unitPriceCents: 100 }] },
            cookie,
          )
        ).status,
        403,
      );
      // Clients stay, without the work or money of areas that are off.
      const detail = await ok('GET', `/clients/${client.id}`, undefined, cookie);
      assert.deepEqual(
        [detail.name, detail.requests, detail.quotes, detail.jobs, detail.invoices, detail.lifetimeValueCents],
        [client.name, [], [], [], [], null],
      );
      // The property page follows the same rule, also for the prices last used there.
      const place = await ok('POST', `/clients/${client.id}/properties`, { name: 'Shed', address: '8 Area Street' });
      const work = {
        clientId: client.id,
        propertyId: place.id,
        title: 'Shed work',
        lineItems: [{ name: 'Shed paint', quantity: 1, unitPriceCents: 4200 }],
      };
      await ok('POST', '/quotes', work);
      await ok('POST', '/jobs', { ...work, lineItems: [{ name: 'Shed roof', quantity: 1, unitPriceCents: 9100 }] });
      const propertyView = async () => {
        const page = await ok('GET', `/properties/${place.id}`, undefined, cookie);
        const lists = [page.requests, page.quotes, page.jobs, page.invoices, page.visits, page.assessments];
        return [lists.map((list) => list.length > 0), (page.recentPricing ?? []).map((item) => item.name).sort()];
      };
      const nothing = [false, false, false, false, false, false];
      assert.deepEqual(await propertyView(), [nothing, []], 'no work or prices from areas that are off');
      const schedule = await ok('GET', `/clients/${client.id}/schedule`, undefined, cookie);
      assert.deepEqual([schedule.upcoming, schedule.past, schedule.unscheduled], [[], [], 0]);
      const dashboard = await ok('GET', '/dashboard', undefined, cookie);
      assert.deepEqual(
        [Object.keys(dashboard.stats), dashboard.upcomingVisits, dashboard.revenueByMonth],
        [['clients'], [], []],
      );
      assert.ok(
        dashboard.recentActivity.every(
          (entry) =>
            !['request', 'assessment', 'quote', 'deposit', 'job', 'visit', 'invoice', 'payment', 'refund'].includes(
              entry.entityType,
            ),
        ),
        'no activity from areas that are off',
      );
      assert.deepEqual(
        await Promise.all(['/reports/client-contacts', '/reports/properties', `/clients/${client.id}`].map(status)),
        [200, 200, 200],
        'clients and reports about clients only stay',
      );
      // Notes: record permissions follow the areas; "view all notes" reads them anyway.
      await ok('PUT', `/users/${off.id}/permissions`, { permissions: { ...saved.permissions, notes: 'RECORDS' } });
      assert.equal(await status(`/notes?entityType=QUOTE&entityId=${quote.id}`), 403);
      await ok('PUT', `/users/${off.id}/permissions`, { permissions: { ...saved.permissions, notes: 'VIEW_ALL' } });
      assert.equal(await status(`/notes?entityType=QUOTE&entityId=${quote.id}`), 200);
      // One area off: the others work.
      await ok('PUT', `/users/${off.id}/permissions`, { permissions: { ...presets.VIEWER, quotes: 'NONE' } });
      assert.deepEqual(
        await Promise.all(['/quotes', '/jobs', '/invoices', '/requests', `/jobs/${job.id}`].map(status)),
        [403, 200, 200, 200, 200],
      );
      const [withoutQuotes, prices] = await propertyView();
      assert.deepEqual([withoutQuotes[1], withoutQuotes[2], prices], [false, true, ['Shed roof']]);
      // Dependencies: job costing needs viewing jobs; payments need editing quotes or invoices; clients cannot be off.
      await ok('PUT', `/users/${off.id}/permissions`, { preset: 'MANAGER' });
      const withoutJobs = await ok('PUT', `/users/${off.id}/permissions`, {
        permissions: { ...presets.MANAGER, jobs: 'NONE' },
      });
      assert.deepEqual([withoutJobs.permissions.jobCosting, withoutJobs.turnedOff], [false, ['Job costing']]);
      const refusedCosting = await api('PUT', `/users/${off.id}/permissions`, {
        permissions: { ...withoutJobs.permissions, jobCosting: true },
      });
      assert.equal(refusedCosting.status, 400, 'turning job costing on with jobs off is refused');
      await ok('PUT', `/users/${off.id}/permissions`, { preset: 'MANAGER' });
      const noMoneyAreas = await ok('PUT', `/users/${off.id}/permissions`, {
        permissions: { ...presets.MANAGER, quotes: 'NONE', invoices: 'NONE' },
      });
      assert.deepEqual([noMoneyAreas.permissions.payments, noMoneyAreas.turnedOff.includes('Payments')], [false, true]);
      assert.equal(
        (await api('PUT', `/users/${off.id}/permissions`, { permissions: { ...presets.MANAGER, clients: 'NONE' } }))
          .status,
        400,
        'clients are always viewable',
      );
    },
  );

  // Clients and Properties "for their assigned jobs": docs/features/permissions.md.
  await t.test('without the client list on the menu, only the clients of assigned visits and assessments', async () => {
    const scoped = await db.user.create({
      data: {
        name: 'perm-scoped',
        role: 'OFFICE',
        companyId: company.id,
        passwordHash: await hashPassword(password),
        email: `perm-scoped-${suffix}@example.invalid`,
      },
    });
    const presets = (await ok('GET', `/users/${scoped.id}/permissions`)).presets;
    const offMenu = { ...presets.MANAGER, menu: { ...presets.MANAGER.menu, clients: false } };
    await ok('PUT', `/users/${scoped.id}/permissions`, { permissions: offMenu });
    const cookie = await login(scoped);
    const status = async (path) => (await api('GET', path, undefined, cookie)).status;
    // Ama: a visit assigned to them; Bo: an assessment assigned to them; Cy: nothing of theirs.
    const ama = await ok('POST', '/clients', { name: `Ama ${suffix}` }),
      bo = await ok('POST', '/clients', { name: `Bo ${suffix}` }),
      cy = await ok('POST', '/clients', { name: `Cy ${suffix}` });
    const cyHome = await ok('POST', `/clients/${cy.id}/properties`, { name: 'Home', address: '3 Cy Street' });
    const amaJob = await ok('POST', '/jobs', {
      clientId: ama.id,
      title: 'Ama job',
      lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 1000 }],
    });
    await ok('POST', `/jobs/${amaJob.id}/visits`, {
      startAt: '2027-04-01T04:30:00.000Z',
      endAt: '2027-04-01T05:30:00.000Z',
      assignedUserIds: [scoped.id],
    });
    const boRequest = await ok('POST', '/requests', { clientId: bo.id, title: 'Bo request' });
    await ok('POST', `/requests/${boRequest.id}/assessment`, {
      startAt: '2027-04-02T04:30:00.000Z',
      endAt: '2027-04-02T05:30:00.000Z',
      assignedUserIds: [scoped.id],
    });
    await ok('POST', '/jobs', {
      clientId: cy.id,
      title: 'Cy job',
      lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 1000 }],
    });
    const listed = (await ok('GET', '/clients?status=all&limit=500', undefined, cookie)).map((row) => row.id);
    assert.deepEqual(
      [listed.includes(ama.id), listed.includes(bo.id), listed.includes(cy.id), listed.includes(client.id)],
      [true, true, false, false],
      'the clients of their assigned visits and assessments',
    );
    assert.deepEqual(
      await Promise.all(
        [
          `/clients/${ama.id}`,
          `/clients/${bo.id}`,
          `/clients/${cy.id}`,
          `/clients/${cy.id}/schedule`,
          `/properties/${cyHome.id}`,
          '/clients/summary',
        ].map(status),
      ),
      [200, 200, 404, 404, 404, 200],
    );
    assert.equal(
      (await api('PATCH', `/clients/${cy.id}`, { name: 'Renamed' }, cookie)).status,
      404,
      'no changes to other clients',
    );
    assert.deepEqual(
      await Promise.all(['/reports/client-contacts', '/reports/properties', '/reports/clients'].map(status)),
      [403, 403, 403],
      'reports that list the client base',
    );
    assert.equal(
      (await api('GET', '/reports/client-contacts', undefined, cookie)).data.message,
      'Show clients on the menu permission required',
    );
    // Creating a client and bulk actions belong to the client list too.
    assert.deepEqual(
      [
        (await api('POST', '/clients', { name: 'Not listed' }, cookie)).status,
        (await api('POST', '/clients/bulk/tags', { clientIds: [ama.id], add: [], remove: [] }, cookie)).status,
      ],
      [403, 403],
    );
    // Other areas still name their client, and the list returns with the menu.
    assert.equal(await status(`/jobs/${amaJob.id}`), 200);
    await ok('PUT', `/users/${scoped.id}/permissions`, {
      permissions: { ...offMenu, menu: { ...offMenu.menu, clients: true } },
    });
    assert.deepEqual(await Promise.all([`/clients/${cy.id}`, '/reports/client-contacts'].map(status)), [200, 200]);
  });

  // Expenses, "Start and stop their own timers" and "Edit and delete everyone's schedule": docs/features/permissions.md.
  await t.test("expenses off, their own or everyone's; timers only; deleting from everyone's schedule", async () => {
    const member = await db.user.create({
      data: {
        name: 'perm-levels',
        role: 'OFFICE',
        companyId: company.id,
        passwordHash: await hashPassword(password),
        email: `perm-levels-${suffix}@example.invalid`,
      },
    });
    const presets = (await ok('GET', `/users/${member.id}/permissions`)).presets;
    assert.deepEqual(
      [
        presets.MANAGER.schedule,
        presets.CREW_LEAD.schedule,
        presets.MANAGER.expenses,
        presets.SENIOR_FIELD.expenses,
        presets.SENIOR_FIELD.timesheets,
      ],
      ['DELETE_ALL', 'DELETE_ALL', 'ALL', 'ALL', 'OWN'],
      'presets keep what they allowed',
    );
    const set = (permissions) => ok('PUT', `/users/${member.id}/permissions`, { permissions });
    const cookie = await login(member);
    const call = (method, path, body) => api(method, path, body, cookie);
    // Expenses off: none of the expense routes.
    await set({ ...presets.VIEWER, expenses: 'NONE' });
    const offStatuses = await Promise.all(
      ['/expenses', '/expense-options', '/expense-codes', '/expense-reports?from=2026-10-01&to=2026-10-31'].map(
        async (path) => (await call('GET', path)).status,
      ),
    );
    assert.deepEqual(offStatuses, [403, 403, 403, 403]);
    assert.equal((await call('GET', '/expenses')).data.message, 'Expenses permission required');
    // Their own: what they recorded or are reimbursed for, reimbursed to themselves only.
    const others = await ok('POST', '/expenses', {
      name: `Admin fuel ${suffix}`,
      amountCents: 1200,
      expenseDate: '2026-10-05',
      idempotencyKey: key(),
    });
    await set({ ...presets.VIEWER, expenses: 'OWN' });
    const mine = await ok(
      'POST',
      '/expenses',
      { name: `Own gloves ${suffix}`, amountCents: 800, expenseDate: '2026-10-05', idempotencyKey: key() },
      cookie,
    );
    const listed = await ok('GET', '/expenses?limit=100', undefined, cookie);
    const ids = (Array.isArray(listed) ? listed : (listed.items ?? listed.expenses)).map((row) => row.id);
    assert.deepEqual([ids.includes(mine.id), ids.includes(others.id)], [true, false], 'their own expenses only');
    assert.equal((await call('GET', `/expenses/${others.id}`)).status, 404);
    const reimbursed = await call('POST', '/expenses', {
      name: 'For someone else',
      amountCents: 500,
      expenseDate: '2026-10-05',
      idempotencyKey: key(),
      reimbursableToId: users.admin.id,
    });
    assert.deepEqual([reimbursed.status, reimbursed.data.message], [403, "Everyone's expenses permission required"]);
    assert.deepEqual(
      (await ok('GET', '/expense-options', undefined, cookie)).users.map((user) => user.id),
      [member.id],
      'they reimburse themselves only',
    );
    await set({ ...presets.VIEWER, expenses: 'ALL' });
    assert.equal((await call('GET', `/expenses/${others.id}`)).status, 200, "everyone's expenses");
    await set({ ...presets.MANAGER });
    assert.deepEqual(
      (await set({ ...presets.MANAGER, expenses: 'OWN' })).turnedOff,
      ['Job costing'],
      "job costing needs everyone's expenses",
    );
    // Timers only: start and stop their own timer; no time entered or changed by hand.
    await set({ ...presets.VIEWER, timesheets: 'TIMERS' });
    const manual = await call('POST', '/time-entries', {
      startedAt: '2026-10-03T04:00:00.000Z',
      endedAt: '2026-10-03T05:00:00.000Z',
    });
    assert.deepEqual([manual.status, manual.data.message], [403, 'Track and edit their own time permission required']);
    const started = await ok(
      'POST',
      '/timers/start',
      { expectedActiveId: null, idempotencyKey: key(), clientAt: new Date(Date.now() - 60_000).toISOString() },
      cookie,
    );
    const timer = started.entry ?? started.timer ?? started;
    await ok('POST', `/timers/${timer.id}/stop`, { idempotencyKey: key(), clientAt: new Date().toISOString() }, cookie);
    const time = await ok('GET', '/time-entries', undefined, cookie);
    const entry = (Array.isArray(time) ? time : time.entries).find((row) => row.id === timer.id);
    assert.deepEqual(
      [!!entry, entry?.canEdit, entry?.canDelete],
      [true, false, false],
      'a timer entry they cannot change by hand',
    );
    assert.equal(
      (await call('PATCH', `/time-entries/${timer.id}`, { version: entry.version, note: 'Changed' })).status,
      403,
    );
    assert.equal((await call('POST', `/time-entries/${timer.id}/delete`, { version: entry.version })).status, 403);
    // Editing everyone's schedule without deleting: reschedule, but no deleting or cancelling visits.
    await set({ ...presets.MANAGER, schedule: 'EDIT_ALL' });
    const planned = await ok('POST', `/jobs/${job.id}/visits`, {
      startAt: '2027-05-01T04:30:00.000Z',
      endAt: '2027-05-01T05:30:00.000Z',
      assignedUserIds: [],
    });
    const removal = await call('DELETE', `/visits/${planned.id}`, {});
    assert.deepEqual(
      [removal.status, removal.data.message],
      [403, "Edit and delete everyone's schedule permission required"],
    );
    assert.equal(
      (await call('PATCH', `/visits/${planned.id}`, { status: 'CANCELLED' })).status,
      403,
      'cancelling takes it off the schedule',
    );
    assert.equal(
      (
        await call('PATCH', `/visits/${planned.id}`, {
          startAt: '2027-05-02T04:30:00.000Z',
          endAt: '2027-05-02T05:30:00.000Z',
        })
      ).status,
      200,
      'rescheduling is editing',
    );
    await set({ ...presets.MANAGER });
    const deleted = await call('DELETE', `/visits/${planned.id}`, {});
    assert.ok(
      deleted.status >= 200 && deleted.status < 300,
      `deleting with "edit and delete": ${deleted.status} ${JSON.stringify(deleted.data)}`,
    );
  });
});
