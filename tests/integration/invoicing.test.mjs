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
const password = `Invoicing-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreignCompany,
  admin,
  office,
  field,
  outsider;
let adminCookie, officeCookie, fieldCookie, foreignCookie, client;
const key = () => randomUUID();
async function api(method, path, body, cookie = adminCookie) {
  const response = await fetch(base + path.replace(/^\/api\/v1/, ''), {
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
async function login(user) {
  const result = await api('POST', '/auth/login', { email: user.email, password }, null);
  assert.equal(result.status, 201);
  return result.headers.get('set-cookie').split(';')[0];
}
const jobBody = (extra) => ({
  clientId: client.id,
  title: `Invoicing work ${key()}`,
  lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 1000 }],
  ...extra,
});
const newJob = (extra) => ok('POST', '/jobs', jobBody(extra));
const plan = (id) => ok('GET', `/jobs/${id}/invoicing-plan`);
const rows = (id) => ok('GET', `/invoicing-reminders?jobId=${id}&limit=100`);
const detail = (id) => ok('GET', `/invoicing-reminders/${id}`);
async function configure(jobId, input) {
  const current = await plan(jobId);
  return ok('PATCH', `/jobs/${jobId}/invoicing-plan`, { version: current.version, ...input });
}
async function recurring(basis = 'PER_VISIT', extra = {}) {
  const job = await newJob();
  const series = await ok('POST', `/jobs/${job.id}/recurrence`, {
    startAt: '2034-08-01T04:30:00Z',
    endAt: '2034-08-01T05:30:00Z',
    frequency: 'WEEKLY',
    occurrences: 3,
    assignedUserIds: [],
    ...extra,
  });
  await ok('PATCH', `/jobs/${job.id}/billing`, { basis });
  return { job, visits: series.visits };
}
const complete = (visitId, cookie = adminCookie) => ok('PATCH', `/visits/${visitId}`, { status: 'COMPLETED' }, cookie);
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
const manual = (jobId, extra = {}) =>
  ok('POST', '/invoicing-reminders', { jobId, dueDate: day(), coverage: 'JOB', idempotencyKey: key(), ...extra });
const refs = (entries) => entries.map(({ id, version }) => ({ id, version }));
const previewInvoice = (entries, extra = {}) =>
  ok('POST', '/invoicing-reminders/preview-invoice', { reminders: refs(entries), ...extra });
function previewRequest(preview, idempotencyKey = key()) {
  assert.equal(preview.eligible, true, JSON.stringify(preview.reasons));
  assert.ok(preview.createRequest);
  return {
    path: preview.createRequest.path,
    body: { ...preview.createRequest.body, idempotencyKey, previewToken: preview.previewToken },
  };
}
async function createPreview(preview, idempotencyKey) {
  const request = previewRequest(preview, idempotencyKey);
  return ok('POST', request.path, request.body);
}

before(async () => {
  company = await db.company.create({
    data: { name: `Invoicing verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreignCompany = await db.company.create({ data: { name: `Invoicing isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  [admin, office, field, outsider] = await Promise.all([
    user('invoicing-admin', 'ADMIN'),
    user('invoicing-office', 'OFFICE'),
    user('invoicing-field', 'FIELD'),
    user('invoicing-outsider', 'ADMIN', foreignCompany.id),
  ]);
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
  for (let attempt = 0; attempt < 240; attempt++) {
    if (server.exitCode !== null) throw new Error(`Invoicing API exited: ${logs}`);
    try {
      if ((await fetch(base + '/health')).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(250);
  }
  assert.ok(ready, `Invoicing API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: 'Internal invoicing test client',
    email: `invoicing-${suffix}@example.invalid`,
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

test('invoicing settings, enrollment and ownership', async (t) => {
  await t.test('defaults, company settings versions, role boundaries and assignee validation', async () => {
    const settings = await ok('GET', '/invoicing-settings');
    assert.equal(settings.defaultAssignee, null);
    assert.equal(settings.capabilities.canEdit, true);
    assert.ok(settings.staff.every((user) => ['OFFICE', 'ADMIN'].includes(user.role) && user.active));
    assert.equal((await api('GET', '/invoicing-settings', undefined, fieldCookie)).status, 403);
    assert.equal(
      (
        await api(
          'PATCH',
          '/invoicing-settings',
          { version: settings.version, defaultAssigneeId: office.id },
          officeCookie,
        )
      ).status,
      403,
    );
    assert.equal(
      (await api('PATCH', '/invoicing-settings', { version: settings.version, defaultAssigneeId: field.id })).status,
      400,
    );
    assert.equal(
      (await api('PATCH', '/invoicing-settings', { version: settings.version, defaultAssigneeId: outsider.id })).status,
      400,
    );
    const updated = await ok('PATCH', '/invoicing-settings', {
      version: settings.version,
      defaultAssigneeId: office.id,
    });
    assert.equal(updated.defaultAssignee.id, office.id);
    assert.equal(
      (await api('PATCH', '/invoicing-settings', { version: settings.version, defaultAssigneeId: null })).status,
      409,
    );
    const job = await newJob(),
      reminder = await manual(job.id);
    assert.equal(reminder.assignee.id, office.id);
    await ok('PATCH', '/invoicing-settings', { version: updated.version, defaultAssigneeId: admin.id });
    assert.equal(
      (await detail(reminder.id)).assignee.id,
      office.id,
      'Default edits must not rewrite existing assignment',
    );
  });
  await t.test('new one-off default and legacy absence do not invent completed work', async () => {
    const job = await newJob(),
      current = await plan(job.id);
    assert.equal(current.mode, 'ON_CLOSE');
    assert.equal(current.origin, 'DEFAULT');
    assert.equal(current.reminders.length, 0);
    const legacy = await db.job.create({
      data: {
        companyId: company.id,
        number: 900001,
        clientId: client.id,
        title: 'Legacy completed fixture',
        status: 'COMPLETED',
        completedAt: new Date('2024-01-01'),
        subtotalCents: 0,
        taxCents: 0,
        totalCents: 0,
      },
    });
    const old = await plan(legacy.id);
    assert.equal(old.mode, 'NONE');
    assert.equal(old.origin, 'LEGACY');
    assert.equal(old.version, 0);
    assert.equal(old.reminders.length, 0);
    assert.equal((await api('GET', `/jobs/${job.id}/invoicing-plan`, undefined, fieldCookie)).status, 403);
    assert.equal((await api('GET', `/jobs/${job.id}/invoicing-plan`, undefined, foreignCookie)).status, 404);
    assert.equal((await api('GET', '/invoicing-reminders', undefined, fieldCookie)).status, 403);
  });
  await t.test('recurrence defaults preview month-end and preserve explicit NONE', async () => {
    const { job } = await recurring(),
      current = await plan(job.id);
    assert.equal(current.mode, 'MONTH_END');
    assert.equal(current.origin, 'DEFAULT');
    assert.deepEqual(
      current.reminders.filter((row) => row.state === 'OPEN').map((row) => row.dueDate),
      ['2034-08-31'],
    );
    const explicit = await newJob();
    await configure(explicit.id, { mode: 'NONE' });
    await ok('POST', `/jobs/${explicit.id}/recurrence`, {
      startAt: '2034-09-01T04:30:00Z',
      endAt: '2034-09-01T05:30:00Z',
      frequency: 'WEEKLY',
      occurrences: 2,
      assignedUserIds: [],
    });
    assert.equal((await plan(explicit.id)).mode, 'NONE');
    assert.equal((await rows(explicit.id)).total, 0);
  });
  await t.test('request and quote conversion receive the same one-off default without enrolling history', async () => {
    const request = await ok('POST', '/requests', { clientId: client.id, title: 'Request conversion default' });
    const fromRequest = await ok('POST', `/requests/${request.id}/convert`, { target: 'job' });
    const quote = await ok('POST', '/quotes', jobBody());
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'approve' });
    const fromQuote = await ok('POST', `/quotes/${quote.id}/convert`, {});
    for (const job of [fromRequest, fromQuote]) {
      const current = await plan(job.id);
      assert.equal(current.mode, 'ON_CLOSE');
      assert.equal(current.origin, 'DEFAULT');
      assert.equal(current.reminders.length, 0);
    }
  });
  await t.test(
    'fixed-price rejects after-visit cadence and disabled defaults fall back without rewriting history',
    async () => {
      const { job } = await recurring('FIXED_PERIOD'),
        current = await plan(job.id);
      assert.equal(
        (await api('PATCH', `/jobs/${job.id}/invoicing-plan`, { version: current.version, mode: 'AFTER_VISIT' }))
          .status,
        400,
      );
      const settings = await ok('GET', '/invoicing-settings');
      await ok('PATCH', '/invoicing-settings', { version: settings.version, defaultAssigneeId: office.id });
      await db.user.update({ where: { id: office.id }, data: { active: false } });
      try {
        const single = await newJob();
        assert.equal((await manual(single.id)).assignee, null);
      } finally {
        await db.user.update({ where: { id: office.id }, data: { active: true } });
      }
    },
  );
});

test('calendar plans, due projections and retained history', async (t) => {
  await t.test('preview matches persisted leap-month windows and rejects invalid calendar input', async () => {
    const { job } = await recurring(),
      current = await plan(job.id);
    const input = { version: current.version, mode: 'MONTH_END', startDate: '2036-01-15', endDate: '2036-03-31' };
    const preview = await ok('POST', `/jobs/${job.id}/invoicing-plan/preview`, input);
    assert.deepEqual(
      preview.dates.map((row) => row.dueDate),
      ['2036-01-31', '2036-02-29', '2036-03-31'],
    );
    const saved = await ok('PATCH', `/jobs/${job.id}/invoicing-plan`, input);
    const open = saved.reminders.filter((row) => row.state === 'OPEN');
    assert.deepEqual(
      open.map((row) => row.dueDate),
      preview.dates.map((row) => row.dueDate),
    );
    assert.equal(open[0].coverageStartDate, '2036-01-15');
    assert.equal(open[0].coverageEndDate, '2036-02-01');
    assert.equal(open[0].periodStart, '2036-01-14T18:30:00.000Z');
    assert.equal(open[1].periodStart, open[0].periodEnd);
    assert.equal((await api('PATCH', `/jobs/${job.id}/invoicing-plan`, input)).status, 409);
    for (const bad of [
      { mode: 'MONTH_END', startDate: '2036-02-30', endDate: '2036-03-31' },
      { mode: 'MONTH_END', startDate: '2036-04-01', endDate: '2036-03-31' },
      { mode: 'CUSTOM', startDate: '2036-01-01', endDate: '2038-12-31', custom: { unit: 'DAY', interval: 1 } },
      {
        mode: 'CUSTOM',
        startDate: '2036-01-01',
        endDate: '2036-12-31',
        custom: { unit: 'WEEK', interval: 1, weekdays: [1, 1] },
      },
      {
        mode: 'CUSTOM',
        startDate: '2036-01-01',
        endDate: '2040-12-31',
        custom: { unit: 'YEAR', interval: 2, months: [1], monthDays: ['LAST'] },
      },
    ])
      assert.equal(
        (await api('POST', `/jobs/${job.id}/invoicing-plan/preview`, { version: saved.version, ...bad })).status,
        400,
      );
  });
  await t.test('custom monthly missing days skip and past enrollment requires explicit acknowledgment', async () => {
    const { job } = await recurring(),
      current = await plan(job.id);
    const custom = {
      mode: 'CUSTOM',
      startDate: '2036-01-01',
      endDate: '2036-04-30',
      custom: { unit: 'MONTH', interval: 1, monthDays: [31] },
    };
    const preview = await ok('POST', `/jobs/${job.id}/invoicing-plan/preview`, { version: current.version, ...custom });
    assert.deepEqual(
      preview.dates.map((row) => row.dueDate),
      ['2036-01-31', '2036-03-31'],
    );
    const past = { version: current.version, mode: 'MONTH_END', startDate: '2024-01-01', endDate: '2024-02-29' };
    const pastPreview = await ok('POST', `/jobs/${job.id}/invoicing-plan/preview`, past);
    assert.ok(pastPreview.dates.every((row) => row.past));
    assert.ok(pastPreview.warnings.includes('PAST_ENROLLMENT'));
    assert.equal((await api('PATCH', `/jobs/${job.id}/invoicing-plan`, past)).status, 400);
    const saved = await ok('PATCH', `/jobs/${job.id}/invoicing-plan`, { ...past, includePast: true });
    const open = saved.reminders.filter((row) => row.state === 'OPEN');
    assert.equal(open.length, 2);
    await configure(job.id, { mode: 'NONE' });
    for (const reminder of open)
      assert.equal((await detail(reminder.id)).state, 'OPEN', 'Disabling cadence cannot silently clear overdue work');
  });
  await t.test('rescheduling retains immutable coverage and preserves the edited exception on revision', async () => {
    const { job } = await recurring();
    const saved = await configure(job.id, { mode: 'MONTH_END', startDate: '2035-01-01', endDate: '2035-03-31' });
    const first = saved.reminders.find((row) => row.state === 'OPEN' && row.dueDate === '2035-01-31');
    const edited = await ok('PATCH', `/invoicing-reminders/${first.id}`, {
      version: first.version,
      dueDate: '2035-02-05',
      note: 'Review five days later',
      assigneeId: admin.id,
    });
    assert.equal(edited.manuallyEdited, true);
    assert.equal(edited.periodStart, first.periodStart);
    assert.equal(edited.periodEnd, first.periodEnd);
    await configure(job.id, { mode: 'MONTH_END', startDate: '2035-01-01', endDate: '2035-04-30' });
    const retained = await detail(first.id);
    assert.equal(retained.state, 'OPEN');
    assert.equal(retained.dueDate, '2035-02-05');
    const open = (await rows(job.id)).items.filter((row) => row.state === 'OPEN');
    for (const row of open.filter((row) => row.id !== first.id))
      assert.ok(
        row.periodEnd <= first.periodStart || row.periodStart >= first.periodEnd,
        'Revisions cannot duplicate retained financial coverage',
      );
    const history = await ok('GET', `/invoicing-reminders/${first.id}/history`);
    assert.ok(history.items.some((entry) => entry.before && entry.after && entry.actor?.id === admin.id));
    assert.equal(
      (await api('PATCH', `/invoicing-reminders/${first.id}`, { version: first.version, dueDate: '2035-02-07' }))
        .status,
      409,
    );
  });
  await t.test('filtered totals are independent of page size; due-today and overdue are distinct', async () => {
    const job = await newJob();
    await manual(job.id, { dueDate: day(-1) });
    await manual(job.id);
    await manual(job.id, { dueDate: day(1) });
    const page = await ok('GET', `/invoicing-reminders?jobId=${job.id}&limit=1`);
    assert.equal(page.total, 3);
    assert.equal(page.items.length, 1);
    assert.equal(page.hasMore, true);
    assert.equal(page.totals.open, 3);
    const ready = await ok('GET', `/invoicing-reminders?jobId=${job.id}&due=READY`);
    assert.equal(ready.total, 2);
    assert.deepEqual(ready.items.map((row) => row.dueClass).sort(), ['DUE', 'OVERDUE']);
    assert.equal((await ok('GET', `/jobs/${job.id}`)).invoicing.requiresInvoicing, true);
    assert.equal((await api('GET', `/invoicing-reminders?jobId=${job.id}&from=2035-01-01`)).status, 400);
    assert.equal((await api('GET', `/invoicing-reminders?limit=101`)).status, 400);
  });
  await t.test('company timezone changes do not rewrite persisted financial service instants', async () => {
    const { job } = await recurring('FIXED_PERIOD');
    const reminder = await manual(job.id, {
      coverage: 'PERIOD',
      coverageStartDate: '2035-04-01',
      coverageEndDate: '2035-05-01',
    });
    await db.company.update({ where: { id: company.id }, data: { timeZone: 'America/New_York' } });
    try {
      const current = await detail(reminder.id);
      assert.equal(current.companyTimeZone, 'America/New_York');
      assert.equal(current.coverageTimeZone, 'Asia/Kolkata');
      assert.equal(current.periodStart, reminder.periodStart);
      assert.equal(current.periodEnd, reminder.periodEnd);
    } finally {
      await db.company.update({ where: { id: company.id }, data: { timeZone: 'Asia/Kolkata' } });
    }
  });
  await t.test('the documented366-occurrence limit persists completely and returns bounded queue pages', async () => {
    const { job } = await recurring();
    const saved = await configure(job.id, {
      mode: 'CUSTOM',
      startDate: '2036-01-01',
      endDate: '2036-12-31',
      custom: { unit: 'DAY', interval: 1 },
    });
    const open = saved.reminders.filter((row) => row.state === 'OPEN');
    assert.equal(open.length, 366);
    assert.equal(open[0].dueDate, '2036-01-01');
    assert.equal(open.at(-1).dueDate, '2036-12-31');
    const page = await ok('GET', `/invoicing-reminders?jobId=${job.id}&state=OPEN&limit=100&offset=300`);
    assert.equal(page.total, 366);
    assert.equal(page.items.length, 66);
    assert.equal(page.hasMore, false);
    assert.equal(page.totals.open, 366);
  });
});

test('internal completion triggers and draft preparation', async (t) => {
  await t.test(
    'repeated one-off closure creates one reminder; draft resolves it without issuing or sending',
    async () => {
      const job = await newJob();
      await Promise.all([ok('POST', `/jobs/${job.id}/complete`, {}), ok('POST', `/jobs/${job.id}/complete`, {})]);
      const reminders = (await rows(job.id)).items;
      assert.equal(reminders.length, 1);
      assert.equal(reminders[0].source, 'ON_CLOSE');
      const outboxBefore = await db.outboxEvent.count({ where: { companyId: company.id } });
      const preview = await previewInvoice(reminders);
      assert.equal(preview.totals.totalCents, 1000);
      const request = previewRequest(preview);
      request.body.dueAt = '2040-03-01T06:30:00.000Z';
      const invoice = await ok('POST', request.path, request.body);
      assert.equal(invoice.status, 'DRAFT');
      assert.equal(invoice.issuedAt, null);
      assert.equal(invoice.dueAt, request.body.dueAt);
      assert.equal((await ok('GET', `/invoices/${invoice.id}`)).dueAt, request.body.dueAt);
      assert.equal((await detail(reminders[0].id)).state, 'INVOICED');
      assert.equal((await detail(reminders[0].id)).invoiceId, invoice.id);
      assert.equal(
        (await ok('POST', request.path, request.body)).id,
        invoice.id,
        'Key replay after resolution returns original invoice',
      );
      assert.equal(await db.outboxEvent.count({ where: { companyId: company.id } }), outboxBefore);
      assert.equal((await ok('GET', `/jobs/${job.id}`)).status, 'COMPLETED');
      assert.equal((await ok('GET', `/jobs/${job.id}`)).invoicing.requiresInvoicing, false);
    },
  );
  await t.test('an already-invoiced one-off creates no reminder when later closed', async () => {
    const job = await newJob();
    await ok('POST', `/jobs/${job.id}/invoice`, {});
    await ok('POST', `/jobs/${job.id}/complete`, {});
    assert.equal((await rows(job.id)).total, 0);
    assert.equal(
      (
        await api('POST', '/invoicing-reminders', {
          jobId: job.id,
          dueDate: day(),
          coverage: 'JOB',
          idempotencyKey: key(),
        })
      ).status,
      409,
    );
  });
  await t.test(
    'existing one-off invoice action resolves proven full-job reminders without orphaning the queue',
    async () => {
      const job = await newJob();
      await ok('POST', `/jobs/${job.id}/complete`, {});
      const reminder = (await rows(job.id)).items.find((row) => row.state === 'OPEN');
      assert.ok(reminder);
      const invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
      const resolved = await detail(reminder.id);
      assert.equal(resolved.state, 'INVOICED');
      assert.equal(resolved.invoiceId, invoice.id);
      assert.equal((await ok('GET', `/jobs/${job.id}`)).invoicing.requiresInvoicing, false);
      assert.equal((await ok('POST', `/jobs/${job.id}/invoice`, {})).id, invoice.id);
    },
  );
  await t.test(
    'field completion creates one private staff reminder and legacy cycle creation resolves its exact visit',
    async () => {
      const { job, visits } = await recurring('PER_VISIT', {
        startAt: '2040-02-01T04:30:00Z',
        endAt: '2040-02-01T05:30:00Z',
        assignedUserIds: [field.id],
      });
      await configure(job.id, { mode: 'AFTER_VISIT' });
      const responses = await Promise.all([complete(visits[0].id, fieldCookie), complete(visits[0].id, fieldCookie)]);
      for (const response of responses) assert.equal(response.invoicing, undefined);
      const reminders = (await rows(job.id)).items.filter((row) => row.state === 'OPEN');
      assert.equal(reminders.length, 1);
      assert.equal(reminders[0].visitId, visits[0].id);
      assert.equal(reminders[0].dueDate, day());
      await complete(visits[1].id, fieldCookie);
      const invoice = await ok('POST', `/jobs/${job.id}/billing-invoices`, {
        idempotencyKey: key(),
        visitIds: [visits[0].id],
      });
      assert.equal((await detail(reminders[0].id)).invoiceId, invoice.id);
      assert.equal((await rows(job.id)).items.filter((row) => row.state === 'OPEN').length, 1);
      assert.equal((await api('GET', `/invoicing-reminders/${reminders[0].id}`, undefined, fieldCookie)).status, 403);
    },
  );
  await t.test(
    'partial period billing retains unfinished work and late completion can resolve the remaining reminder',
    async () => {
      const { job, visits } = await recurring();
      await configure(job.id, { mode: 'NONE' });
      const reminder = await manual(job.id, {
        coverage: 'PERIOD',
        coverageStartDate: '2034-08-01',
        coverageEndDate: '2034-09-01',
      });
      await complete(visits[0].id);
      const first = await previewInvoice([reminder]);
      assert.equal(first.eligible, true);
      assert.equal(first.resolutions[0].willResolve, false);
      const firstInvoice = await createPreview(first);
      assert.equal(firstInvoice.totalCents, 1000);
      assert.equal((await detail(reminder.id)).state, 'OPEN');
      await complete(visits[1].id);
      await complete(visits[2].id);
      const second = await previewInvoice([await detail(reminder.id)]);
      assert.equal(second.resolutions[0].willResolve, true);
      assert.equal(second.totals.totalCents, 2000);
      const secondInvoice = await createPreview(second);
      assert.notEqual(secondInvoice.id, firstInvoice.id);
      assert.equal((await detail(reminder.id)).invoiceId, secondInvoice.id);
      assert.equal(
        await db.invoiceVisit.count({ where: { companyId: company.id, visitId: { in: visits.map((row) => row.id) } } }),
        3,
      );
    },
  );
  await t.test(
    'empty per-visit work stays unresolved while fixed periods bill independently of attendance',
    async () => {
      const perVisit = await recurring();
      await configure(perVisit.job.id, { mode: 'NONE' });
      const empty = await manual(perVisit.job.id, {
        coverage: 'PERIOD',
        coverageStartDate: '2035-01-01',
        coverageEndDate: '2035-02-01',
      });
      const emptyPreview = await previewInvoice([empty]);
      assert.equal(emptyPreview.eligible, false);
      assert.equal(emptyPreview.createRequest, null);
      assert.equal((await detail(empty.id)).state, 'OPEN');
      const fixed = await recurring('FIXED_PERIOD');
      await configure(fixed.job.id, { mode: 'NONE' });
      const reminder = await manual(fixed.job.id, {
        coverage: 'PERIOD',
        coverageStartDate: '2035-01-01',
        coverageEndDate: '2035-02-01',
      });
      const invoice = await createPreview(await previewInvoice([reminder]));
      assert.equal(invoice.totalCents, 1000);
      assert.equal(invoice.billingBasis, 'FIXED_PERIOD');
      assert.equal((await detail(reminder.id)).state, 'INVOICED');
      assert.equal(
        (
          await api('POST', `/jobs/${fixed.job.id}/billing-invoices`, {
            idempotencyKey: key(),
            periodStart: reminder.periodStart,
            periodEnd: reminder.periodEnd,
          })
        ).status,
        409,
      );
    },
  );
  await t.test('multiple fixed-period reminders cannot collapse two contract charges into one', async () => {
    const { job } = await recurring('FIXED_PERIOD');
    await configure(job.id, { mode: 'NONE' });
    const january = await manual(job.id, {
      coverage: 'PERIOD',
      coverageStartDate: '2035-01-01',
      coverageEndDate: '2035-02-01',
    });
    const february = await manual(job.id, {
      coverage: 'PERIOD',
      coverageStartDate: '2035-02-01',
      coverageEndDate: '2035-03-01',
    });
    const preview = await previewInvoice([january, february]);
    assert.equal(preview.eligible, false);
    assert.equal(preview.createRequest, null);
    assert.equal(await db.invoice.count({ where: { jobId: job.id } }), 0);
  });
  await t.test(
    'newly added work in an invoiced per-visit window receives a supplemental reminder without extra fixed charges',
    async () => {
      for (const basis of ['PER_VISIT', 'FIXED_PERIOD']) {
        const { job, visits } = await recurring(basis);
        await configure(job.id, { mode: 'NONE' });
        for (const visit of visits) await complete(visit.id);
        const reminder = await manual(job.id, {
          coverage: 'PERIOD',
          coverageStartDate: '2034-08-01',
          coverageEndDate: '2034-09-01',
        });
        const originalInvoice = await createPreview(await previewInvoice([reminder]));
        const added = await ok('POST', `/jobs/${job.id}/visits`, {
          startAt: '2034-08-22T04:30:00Z',
          endAt: '2034-08-22T05:30:00Z',
          assignedUserIds: [],
        });
        await complete(added.id);
        await complete(added.id);
        const open = (await rows(job.id)).items.filter((row) => row.state === 'OPEN');
        if (basis === 'PER_VISIT') {
          assert.equal(open.length, 1);
          assert.equal(open[0].source, 'LATE_VISIT');
          assert.equal(open[0].visitId, added.id);
          const supplemental = await createPreview(await previewInvoice(open));
          assert.equal(supplemental.totalCents, 1000);
          assert.notEqual(supplemental.id, originalInvoice.id);
        } else assert.equal(open.length, 0, 'Fixed price already covers late attendance');
        assert.equal(
          (await detail(reminder.id)).invoiceId,
          originalInvoice.id,
          'Original invoice history must remain unchanged',
        );
      }
    },
  );
  await t.test('stale price preview rejects atomically and a fresh preview uses changed job amounts', async () => {
    const job = await newJob(),
      reminder = await manual(job.id);
    const initial = await previewInvoice([reminder]),
      request = previewRequest(initial);
    await ok('PATCH', `/jobs/${job.id}`, {
      lineItems: [{ name: 'Revised service', quantity: 1, unitPriceCents: 2400 }],
    });
    assert.equal((await api('POST', request.path, request.body)).status, 409);
    assert.equal(await db.invoice.count({ where: { jobId: job.id } }), 0);
    assert.equal((await detail(reminder.id)).state, 'OPEN');
    const fresh = await previewInvoice([reminder]);
    assert.equal(fresh.totals.totalCents, 2400);
    assert.equal((await createPreview(fresh)).totalCents, 2400);
  });
  await t.test('new incomplete covered work invalidates a preview that promised full resolution', async () => {
    const { job, visits } = await recurring();
    await configure(job.id, { mode: 'NONE' });
    for (const visit of visits) await complete(visit.id);
    const reminder = await manual(job.id, {
      coverage: 'PERIOD',
      coverageStartDate: '2034-08-01',
      coverageEndDate: '2034-09-01',
    });
    const initial = await previewInvoice([reminder]);
    assert.equal(initial.resolutions[0].willResolve, true);
    const request = previewRequest(initial);
    await ok('POST', `/jobs/${job.id}/visits`, {
      startAt: '2034-08-22T04:30:00Z',
      endAt: '2034-08-22T05:30:00Z',
      assignedUserIds: [],
    });
    assert.equal((await api('POST', request.path, request.body)).status, 409);
    assert.equal(await db.invoice.count({ where: { jobId: job.id } }), 0);
    const fresh = await previewInvoice([reminder]);
    assert.equal(fresh.resolutions[0].willResolve, false);
  });
  await t.test('an idempotency key returning an existing one-off invoice is still bound to that job', async () => {
    const first = await newJob(),
      second = await newJob();
    const existing = await ok('POST', `/jobs/${first.id}/invoice`, {}),
      idempotencyKey = key();
    assert.equal((await ok('POST', `/jobs/${first.id}/invoice`, { idempotencyKey })).id, existing.id);
    assert.equal((await ok('POST', `/jobs/${first.id}/invoice`, { idempotencyKey })).id, existing.id);
    assert.equal((await api('POST', `/jobs/${second.id}/invoice`, { idempotencyKey })).status, 409);
    assert.equal(await db.invoice.count({ where: { jobId: second.id } }), 0);
  });
  await t.test(
    'concurrent identical creates replay one invoice and conflicting keys cannot double reserve work',
    async () => {
      const { job, visits } = await recurring();
      await configure(job.id, { mode: 'AFTER_VISIT' });
      await complete(visits[0].id);
      const reminder = (await rows(job.id)).items.find((row) => row.state === 'OPEN');
      const request = previewRequest(await previewInvoice([reminder]));
      const same = await Promise.all([ok('POST', request.path, request.body), ok('POST', request.path, request.body)]);
      assert.equal(same[0].id, same[1].id);
      assert.equal(await db.invoice.count({ where: { jobId: job.id } }), 1);
      await complete(visits[1].id);
      const next = (await rows(job.id)).items.find((row) => row.state === 'OPEN'),
        preview = await previewInvoice([next]);
      const one = previewRequest(preview),
        two = previewRequest(preview);
      const competing = await Promise.all([api('POST', one.path, one.body), api('POST', two.path, two.body)]);
      assert.deepEqual(competing.map((row) => row.status).sort(), [201, 409]);
      assert.equal(await db.invoice.count({ where: { jobId: job.id } }), 2);
    },
  );
});

test('manual reminder corrections, coverage and replay boundaries', async (t) => {
  await t.test(
    'manual creation replay is immutable, conflicting reuse rejects, and dismissal remains history',
    async () => {
      const job = await newJob(),
        body = { jobId: job.id, dueDate: day(), coverage: 'JOB', note: 'Original request', idempotencyKey: key() };
      const original = await ok('POST', '/invoicing-reminders', body);
      const edited = await ok('PATCH', `/invoicing-reminders/${original.id}`, {
        version: original.version,
        note: 'Correction',
        dueDate: day(1),
      });
      const replay = await ok('POST', '/invoicing-reminders', body);
      assert.deepEqual(replay, original);
      assert.equal((await api('POST', '/invoicing-reminders', { ...body, note: 'Different request' })).status, 409);
      const dismissed = await ok('POST', `/invoicing-reminders/${original.id}/dismiss`, {
        version: edited.version,
        reason: 'No charge required',
      });
      assert.equal(dismissed.state, 'DISMISSED');
      assert.equal(dismissed.invoiceId, null);
      assert.equal(
        (
          await api('PATCH', `/invoicing-reminders/${original.id}`, {
            version: dismissed.version,
            note: 'Must not resurrect',
          })
        ).status,
        409,
      );
      assert.ok(
        (await ok('GET', `/invoicing-reminders/${original.id}/history`)).items.some(
          (entry) => entry.reason === 'No charge required',
        ),
      );
    },
  );
  await t.test('foreign resources, mixed jobs and coverage mismatch cannot create or consume invoices', async () => {
    const first = await newJob(),
      second = await newJob();
    const firstReminder = await manual(first.id),
      secondReminder = await manual(second.id);
    assert.equal((await api('GET', `/invoicing-reminders/${firstReminder.id}`, undefined, foreignCookie)).status, 404);
    assert.equal(
      (
        await api(
          'POST',
          '/invoicing-reminders',
          { jobId: first.id, dueDate: day(), coverage: 'JOB', idempotencyKey: key() },
          foreignCookie,
        )
      ).status,
      404,
    );
    assert.equal(
      (await api('POST', '/invoicing-reminders/preview-invoice', { reminders: refs([firstReminder, secondReminder]) }))
        .status,
      400,
    );
    assert.equal(
      (await api('POST', `/jobs/${first.id}/invoice`, { reminders: refs([secondReminder]), idempotencyKey: key() }))
        .status,
      400,
    );
    assert.equal(await db.invoice.count({ where: { jobId: { in: [first.id, second.id] } } }), 0);
    assert.equal((await detail(firstReminder.id)).state, 'OPEN');
    assert.equal((await detail(secondReminder.id)).state, 'OPEN');
  });
  await t.test('overlapping service windows reject while adjacent windows remain independent', async () => {
    const { job } = await recurring('FIXED_PERIOD');
    await configure(job.id, { mode: 'NONE' });
    await manual(job.id, { coverage: 'PERIOD', coverageStartDate: '2035-06-01', coverageEndDate: '2035-07-01' });
    assert.equal(
      (
        await api('POST', '/invoicing-reminders', {
          jobId: job.id,
          dueDate: day(),
          coverage: 'PERIOD',
          coverageStartDate: '2035-06-15',
          coverageEndDate: '2035-07-15',
          idempotencyKey: key(),
        })
      ).status,
      409,
    );
    const adjacent = await manual(job.id, {
      coverage: 'PERIOD',
      coverageStartDate: '2035-07-01',
      coverageEndDate: '2035-08-01',
    });
    assert.equal(adjacent.state, 'OPEN');
    assert.equal(
      (
        await api('POST', '/invoicing-reminders', {
          jobId: job.id,
          dueDate: day(),
          coverage: 'JOB',
          visitId: 'unexpected',
          idempotencyKey: key(),
        })
      ).status,
      400,
    );
  });
});
