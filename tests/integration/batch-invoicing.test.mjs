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
const password = `Batch-verification-${randomUUID()}`;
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
async function api(method, path, body, cookie = adminCookie, extraHeaders = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...extraHeaders,
    },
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
async function ok(method, path, body, cookie = adminCookie, extraHeaders) {
  const result = await api(method, path, body, cookie, extraHeaders);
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
async function start() {
  logs = '';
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
  for (let attempt = 0; attempt < 240; attempt++) {
    if (server.exitCode !== null) throw new Error(`Batch API exited: ${logs}`);
    try {
      if ((await fetch(base + '/health')).ok) return;
    } catch {}
    await delay(250);
  }
  throw new Error(`Batch API readiness failed: ${logs}`);
}
async function stop() {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
}
const line = (price = 1000, extra = {}) => ({
  name: 'Customer-facing service',
  quantity: 1,
  unitPriceCents: price,
  unitCostCents: 111,
  ...extra,
});
const newJob = (extra) =>
  ok('POST', '/jobs', { clientId: client.id, title: `INTERNAL JOB ${key()}`, lineItems: [line()], ...extra });
const newClient = (extra) =>
  ok('POST', '/clients', { name: `Batch client ${key()}`, email: `batch-${key()}@example.invalid`, ...extra });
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
const ref = ({ id, version }) => ({ id, version });
const oneOff = (job, reminders) => ({
  jobId: job.id,
  kind: 'ONE_OFF',
  ...(reminders ? { reminders: reminders.map(ref) } : {}),
});
const explicit = (selections) => ({ selectionMode: 'EXPLICIT_JOBS', selections });
const due = (selections) => ({ selectionMode: 'DUE_REMINDERS', selections });
const preview = (input) => ok('POST', '/invoice-batches/preview', input);
async function request(input, idempotencyKey = key()) {
  const result = await preview(input);
  assert.equal(result.eligible, true, JSON.stringify(result.reasons));
  assert.match(result.previewToken, /^[a-f0-9]{64}$/);
  return { ...input, previewToken: result.previewToken, idempotencyKey };
}
async function create(input, idempotencyKey) {
  return ok('POST', '/invoice-batches', await request(input, idempotencyKey));
}
const invoice = (id) => ok('GET', `/invoices/${id}`);
async function recurring(basis = 'PER_VISIT', extra = {}) {
  const job = await newJob(extra);
  const series = await ok('POST', `/jobs/${job.id}/recurrence`, {
    startAt: '2042-01-01T04:30:00Z',
    endAt: '2042-01-01T05:30:00Z',
    frequency: 'WEEKLY',
    occurrences: 3,
    assignedUserIds: [],
  });
  await ok('PATCH', `/jobs/${job.id}/billing`, { basis });
  const plan = await ok('GET', `/jobs/${job.id}/invoicing-plan`);
  await ok('PATCH', `/jobs/${job.id}/invoicing-plan`, { version: plan.version, mode: 'NONE' });
  return { job, visits: series.visits };
}
const complete = (id) => ok('PATCH', `/visits/${id}`, { status: 'COMPLETED' });
const totals = (value) =>
  Object.fromEntries(['subtotalCents', 'discountCents', 'taxCents', 'totalCents'].map((name) => [name, value[name]]));
async function billingCounts() {
  const where = { companyId: company.id };
  return Promise.all([
    db.invoice.count({ where }),
    db.invoiceBatch.count({ where }),
    db.invoiceVisit.count({ where }),
    db.payment.count({ where }),
    db.outboxEvent.count({ where }),
    db.reminderEpisode.count({ where }),
  ]);
}

// The API process (or a database default) stamps availableAt with a different clock than this test process; on
// Windows that clock can read a few milliseconds ahead, so claim no earlier than the stored stamp.
async function claimableAt(outboxId) {
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
  return new Date(Math.max(Date.now(), event.availableAt.getTime()));
}
before(async () => {
  company = await db.company.create({
    data: { name: `Batch verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreignCompany = await db.company.create({ data: { name: `Batch isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  [admin, office, field, outsider] = await Promise.all([
    user('batch-admin', 'ADMIN'),
    user('batch-office', 'OFFICE'),
    user('batch-field', 'FIELD'),
    user('batch-outsider', 'ADMIN', foreignCompany.id),
  ]);
  await start();
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await newClient();
});
after(async () => {
  await stop();
  await db.$disconnect();
});

test('batch input, due eligibility and company boundaries', async (t) => {
  await t.test('only office roles can inspect or create batches and all inputs reject extra authority', async () => {
    const job = await newJob(),
      input = explicit([oneOff(job)]),
      body = await request(input);
    for (const [method, path, value] of [
      ['GET', '/invoice-batches/options', undefined],
      ['POST', '/invoice-batches/preview', input],
      ['POST', '/invoice-batches', body],
    ]) {
      assert.equal((await api(method, path, value, fieldCookie)).status, 403);
      assert.equal((await api(method, path, value, null)).status, 401);
    }
    assert.equal((await api('POST', '/invoice-batches/preview', input, foreignCookie)).status, 404);
    for (const invalid of [
      { ...input, companyId: foreignCompany.id },
      { ...input, selections: [{ ...oneOff(job), totalCents: 1 }] },
      { ...input, selections: [oneOff(job), oneOff(job)] },
      { ...input, selections: [] },
      { ...input, selections: [{ jobId: job.id, kind: 'ONE_OFF', completeVisits: [] }] },
      { ...input, dueAt: 'not-a-date' },
    ])
      assert.equal((await api('POST', '/invoice-batches/preview', invalid)).status, 400);
    assert.equal((await api('POST', '/invoice-batches', { ...body, previewToken: 'x' })).status, 400);
    assert.equal((await api('POST', '/invoice-batches', { ...body, recipients: [] })).status, 400);
    const made = await ok('POST', '/invoice-batches', body, officeCookie);
    assert.equal((await api('GET', `/invoice-batches/${made.batchId}`, undefined, fieldCookie)).status, 403);
    assert.equal((await api('GET', `/invoice-batches/${made.batchId}`, undefined, foreignCookie)).status, 404);
    assert.deepEqual(await ok('GET', `/invoice-batches/${made.batchId}`), made);
  });
  await t.test(
    'due-only options exclude future reminders while explicit manual selection remains distinct',
    async () => {
      const todayJob = await newJob(),
        futureJob = await newJob();
      const today = await manual(todayJob.id),
        future = await manual(futureJob.id, { dueDate: day(2) });
      const options = await ok('GET', `/invoice-batches/options?clientId=${client.id}&limit=100`);
      assert.equal(options.companyTimeZone, 'Asia/Kolkata');
      assert.ok(options.items.some((row) => row.id === todayJob.id));
      assert.ok(!options.items.some((row) => row.id === futureJob.id));
      const all = await ok('GET', `/invoice-batches/options?clientId=${client.id}&dueOnly=false&limit=100`);
      assert.ok(all.items.some((row) => row.id === futureJob.id));
      assert.equal((await preview(due([oneOff(todayJob, [today])]))).eligible, true);
      assert.equal((await preview(due([oneOff(futureJob, [future])]))).eligible, false);
      assert.equal((await preview(explicit([oneOff(futureJob)]))).eligible, true);
      assert.equal((await api('POST', '/invoice-batches/preview', due([oneOff(todayJob)]))).status, 400);
      const wrong = await api('POST', '/invoice-batches/preview', due([oneOff(todayJob, [future])]));
      assert.ok([400, 404].includes(wrong.status));
      for (const query of ['limit=101', 'offset=-1', 'dueOnly=maybe', 'companyId=foreign'])
        assert.equal((await api('GET', `/invoice-batches/options?${query}`)).status, 400);
    },
  );
});

test('combined invoice source money, replay and compatibility', async (t) => {
  await t.test(
    'same-client source sums preserve discount tax, retain job allocations and create drafts only',
    async () => {
      const taxable = await newJob({ lineItems: [line(10000)], discountCents: 5000, taxBps: 1000 });
      const exempt = await newJob({ lineItems: [line(10000, { taxable: false })], taxBps: 1000 });
      const reminders = [await manual(taxable.id), await manual(exempt.id)];
      const input = {
        ...due([oneOff(taxable, [reminders[0]]), oneOff(exempt, [reminders[1]])]),
        dueAt: '2042-03-01T06:30:00.000Z',
      };
      const seen = await preview(input),
        body = await request(input),
        before = await billingCounts();
      assert.equal(seen.groups.length, 1);
      assert.deepEqual(seen.groups[0].totals, {
        subtotalCents: 20000,
        discountCents: 5000,
        taxCents: 500,
        totalCents: 15500,
      });
      const created = await ok('POST', '/invoice-batches', body);
      assert.equal(created.invoices.length, 1);
      assert.deepEqual(new Set(created.resolvedReminderIds), new Set(reminders.map((row) => row.id)));
      assert.deepEqual(created.completedVisitIds, []);
      const record = await invoice(created.invoices[0].id);
      assert.deepEqual(totals(record), seen.groups[0].totals);
      assert.equal(record.status, 'DRAFT');
      assert.equal(record.issuedAt, null);
      assert.equal(record.paidCents, 0);
      assert.equal(record.dueAt, input.dueAt);
      assert.equal(record.jobId, null);
      assert.equal(record.pricingMode, 'SOURCE_SUM');
      assert.equal(record.capabilities.canEditAmounts, false);
      assert.equal(record.sourceJobs.length, 2);
      assert.equal(record.sourceJobs.find((row) => row.jobId === taxable.id).totalCents, 5500);
      assert.equal(record.sourceJobs.find((row) => row.jobId === exempt.id).totalCents, 10000);
      assert.deepEqual(
        (await billingCounts()).map((value, index) => value - before[index]),
        [1, 1, 0, 0, 0, 0],
      );
      assert.deepEqual(await ok('POST', '/invoice-batches', body), created);
      assert.equal((await api('POST', '/invoice-batches', { ...body, dueAt: '2042-03-02T06:30:00.000Z' })).status, 409);
      assert.equal((await api('POST', '/invoice-batches', body, officeCookie)).status, 409);
      assert.equal(
        (
          await api('PATCH', `/invoices/${record.id}`, {
            clientId: client.id,
            title: 'Attempted rewrite',
            lineItems: [line(1)],
          })
        ).status,
        409,
      );
      for (const source of [taxable, exempt]) {
        const history = await ok('GET', `/jobs/${source.id}`);
        assert.equal(history.invoices.filter((row) => row.id === record.id).length, 1);
        assert.equal((await api('PATCH', `/jobs/${source.id}`, { lineItems: [line(1)] })).status, 409);
        const legacy = await api('POST', `/jobs/${source.id}/invoice`, {});
        assert.ok(legacy.status === 409 || (legacy.status === 201 && legacy.data.id === record.id));
        assert.equal(
          (
            await api('POST', '/invoicing-reminders', {
              jobId: source.id,
              coverage: 'JOB',
              dueDate: day(),
              idempotencyKey: key(),
            })
          ).status,
          409,
        );
      }
      await ok('POST', `/invoices/${record.id}/issue`, {});
      const report = await ok('GET', '/reports');
      assert.equal(report.jobs.find((row) => row.id === taxable.id).revenueCents, 5000);
      assert.equal(report.jobs.find((row) => row.id === exempt.id).revenueCents, 10000);
      await stop();
      await start();
      assert.deepEqual(
        await ok('POST', '/invoice-batches', body),
        created,
        'Replay survives process restart and invoice issuance',
      );
    },
  );
  await t.test(
    'different clients and effective tax rates produce separate invoices with exact source totals',
    async () => {
      const second = await newClient();
      const jobs = [
        await newJob({ taxBps: 0 }),
        await newJob({ taxBps: 1000 }),
        await newJob({ clientId: second.id, taxBps: 1000 }),
      ];
      const input = explicit(jobs.map((job) => oneOff(job))),
        seen = await preview(input);
      assert.equal(seen.groups.length, 3);
      assert.deepEqual(
        seen.groups.map((group) => group.totals.totalCents).sort((a, b) => a - b),
        [1000, 1100, 1100],
      );
      const created = await create(input);
      assert.equal(created.invoices.length, 3);
      assert.deepEqual(
        new Set(created.invoices.flatMap((row) => row.sourceJobIds)),
        new Set(jobs.map((job) => job.id)),
      );
      assert.equal(
        (await invoice(created.invoices[0].id)).capabilities.canEditAmounts,
        false,
        'Single-source batch results are immutable too',
      );
    },
  );
  await t.test(
    'legacy editable one-off invoices synchronize attribution and standalone invoices invent no job',
    async () => {
      const job = await newJob(),
        legacy = await ok('POST', `/jobs/${job.id}/invoice`, {});
      const changed = await ok('PATCH', `/invoices/${legacy.id}`, {
        clientId: client.id,
        title: 'Legacy revised draft',
        lineItems: [line(3333)],
        taxBps: 700,
        discountCents: 333,
      });
      const current = await invoice(changed.id);
      assert.equal(current.pricingMode, 'DOCUMENT');
      assert.equal(current.capabilities.canEditAmounts, true);
      assert.equal(current.sourceJobs.length, 1);
      assert.deepEqual(totals(current.sourceJobs[0]), totals(current));
      assert.deepEqual(totals(current.sourceJobs[0].charges[0]), totals(current));
      await ok('POST', `/invoices/${current.id}/issue`, {});
      assert.equal(
        (await ok('GET', '/reports')).jobs.find((row) => row.id === job.id).revenueCents,
        3000,
        'Scalar and membership must never count twice',
      );
      const standalone = await ok('POST', '/invoices', {
        clientId: client.id,
        title: 'Standalone',
        lineItems: [line()],
      });
      assert.deepEqual((await invoice(standalone.id)).sourceJobs, []);
    },
  );
});

test('batch recurring service coverage and visit completion', async (t) => {
  await t.test('per-visit invoices preserve different historical tax snapshots and source rounding', async () => {
    const { job, visits } = await recurring('PER_VISIT', { lineItems: [line(105)], taxBps: 1000, discountCents: 5 });
    await ok('PATCH', `/visits/${visits[1].id}/pricing`, { lineItems: [line(205)], taxBps: 2000 });
    await complete(visits[0].id);
    await complete(visits[1].id);
    const input = explicit([{ jobId: job.id, kind: 'PER_VISIT' }]),
      seen = await preview(input);
    assert.equal(seen.groups.length, 2);
    assert.deepEqual(
      seen.groups.map((group) => group.totals.totalCents).sort((a, b) => a - b),
      [110, 240],
    );
    assert.equal(seen.visits.find((row) => row.id === visits[2].id).selected, false);
    const created = await create(input);
    assert.equal(created.invoices.length, 2);
    assert.deepEqual(created.completedVisitIds, []);
    const reserved = await db.invoiceVisit.findMany({ where: { visitId: { in: visits.map((row) => row.id) } } });
    assert.equal(reserved.length, 2);
    assert.ok(reserved.every((row) => row.chargeId));
    assert.equal((await db.visit.findUniqueOrThrow({ where: { id: visits[2].id } })).status, 'SCHEDULED');
    assert.equal((await api('PATCH', `/jobs/${job.id}/billing`, { basis: 'FIXED_PERIOD' })).status, 409);
  });
  await t.test(
    'partial per-visit coverage retains its reminder until remaining work is explicitly selected',
    async () => {
      const { job, visits } = await recurring();
      await complete(visits[0].id);
      const reminder = await manual(job.id, {
        coverage: 'PERIOD',
        coverageStartDate: '2042-01-01',
        coverageEndDate: '2042-02-01',
      });
      const input = due([{ jobId: job.id, kind: 'PER_VISIT', reminders: [ref(reminder)] }]);
      const seen = await preview(input);
      assert.equal(seen.eligible, true);
      assert.equal(seen.visits.filter((row) => row.selected).length, 1);
      assert.equal(seen.reminderResolutions[0].willResolve, false);
      const created = await create(input);
      assert.deepEqual(created.retainedReminderIds, [reminder.id]);
      const retained = await ok('GET', `/invoicing-reminders/${reminder.id}`);
      assert.equal(retained.state, 'OPEN');
      const completion = due([
        {
          jobId: job.id,
          kind: 'PER_VISIT',
          reminders: [ref(retained)],
          visitIds: visits.slice(1).map((row) => row.id),
          completeVisits: visits.slice(1).map((row) => ({ id: row.id, completeAnyway: false })),
        },
      ]);
      const before = await preview(completion);
      assert.equal(before.eligible, true);
      assert.equal(before.completionWarnings.length, 2);
      assert.ok(
        (await db.visit.findMany({ where: { id: { in: visits.slice(1).map((row) => row.id) } } })).every(
          (row) => row.status === 'SCHEDULED',
        ),
        'Preview is read-only',
      );
      const finished = await create(completion);
      assert.deepEqual(new Set(finished.completedVisitIds), new Set(visits.slice(1).map((row) => row.id)));
      assert.deepEqual(finished.resolvedReminderIds, [reminder.id]);
      assert.equal((await ok('GET', `/invoicing-reminders/${reminder.id}`)).state, 'INVOICED');
      assert.equal(await db.invoiceVisit.count({ where: { visitId: { in: visits.map((row) => row.id) } } }), 3);
      const resolution = await ok('GET', `/invoicing-reminders/${reminder.id}`);
      assert.deepEqual(
        new Set(resolution.invoices.map((row) => row.id)),
        new Set([...created.invoices, ...finished.invoices].map((row) => row.id)),
        'Resolved period links both earlier partial and final invoices',
      );
    },
  );
  await t.test(
    'split-tax visit reminders link their own invoice and aggregate coverage links every contributing invoice',
    async () => {
      const { job, visits } = await recurring('PER_VISIT', { taxBps: 500 });
      await ok('PATCH', `/visits/${visits[1].id}/pricing`, { lineItems: [line(2000)], taxBps: 1000 });
      await complete(visits[0].id);
      await complete(visits[1].id);
      await ok('PATCH', `/visits/${visits[2].id}`, { status: 'CANCELLED' });
      const visitReminders = [
        await manual(job.id, { coverage: 'VISIT', visitId: visits[0].id }),
        await manual(job.id, { coverage: 'VISIT', visitId: visits[1].id }),
      ];
      const period = await manual(job.id, {
        coverage: 'PERIOD',
        coverageStartDate: '2042-01-01',
        coverageEndDate: '2042-02-01',
      });
      const input = due([{ jobId: job.id, kind: 'PER_VISIT', reminders: [...visitReminders, period].map(ref) }]);
      const made = await create(input);
      assert.equal(made.invoices.length, 2);
      for (let index = 0; index < visitReminders.length; index++) {
        const current = await ok('GET', `/invoicing-reminders/${visitReminders[index].id}`);
        const reserved = await db.invoiceVisit.findUniqueOrThrow({ where: { visitId: visits[index].id } });
        assert.equal(current.invoiceId, reserved.invoiceId);
        assert.deepEqual(
          current.invoices.map((row) => row.id),
          [reserved.invoiceId],
        );
      }
      const current = await ok('GET', `/invoicing-reminders/${period.id}`);
      assert.equal(current.state, 'INVOICED');
      assert.deepEqual(new Set(current.invoices.map((row) => row.id)), new Set(made.invoices.map((row) => row.id)));
    },
  );
  await t.test(
    'multiple fixed periods remain separate full charges and reserve only observed completed visits',
    async () => {
      const { job, visits } = await recurring('FIXED_PERIOD', {
        lineItems: [line(1000)],
        discountCents: 100,
        taxBps: 1000,
      });
      await complete(visits[0].id);
      const periods = [
        { periodStart: '2042-01-01T00:00:00.000Z', periodEnd: '2042-02-01T00:00:00.000Z' },
        { periodStart: '2042-02-01T00:00:00.000Z', periodEnd: '2042-03-01T00:00:00.000Z' },
      ];
      const input = explicit([{ jobId: job.id, kind: 'FIXED_PERIOD', periods }]),
        seen = await preview(input);
      assert.equal(seen.groups.length, 1);
      assert.equal(seen.groups[0].charges.length, 2);
      assert.deepEqual(seen.groups[0].totals, {
        subtotalCents: 2000,
        discountCents: 200,
        taxCents: 180,
        totalCents: 1980,
      });
      const made = await create(input),
        record = await invoice(made.invoices[0].id);
      assert.equal(record.sourceJobs[0].charges.length, 2);
      assert.deepEqual(totals(record), seen.groups[0].totals);
      assert.deepEqual(made.completedVisitIds, []);
      assert.equal((await db.visit.findUniqueOrThrow({ where: { id: visits[1].id } })).status, 'SCHEDULED');
      const conflict = await api('POST', `/jobs/${job.id}/billing-invoices`, { ...periods[1], idempotencyKey: key() });
      assert.equal(conflict.status, 409);
      assert.equal(
        (
          await api('POST', '/invoicing-reminders', {
            jobId: job.id,
            coverage: 'PERIOD',
            dueDate: day(),
            coverageStartDate: '2042-01-15',
            coverageEndDate: '2042-02-15',
            idempotencyKey: key(),
          })
        ).status,
        409,
      );
      assert.equal(
        (
          await preview(
            explicit([
              {
                jobId: job.id,
                kind: 'FIXED_PERIOD',
                periods: [{ periodStart: '2042-01-15T00:00:00.000Z', periodEnd: '2042-02-15T00:00:00.000Z' }],
              },
            ]),
          )
        ).eligible,
        false,
      );
      await complete(visits[1].id);
      const billing = await ok('GET', `/jobs/${job.id}/billing`);
      assert.ok(
        !billing.completedUnbilledVisits.some((row) => row.id === visits[1].id),
        'Late completion in a billed fixed period does not create another service charge',
      );
    },
  );
  await t.test(
    'required checklists need separate acknowledgment and stale answers roll back every draft and completion',
    async () => {
      const template = await ok('POST', '/checklist-templates', {
        name: `Batch required inspection ${suffix}`,
        autoAttachJobs: true,
        autoAttachAssessments: false,
        sections: [
          {
            id: 'inspection',
            title: 'Inspection',
            fields: [{ id: 'safe', type: 'CHECKBOX', label: 'Site is safe', required: true }],
          },
        ],
      });
      try {
        const { job, visits } = await recurring(),
          other = await newJob();
        const completion = {
          jobId: job.id,
          kind: 'PER_VISIT',
          visitIds: [visits[0].id],
          completeVisits: [{ id: visits[0].id, completeAnyway: false }],
        };
        const rejected = await preview(explicit([completion, oneOff(other)]));
        assert.equal(rejected.eligible, false);
        assert.equal(rejected.previewToken, null);
        assert.ok(rejected.completionWarnings.some((row) => row.visitId === visits[0].id && row.requiresOverride));
        const input = explicit([
          { ...completion, completeVisits: [{ id: visits[0].id, completeAnyway: true }] },
          oneOff(other),
        ]);
        const body = await request(input),
          [instance] = await ok('GET', `/visits/${visits[0].id}/checklists`),
          before = await billingCounts();
        await ok('POST', `/checklist-instances/${instance.id}/save`, {
          version: instance.version,
          idempotencyKey: key(),
          answers: { safe: true },
        });
        assert.equal((await api('POST', '/invoice-batches', body)).status, 409);
        assert.deepEqual(await billingCounts(), before);
        assert.equal((await db.visit.findUniqueOrThrow({ where: { id: visits[0].id } })).status, 'SCHEDULED');
        const [current] = await ok('GET', `/visits/${visits[0].id}/checklists`);
        await ok('POST', `/checklist-instances/${current.id}/save`, {
          version: current.version,
          idempotencyKey: key(),
          answers: {},
        });
        const made = await create(input);
        assert.deepEqual(made.completedVisitIds, [visits[0].id]);
        const overrides = await db.auditLog.findMany({
          where: { companyId: company.id, action: 'checklist.completion_override', entityId: visits[0].id },
        });
        assert.equal(overrides.length, 1);
        assert.ok((await db.visit.findUniqueOrThrow({ where: { id: visits[0].id } })).completedAt);
      } finally {
        const current = await ok('GET', `/checklist-templates/${template.id}`);
        await ok('PATCH', `/checklist-templates/${template.id}`, {
          version: current.version,
          name: current.name,
          description: current.description ?? '',
          autoAttachJobs: false,
          autoAttachAssessments: false,
          ...current.definition,
        });
      }
    },
  );
  await t.test('canceled and unacknowledged unfinished visits never become invoice claims', async () => {
    const { job, visits } = await recurring();
    await ok('PATCH', `/visits/${visits[0].id}`, { status: 'CANCELLED' });
    const canceled = await preview(
      explicit([
        {
          jobId: job.id,
          kind: 'PER_VISIT',
          visitIds: [visits[0].id],
          completeVisits: [{ id: visits[0].id, completeAnyway: true }],
        },
      ]),
    );
    assert.equal(canceled.eligible, false);
    const unfinished = await preview(explicit([{ jobId: job.id, kind: 'PER_VISIT', visitIds: [visits[1].id] }]));
    assert.equal(unfinished.eligible, false);
    assert.equal(await db.invoiceVisit.count({ where: { visitId: { in: visits.map((row) => row.id) } } }), 0);
  });
});

test('batch recipient privacy and public service attribution', async (t) => {
  await t.test(
    'only identities authorized for all service properties receive originals, reminders and payment receipts',
    async () => {
      const customer = await newClient();
      const propertyA = await ok('POST', `/clients/${customer.id}/properties`, {
        name: 'North workshop',
        address: '10 Synthetic North Road',
      });
      const propertyB = await ok('POST', `/clients/${customer.id}/properties`, {
        name: 'South workshop',
        address: '20 Synthetic South Road',
      });
      const addContact = (name, propertyIds, email = `${name}-${suffix}@example.invalid`) =>
        ok('POST', `/clients/${customer.id}/contacts`, {
          name,
          email,
          isBillingContact: true,
          ...(propertyIds ? { propertyIds } : {}),
        });
      const north = await addContact('north-only', [propertyA.id]);
      const south = await addContact('south-only', [propertyB.id]);
      const global = await addContact('global');
      const shared = await addContact('shared', [propertyA.id, propertyB.id]);
      const jobs = [
        await newJob({ clientId: customer.id, propertyId: propertyA.id, lineItems: [line(2000)] }),
        await newJob({ clientId: customer.id, propertyId: propertyB.id, lineItems: [line(3000)] }),
      ];
      const input = { ...explicit(jobs.map((job) => oneOff(job))), dueAt: '2020-01-01T06:30:00.000Z' },
        seen = await preview(input),
        group = seen.groups[0];
      const expected = [customer.email, global.email, shared.email].sort();
      assert.deepEqual(group.plannedRecipients.map((row) => row.email).sort(), expected);
      assert.deepEqual(
        new Set(group.excludedRecipients.map((row) => row.recipient.contactId)),
        new Set([north.id, south.id]),
      );
      const created = await create(input),
        record = await invoice(created.invoices[0].id);
      assert.equal(record.propertyId, null);
      assert.deepEqual(
        record.sourceJobs.map((row) => row.serviceAddress.address).sort(),
        [propertyA.address, propertyB.address].sort(),
      );
      const access = await ok('POST', `/clients/${customer.id}/portal-access`, {});
      const token = new URLSearchParams(new URL(access.url).hash.slice(1)).get('token');
      const portal = () => ok('GET', '/portal', undefined, null, { 'x-portal-token': token });
      assert.ok(!(await portal()).invoices.some((row) => row.id === record.id));
      // Manual reminder sends require an enabled slot; this company is isolated to this suite.
      const settings = await ok('GET', '/reminder-settings');
      await ok('PATCH', '/reminder-settings', {
        version: settings.version,
        quoteRules: settings.quoteRules,
        invoiceRules: settings.invoiceRules.map((rule) => ({ ...rule, enabled: rule.slot === 1 })),
      });
      await ok('POST', `/invoices/${record.id}/issue`, {});
      const { RemindersService } = require('../../apps/api/dist/reminders/reminders.service.js');
      const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
      const reminders = new RemindersService(db),
        delivered = [];
      for (let count = 0; count < 100 && (await reminders.reconcileOnce(new Date(), company.id)); count++);
      const adapter = {
        config: { enabled: true },
        async deliver(message) {
          delivered.push(message);
          return { destination: 'IN_MEMORY_TEST_ONLY' };
        },
      };
      const worker = new CommunicationsService(db, adapter, undefined, reminders);
      const document = await ok('GET', `/invoices/${record.id}/reminders`);
      assert.equal(
        await worker.runOnce(await claimableAt(document.episode.originalOutboxId), document.episode.originalOutboxId),
        true,
      );
      assert.deepEqual(delivered.at(-1).to.slice().sort(), expected);
      await ok('POST', `/invoices/${record.id}/payments`, { amountCents: 500, method: 'CASH', idempotencyKey: key() });
      const receipt = await db.outboxEvent.findFirstOrThrow({
        where: {
          companyId: company.id,
          type: 'payment.receipt_requested',
          payload: { path: ['invoiceId'], equals: record.id },
        },
        orderBy: { createdAt: 'desc' },
      });
      assert.equal(await worker.runOnce(await claimableAt(receipt.id), receipt.id), true);
      assert.deepEqual(delivered.at(-1).to.slice().sort(), expected);
      // Changing authorization cannot add a previously excluded contact to the original audience.
      await ok('PATCH', `/clients/${customer.id}/contacts/${north.id}`, { propertyIds: [propertyA.id, propertyB.id] });
      await ok('PATCH', `/clients/${customer.id}/contacts/${shared.id}`, { propertyIds: [propertyA.id] });
      const current = await ok('GET', `/invoices/${record.id}/reminders`);
      const occurrence = current.occurrences.find((row) => row.slot === 1 && row.episodeId === current.episode.id);
      assert.ok(occurrence);
      const queued = await ok('POST', `/reminders/${occurrence.id}/send`, {
        version: occurrence.version,
        idempotencyKey: key(),
      });
      assert.equal(await worker.runOnce(await claimableAt(queued.outboxId), queued.outboxId), true);
      assert.deepEqual(delivered.at(-1).to.slice().sort(), [customer.email, global.email].sort());
      const publicRecord = (await portal()).invoices.find((row) => row.id === record.id);
      assert.ok(publicRecord);
      assert.equal(publicRecord.balanceCents, 4500);
      assert.equal(publicRecord.sourceJobs.length, 2);
      const { DocumentsService } = require('../../apps/api/dist/documents/documents.service.js');
      const model = await new DocumentsService(db).model(
        { id: admin.id, companyId: company.id, role: 'ADMIN' },
        'invoice',
        record.id,
      );
      assert.equal(model.sourceJobs.length, 2);
      for (const projection of [publicRecord, model]) {
        const text = JSON.stringify(projection);
        for (const hidden of ['unitCostCents', 'actorId', 'completeAnyway', 'checklist', 'INTERNAL JOB'])
          assert.ok(!text.includes(hidden), `Public data contains ${hidden}`);
        for (const property of [propertyA, propertyB]) assert.ok(text.includes(property.address));
      }
      const pdf = await fetch(`${base}/invoices/${record.id}/pdf`, { headers: { Cookie: adminCookie } });
      assert.equal(pdf.status, 200);
      assert.match(pdf.headers.get('content-type'), /^application\/pdf/);
      assert.equal(
        Buffer.from(await pdf.arrayBuffer())
          .subarray(0, 5)
          .toString(),
        '%PDF-',
      );
      for (const property of [propertyA, propertyB])
        assert.equal(
          (await ok('GET', `/properties/${property.id}`)).invoices.filter((row) => row.id === record.id).length,
          1,
        );
      await ok('PATCH', `/properties/${propertyA.id}`, { address: 'Changed current address' });
      assert.equal(
        (await invoice(record.id)).sourceJobs.find((row) => row.propertyId === propertyA.id).serviceAddress.address,
        propertyA.address,
        'Customer service snapshot does not follow later address edits',
      );
      const report = await ok('GET', '/reports');
      assert.equal(report.jobs.find((row) => row.id === jobs[0].id).revenueCents, 2000);
      assert.equal(report.jobs.find((row) => row.id === jobs[1].id).revenueCents, 3000);
    },
  );
  await t.test(
    'a property-less source requires global contact authorization and no-email drafts remain valid',
    async () => {
      const customer = await newClient({ email: undefined });
      const property = await ok('POST', `/clients/${customer.id}/properties`, {
        name: 'Service location',
        address: '30 Synthetic Road',
      });
      const scoped = await ok('POST', `/clients/${customer.id}/contacts`, {
        name: 'Scoped contact',
        email: `scoped-${suffix}@example.invalid`,
        isBillingContact: true,
        propertyIds: [property.id],
      });
      const jobs = [
        await newJob({ clientId: customer.id, propertyId: property.id }),
        await newJob({ clientId: customer.id }),
      ];
      const input = explicit(jobs.map((job) => oneOff(job))),
        seen = await preview(input);
      assert.equal(seen.eligible, true);
      assert.deepEqual(seen.groups[0].plannedRecipients, []);
      assert.equal(seen.groups[0].excludedRecipients[0].recipient.contactId, scoped.id);
      const made = await create(input);
      assert.equal(made.invoices.length, 1);
      assert.equal((await ok('POST', `/invoices/${made.invoices[0].id}/issue`, {})).status, 'ISSUED');
    },
  );
});

test('batch freshness, atomicity and competing claims', async (t) => {
  await t.test(
    'price, recipient and service-address edits invalidate previews without persisting partial results',
    async () => {
      const customer = await newClient();
      const property = await ok('POST', `/clients/${customer.id}/properties`, {
        name: 'Mutable fixture',
        address: '40 Synthetic Road',
      });
      const job = await newJob({ clientId: customer.id, propertyId: property.id }),
        input = explicit([oneOff(job)]);
      const changes = [
        () => ok('PATCH', `/jobs/${job.id}`, { lineItems: [line(2222)] }),
        () =>
          ok('POST', `/clients/${customer.id}/contacts`, {
            name: 'New billing identity',
            email: `new-${suffix}@example.invalid`,
            isBillingContact: true,
          }),
        () => ok('PATCH', `/properties/${property.id}`, { address: 'Changed before commit' }),
      ];
      for (const change of changes) {
        const body = await request(input),
          before = await billingCounts();
        await change();
        assert.equal((await api('POST', '/invoice-batches', body)).status, 409);
        assert.deepEqual(await billingCounts(), before);
      }
      await create(input);
    },
  );
  await t.test('unselected covered visits and reminder versions are part of preview freshness', async () => {
    const { job, visits } = await recurring();
    await complete(visits[0].id);
    const reminder = await manual(job.id, {
      coverage: 'PERIOD',
      coverageStartDate: '2042-01-01',
      coverageEndDate: '2042-02-01',
    });
    const input = due([{ jobId: job.id, kind: 'PER_VISIT', reminders: [ref(reminder)], visitIds: [visits[0].id] }]);
    const body = await request(input);
    await complete(visits[1].id);
    const before = await billingCounts();
    assert.equal((await api('POST', '/invoice-batches', body)).status, 409);
    assert.deepEqual(await billingCounts(), before);
    const fresh = await request(input);
    await ok('PATCH', `/invoicing-reminders/${reminder.id}`, {
      version: reminder.version,
      note: 'Changed by another dispatcher',
    });
    assert.equal((await api('POST', '/invoice-batches', fresh)).status, 409);
    assert.deepEqual(await billingCounts(), before);
  });
  await t.test(
    'one stale source prevents every draft, reminder resolution and requested visit completion',
    async () => {
      const { job, visits } = await recurring(),
        stale = await newJob();
      const reminder = await manual(stale.id);
      const input = explicit([
        {
          jobId: job.id,
          kind: 'PER_VISIT',
          visitIds: [visits[0].id],
          completeVisits: [{ id: visits[0].id, completeAnyway: false }],
        },
        oneOff(stale, [reminder]),
      ]);
      const body = await request(input);
      await ok('POST', `/jobs/${stale.id}/invoice`, {});
      const before = await billingCounts();
      assert.equal((await api('POST', '/invoice-batches', body)).status, 409);
      assert.deepEqual(await billingCounts(), before);
      assert.equal((await db.visit.findUniqueOrThrow({ where: { id: visits[0].id } })).status, 'SCHEDULED');
      assert.equal(await db.invoiceVisit.count({ where: { visitId: visits[0].id } }), 0);
    },
  );
  await t.test(
    'same-key concurrent creates return one result and different keys cannot double-claim a job',
    async () => {
      const job = await newJob(),
        body = await request(explicit([oneOff(job)]));
      const [first, retry] = await Promise.all([
        ok('POST', '/invoice-batches', body),
        ok('POST', '/invoice-batches', body),
      ]);
      assert.deepEqual(first, retry);
      assert.equal(await db.invoiceJob.count({ where: { companyId: company.id, jobId: job.id } }), 1);
      const other = await newJob(),
        shared = await request(explicit([oneOff(other)]));
      const results = await Promise.all([
        api('POST', '/invoice-batches', shared),
        api('POST', '/invoice-batches', { ...shared, idempotencyKey: key() }),
      ]);
      assert.deepEqual(results.map((row) => row.status).sort(), [201, 409]);
      assert.equal(await db.invoiceJob.count({ where: { companyId: company.id, jobId: other.id } }), 1);
    },
  );
  await t.test('legacy and batch one-off, per-visit and fixed-period creation share coverage locks', async () => {
    const one = await newJob(),
      body = await request(explicit([oneOff(one)]));
    const single = await Promise.all([
      api('POST', '/invoice-batches', body),
      api('POST', `/jobs/${one.id}/invoice`, {}),
    ]);
    assert.ok(single.some((row) => row.status === 201));
    assert.ok(single.every((row) => [201, 409].includes(row.status)));
    assert.equal(await db.invoiceJob.count({ where: { companyId: company.id, jobId: one.id } }), 1);
    for (const basis of ['PER_VISIT', 'FIXED_PERIOD']) {
      const { job, visits } = await recurring(basis);
      await complete(visits[0].id);
      const period = { periodStart: '2042-01-01T00:00:00.000Z', periodEnd: '2042-02-01T00:00:00.000Z' };
      const selection =
        basis === 'PER_VISIT'
          ? { jobId: job.id, kind: basis, visitIds: [visits[0].id] }
          : { jobId: job.id, kind: basis, periods: [period] };
      const requestBody = await request(explicit([selection]));
      const legacyBody = { ...(basis === 'PER_VISIT' ? { visitIds: [visits[0].id] } : period), idempotencyKey: key() };
      const results = await Promise.all([
        api('POST', '/invoice-batches', requestBody),
        api('POST', `/jobs/${job.id}/billing-invoices`, legacyBody),
      ]);
      assert.deepEqual(results.map((row) => row.status).sort(), [201, 409], basis);
      assert.equal(await db.invoiceJob.count({ where: { companyId: company.id, jobId: job.id } }), 1);
      assert.equal(await db.invoiceVisit.count({ where: { visitId: visits[0].id } }), 1);
    }
  });
});

test('batch capacity boundaries preserve existing document compatibility', async (t) => {
  await t.test('100 lines can be combined while101 lines fail without hidden merging or partial output', async () => {
    const a = await newJob({ lineItems: Array.from({ length: 50 }, (_, i) => line(10, { name: `A service ${i}` })) });
    const b = await newJob({ lineItems: Array.from({ length: 50 }, (_, i) => line(10, { name: `B service ${i}` })) });
    const c = await newJob({ lineItems: [line(10)] });
    const accepted = explicit([oneOff(a), oneOff(b)]),
      tooMany = explicit([oneOff(a), oneOff(b), oneOff(c)]);
    const before = await billingCounts(),
      rejected = await preview(tooMany);
    assert.equal(rejected.eligible, false);
    assert.equal(rejected.previewToken, null);
    assert.deepEqual(await billingCounts(), before);
    const seen = await preview(accepted);
    assert.equal(seen.eligible, true);
    assert.equal(seen.groups[0].lineItems.length, 100);
    const made = await create(accepted);
    assert.equal((await invoice(made.invoices[0].id)).lineItems.length, 100);
    const legacy = await newJob({
      lineItems: Array.from({ length: 101 }, (_, i) => line(1, { name: `Legacy line ${i}` })),
    });
    const draft = await ok('POST', `/jobs/${legacy.id}/invoice`, {});
    assert.equal(draft.lineItems.length, 101);
  });
  await t.test('combined monetary overflow and excessive result groups are explicit ineligible previews', async () => {
    const first = await newJob({ lineItems: [line(100000000, { quantity: 15 })] });
    const second = await newJob({ lineItems: [line(100000000, { quantity: 15 })] });
    const overflow = await preview(explicit([oneOff(first), oneOff(second)]));
    assert.equal(overflow.eligible, false);
    assert.equal(overflow.previewToken, null);
    const jobs = [];
    for (let index = 0; index < 11; index++) jobs.push(await newJob({ taxBps: index }));
    const groups = await preview(explicit(jobs.map((job) => oneOff(job))));
    assert.equal(groups.eligible, false);
    assert.equal(groups.previewToken, null);
    assert.equal(
      await db.invoiceJob.count({ where: { jobId: { in: [...jobs, first, second].map((row) => row.id) } } }),
      0,
    );
  });
});

test('client-profile combined invoices from chosen jobs', async (t) => {
  const hoursFromNow = (hours) => new Date(Date.now() + hours * 3600000).toISOString();
  const visit = (job, startAt) =>
    ok('POST', `/jobs/${job.id}/visits`, { startAt, endAt: new Date(Date.parse(startAt) + 3600000).toISOString() });
  const jobFor = (owner, extra = {}) =>
    ok('POST', '/jobs', { clientId: owner.id, title: `CLIENT PROFILE JOB ${key()}`, lineItems: [line()], ...extra });
  const clientInput = (owner, selections) => ({ selectionMode: 'CLIENT_JOBS', clientId: owner.id, selections });
  const options = (owner, cookie = adminCookie) =>
    ok('GET', `/invoice-batches/client-options?clientId=${owner.id}`, undefined, cookie);
  const row = (page, job) => page.items.find((item) => item.id === job.id);
  const codes = (result) => result.reasons.map((reason) => reason.code);
  async function closedRecurring(owner, basis) {
    const made = await recurring(basis, { clientId: owner.id });
    for (const item of made.visits.slice(1)) await ok('PATCH', `/visits/${item.id}`, { status: 'CANCELLED' });
    return made;
  }

  await t.test(
    'the chooser lists requires-invoicing and action-required jobs with server-built selections',
    async () => {
      const owner = await newClient(),
        other = await newClient();
      const action = await jobFor(owner),
        upcoming = await jobFor(owner),
        dueJob = await jobFor(owner),
        futureOnly = await jobFor(owner),
        billed = await jobFor(owner),
        late = await jobFor(owner);
      await visit(upcoming, hoursFromNow(48));
      await visit(dueJob, hoursFromNow(48));
      await visit(late, hoursFromNow(-30));
      const dueReminder = await manual(dueJob.id);
      await manual(futureOnly.id, { dueDate: day(3) });
      await ok('POST', `/jobs/${billed.id}/invoice`, {});
      const foreign = await jobFor(other);
      const perVisit = await closedRecurring(owner, 'PER_VISIT');
      await complete(perVisit.visits[0].id);
      const fixed = await closedRecurring(owner, 'FIXED_PERIOD');
      await ok('PATCH', `/visits/${fixed.visits[0].id}`, { status: 'CANCELLED' });
      const page = await options(owner, officeCookie);
      assert.deepEqual(page.client, { id: owner.id, name: owner.name });
      assert.equal(page.companyTimeZone, 'Asia/Kolkata');
      assert.equal(page.limits.jobs, 25);
      assert.equal(page.truncated, false);
      assert.equal(row(page, action).category, 'ACTION_REQUIRED');
      assert.deepEqual(row(page, action).selection, { jobId: action.id, kind: 'ONE_OFF' });
      assert.equal(row(page, action).totalCents, action.totalCents);
      assert.equal(
        row(page, dueJob).category,
        'REQUIRES_INVOICING',
        'A due reminder qualifies even with an upcoming visit',
      );
      assert.deepEqual(row(page, dueJob).selection, {
        jobId: dueJob.id,
        kind: 'ONE_OFF',
        reminders: [ref(dueReminder)],
      });
      assert.equal(row(page, late).category, 'ACTION_REQUIRED');
      assert.equal(row(page, late).lateVisitCount, 1);
      assert.ok(row(page, late).lastVisitAt);
      assert.deepEqual(row(page, perVisit.job).selection, { jobId: perVisit.job.id, kind: 'PER_VISIT' });
      assert.equal(row(page, perVisit.job).completedUnbilledVisitCount, 1);
      assert.equal(row(page, perVisit.job).totalCents, null);
      assert.equal(row(page, fixed.job).selection, null);
      assert.match(row(page, fixed.job).unavailableReason, /invoicing plan/);
      for (const hidden of [upcoming, futureOnly, billed, foreign])
        assert.equal(row(page, hidden), undefined, `job #${hidden.number} is not offered`);
      assert.ok(!JSON.stringify(page).includes('unitCostCents'), 'The chooser exposes no internal costs');
    },
  );

  await t.test('chosen jobs become one atomic, replayable draft and leave the chooser', async () => {
    const owner = await newClient();
    const action = await jobFor(owner, { lineItems: [line(2500)] }),
      dueJob = await jobFor(owner, { lineItems: [line(4000)] });
    const dueReminder = await manual(dueJob.id),
      perVisit = await closedRecurring(owner, 'PER_VISIT');
    await complete(perVisit.visits[0].id);
    const page = await options(owner),
      jobs = [action, dueJob, perVisit.job],
      input = clientInput(
        owner,
        jobs.map((job) => row(page, job).selection),
      );
    const before = await billingCounts(),
      seen = await preview(input);
    assert.equal(seen.eligible, true, JSON.stringify(seen.reasons));
    assert.equal(seen.groups.length, 1);
    assert.deepEqual(new Set(seen.groups[0].sourceJobs.map((source) => source.id)), new Set(jobs.map((job) => job.id)));
    assert.deepEqual(await billingCounts(), before, 'Preview is read-only');
    const body = await request(input),
      made = await ok('POST', '/invoice-batches', body, officeCookie);
    assert.equal(made.invoices.length, 1);
    assert.deepEqual(made.resolvedReminderIds, [dueReminder.id]);
    assert.deepEqual(made.completedVisitIds, []);
    assert.deepEqual(
      await ok('POST', '/invoice-batches', body, officeCookie),
      made,
      'An exact retry replays the stored result',
    );
    const draft = await invoice(made.invoices[0].id);
    assert.equal(draft.status, 'DRAFT');
    assert.equal(draft.pricingMode, 'SOURCE_SUM');
    assert.equal(draft.clientId, owner.id);
    assert.equal(draft.sourceJobs.length, 3);
    assert.deepEqual(totals(draft), seen.groups[0].totals);
    const after = await billingCounts();
    assert.deepEqual(
      [after[0] - before[0], after[1] - before[1], after[3], after[4], after[5]],
      [1, 1, before[3], before[4], before[5]],
      'One draft and batch; no payment, message or reminder episode',
    );
    assert.equal((await ok('GET', `/invoicing-reminders/${dueReminder.id}`)).state, 'INVOICED');
    const remaining = await options(owner);
    for (const job of jobs) assert.equal(row(remaining, job), undefined);
  });

  // a job whose payment-schedule invoice is past due is listed, but never combined or billed twice.
  await t.test('a job with a past-due installment invoice is listed as late payment, display only', async () => {
    const owner = await newClient();
    const scheduled = await jobFor(owner),
      onTime = await jobFor(owner);
    for (const job of [scheduled, onTime]) await visit(job, hoursFromNow(48));
    const plan = {
      kind: 'PERCENT',
      installments: [
        { description: 'Deposit', value: 3000 },
        { description: 'Final', value: 7000 },
      ],
    };
    const lateSchedule = await ok('PUT', `/jobs/${scheduled.id}/payment-schedule`, plan),
      timelySchedule = await ok('PUT', `/jobs/${onTime.id}/payment-schedule`, plan);
    const lateInvoice = await ok(
      'POST',
      `/jobs/${scheduled.id}/payment-schedule/${lateSchedule.installments[0].id}/invoice`,
      { dueAt: new Date(Date.now() - 5 * 86400000).toISOString() },
    );
    const timely = await ok(
      'POST',
      `/jobs/${onTime.id}/payment-schedule/${timelySchedule.installments[0].id}/invoice`,
      { dueAt: new Date(Date.now() + 5 * 86400000).toISOString() },
    );
    assert.equal(row(await options(owner), scheduled), undefined, 'a draft installment invoice is not yet late');
    for (const invoice of [lateInvoice, timely]) await ok('POST', `/invoices/${invoice.id}/issue`, {});
    const shown = row(await options(owner), scheduled);
    assert.deepEqual(
      [shown.category, shown.selection, shown.latePaymentInvoices],
      ['LATE_PAYMENT', null, [lateInvoice.number]],
    );
    assert.match(shown.unavailableReason, new RegExp(`#${lateInvoice.number} is past due`));
    assert.equal(row(await options(owner), onTime), undefined, 'an installment invoice not yet due is not listed');
    const refused = await preview(clientInput(owner, [oneOff(scheduled)]));
    assert.equal(refused.eligible, false);
    assert.equal(refused.previewToken, null);
    assert.ok(
      codes(refused).includes('CLIENT_JOB_NOT_ELIGIBLE'),
      'display only: never combined (the batch tool also refuses a scheduled job as a source)',
    );
    const balance = await ok('GET', `/invoices/${lateInvoice.id}`);
    await ok('POST', `/invoices/${lateInvoice.id}/payments`, {
      amountCents: balance.totalCents - balance.paidCents,
      method: 'CASH',
      idempotencyKey: key(),
    });
    assert.equal(row(await options(owner), scheduled), undefined, 'paid: no longer late');
  });

  await t.test('the server rejects other clients, ineligible jobs and stale chooser selections', async () => {
    const owner = await newClient(),
      other = await newClient();
    const action = await jobFor(owner),
      upcoming = await jobFor(owner),
      dueJob = await jobFor(owner),
      foreign = await jobFor(other);
    await visit(upcoming, hoursFromNow(48));
    await manual(dueJob.id);
    const mismatch = await preview(clientInput(owner, [oneOff(foreign)]));
    assert.equal(mismatch.eligible, false);
    assert.equal(mismatch.previewToken, null);
    assert.deepEqual(codes(mismatch), ['CLIENT_MISMATCH']);
    assert.deepEqual(codes(await preview(clientInput(owner, [oneOff(upcoming)]))), ['CLIENT_JOB_NOT_ELIGIBLE']);
    assert.deepEqual(
      codes(await preview(clientInput(owner, [oneOff(dueJob)]))),
      ['CLIENT_SELECTION_CHANGED'],
      'A requires-invoicing job must carry its due reminders',
    );
    for (const invalid of [
      { selectionMode: 'CLIENT_JOBS', selections: [oneOff(action)] },
      { ...explicit([oneOff(action)]), clientId: owner.id },
      { ...clientInput(owner, [oneOff(action)]), companyId: foreignCompany.id },
    ])
      assert.equal((await api('POST', '/invoice-batches/preview', invalid)).status, 400);
    const outsiderClient = await ok(
      'POST',
      '/clients',
      { name: `Outsider ${key()}`, email: `outsider-${key()}@example.invalid` },
      foreignCookie,
    );
    assert.equal(
      (await api('POST', '/invoice-batches/preview', clientInput(outsiderClient, [oneOff(action)]))).status,
      404,
    );
    assert.equal((await api('GET', `/invoice-batches/client-options?clientId=${outsiderClient.id}`)).status, 404);
    assert.equal(
      (await api('GET', `/invoice-batches/client-options?clientId=${owner.id}`, undefined, foreignCookie)).status,
      404,
    );
    assert.equal(
      (await api('GET', `/invoice-batches/client-options?clientId=${owner.id}`, undefined, fieldCookie)).status,
      403,
    );
    assert.equal(
      (await api('GET', `/invoice-batches/client-options?clientId=${owner.id}`, undefined, null)).status,
      401,
    );
    assert.equal((await api('GET', `/invoice-batches/client-options?clientId=${owner.id}&dueOnly=false`)).status, 400);
    // Work scheduled after the review makes an action-required job ineligible; nothing is created.
    const staleBody = await request(clientInput(owner, [oneOff(action)])),
      before = await billingCounts();
    await visit(action, hoursFromNow(72));
    const stale = await api('POST', '/invoice-batches', staleBody);
    assert.equal(stale.status, 409);
    assert.deepEqual(await billingCounts(), before);
    // A reminder falling due after the review changes the job's group; the old selection must be chosen again.
    const perVisit = await closedRecurring(owner, 'PER_VISIT');
    await complete(perVisit.visits[0].id);
    const perVisitBody = await request(clientInput(owner, [row(await options(owner), perVisit.job).selection]));
    await manual(perVisit.job.id, { coverage: 'VISIT', visitId: perVisit.visits[0].id });
    assert.equal((await api('POST', '/invoice-batches', perVisitBody)).status, 409);
    assert.deepEqual(await billingCounts(), before);
    const refreshed = row(await options(owner), perVisit.job);
    assert.equal(refreshed.category, 'REQUIRES_INVOICING');
    assert.equal((await create(clientInput(owner, [refreshed.selection]))).invoices.length, 1);
  });
});
