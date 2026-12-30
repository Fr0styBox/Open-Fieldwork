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
const password = `Void-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreignCompany,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  worker;
const delivered = [];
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
// The API process stamps availableAt with a different clock than this test process; claim no earlier than the stamp.
async function claimableAt(outboxId) {
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
  return new Date(Math.max(Date.now(), event.availableAt.getTime()));
}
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
const line = (price = 10000) => ({ name: 'Service', quantity: 1, unitPriceCents: price });
const newClient = () =>
  ok('POST', '/clients', { name: `Void client ${key()}`, email: `void-${key()}@example.invalid` });
const newInvoice = (client) =>
  ok('POST', '/invoices', { clientId: client.id, title: `Void invoice ${key()}`, lineItems: [line()] });
const issued = async (client) => {
  const invoice = await newInvoice(client);
  return ok('POST', `/invoices/${invoice.id}/issue`, {});
};
const newJob = (client, extra = {}) =>
  ok('POST', '/jobs', { clientId: client.id, title: `Void job ${key()}`, lineItems: [line()], ...extra });
const voidIt = (invoice, reason = 'DUPLICATE', cookie) =>
  ok('POST', `/invoices/${invoice.id}/void`, { reason }, cookie);

before(async () => {
  company = await db.company.create({
    data: { name: `Void verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreignCompany = await db.company.create({ data: { name: `Void isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const users = await Promise.all([
    user('void-admin', 'ADMIN'),
    user('void-office', 'OFFICE'),
    user('void-field', 'FIELD'),
    user('void-outsider', 'ADMIN', foreignCompany.id),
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
  for (let attempt = 0; attempt < 240 && !ready; attempt++) {
    if (server.exitCode !== null) throw new Error(`Void API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Void API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(users.map(login));
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
});
after(async () => {
  // This API runs with mail disabled, so its sends stay queued; cancel them so they never reach later suites' workers.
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

test('invoice void', async (t) => {
  await t.test(
    'only unpaid drafts and issued invoices are voided, with a documented reason, and stay read-only',
    async () => {
      const client = await newClient(),
        draft = await newInvoice(client),
        sent = await issued(client),
        partial = await issued(client),
        paid = await issued(client),
        written = await issued(client);
      await ok('POST', `/invoices/${partial.id}/payments`, {
        amountCents: 2000,
        method: 'CASH',
        idempotencyKey: key(),
      });
      await ok('POST', `/invoices/${paid.id}/payments`, {
        amountCents: paid.totalCents,
        method: 'CASH',
        idempotencyKey: key(),
      });
      await ok('POST', `/invoices/${written.id}/bad-debt`, {});
      assert.equal(draft.capabilities.canVoid, true);
      assert.equal(sent.capabilities.canVoid, true);
      for (const [cookie, status] of [
        [fieldCookie, 403],
        [null, 401],
        [foreignCookie, 404],
      ])
        assert.equal((await api('POST', `/invoices/${draft.id}/void`, { reason: 'DUPLICATE' }, cookie)).status, status);
      for (const invalid of [{}, { reason: 'OTHER' }, { reason: 'DUPLICATE', note: 'x' }])
        assert.equal((await api('POST', `/invoices/${draft.id}/void`, invalid)).status, 400);
      for (const invoice of [partial, paid, written])
        assert.equal(
          (await api('POST', `/invoices/${invoice.id}/void`, { reason: 'DUPLICATE' })).status,
          409,
          'Only unpaid invoices are voided',
        );
      const voided = await voidIt(draft, 'CREATED_IN_ERROR', officeCookie);
      assert.deepEqual(
        [voided.status, voided.voidReason, voided.capabilities.canVoid],
        ['VOID', 'CREATED_IN_ERROR', false],
      );
      assert.ok(voided.voidedAt);
      const repeat = await voidIt(draft, 'CLIENT_REQUEST');
      assert.deepEqual(
        [repeat.voidReason, repeat.voidedAt],
        [voided.voidReason, voided.voidedAt],
        'Repeating changes nothing',
      );
      for (const [method, path, body] of [
        ['PATCH', `/invoices/${draft.id}`, { title: 'Edited' }],
        ['POST', `/invoices/${draft.id}/issue`, {}],
        ['POST', `/invoices/${draft.id}/mark-sent`, {}],
        ['POST', `/invoices/${draft.id}/bad-debt`, {}],
        ['POST', `/invoices/${draft.id}/reopen`, undefined],
        ['POST', `/invoices/${draft.id}/payments`, { amountCents: 100, method: 'CASH', idempotencyKey: key() }],
      ])
        assert.ok(
          [400, 409].includes((await api(method, path, body)).status),
          `${method} ${path} is refused on a voided invoice`,
        );
      const preview = await ok('POST', '/invoice-deliveries/preview', { method: 'EMAIL', invoiceIds: [draft.id] });
      assert.deepEqual([preview.items[0].outcome, preview.items[0].reason], ['SKIP', 'NOT_DELIVERABLE_STATUS']);
      assert.equal(
        await db.outboxEvent.count({
          where: {
            companyId: company.id,
            type: 'invoice.void_notice',
            payload: { path: ['invoiceId'], equals: draft.id },
          },
        }),
        0,
        'A never-issued draft sends no notice',
      );
      const episode = await db.reminderEpisode.findFirstOrThrow({ where: { invoiceId: sent.id } });
      await voidIt(sent, 'CLIENT_REQUEST');
      const occurrences = await db.reminderOccurrence.findMany({ where: { episodeId: episode.id } });
      assert.ok(
        occurrences.every((row) => ['CANCELED', 'SKIPPED'].includes(row.state)),
        'No payment reminder remains scheduled',
      );
      const notice = await db.outboxEvent.findFirstOrThrow({
        where: {
          companyId: company.id,
          type: 'invoice.void_notice',
          payload: { path: ['invoiceId'], equals: sent.id },
        },
      });
      delivered.length = 0;
      assert.equal(await worker.runOnce(await claimableAt(notice.id), notice.id), true);
      assert.equal(delivered.length, 1);
      assert.deepEqual(delivered[0].to, [client.email]);
      assert.match(delivered[0].subject, /has been voided/);
      assert.match(delivered[0].text, /No payment is due/);
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, entityId: sent.id, action: 'invoice.voided' },
      });
      assert.equal(audit.metadata.reason, 'CLIENT_REQUEST');
      assert.equal(audit.metadata.statusBefore, 'ISSUED');
      assert.equal(audit.metadata.noticeOutboxId, notice.id);
    },
  );

  await t.test('a voided one-off job invoice releases the job so it can be edited and invoiced again', async () => {
    const client = await newClient(),
      job = await newJob(client),
      first = await ok('POST', `/jobs/${job.id}/invoice`, {});
    assert.equal(
      (await api('PATCH', `/jobs/${job.id}`, { title: 'Edited before void' })).status,
      409,
      'An invoiced job is locked',
    );
    assert.equal(
      (await ok('POST', `/jobs/${job.id}/invoice`, {})).id,
      first.id,
      'Creating again returns the existing invoice',
    );
    await voidIt(first);
    const stored = await db.invoice.findUniqueOrThrow({ where: { id: first.id }, include: { charges: true } });
    assert.equal(stored.billingKey, `void:${first.id}`);
    assert.ok(stored.charges.length && stored.charges.every((charge) => charge.releasedAt));
    assert.equal((await ok('GET', `/jobs/${job.id}`)).invoice, null, 'The job no longer reports an invoice');
    assert.equal((await ok('PATCH', `/jobs/${job.id}`, { title: 'Edited after void' })).title, 'Edited after void');
    const options = await ok('GET', `/invoice-batches/options?clientId=${client.id}&dueOnly=false&limit=100`);
    assert.ok(
      options.items.some((row) => row.id === job.id),
      'Batch options offer the job again',
    );
    const clientOptions = await ok('GET', `/invoice-batches/client-options?clientId=${client.id}`);
    assert.ok(
      clientOptions.items.some((row) => row.id === job.id && row.selection),
      'The client-profile chooser offers it again',
    );
    const second = await ok('POST', `/jobs/${job.id}/invoice`, {});
    assert.notEqual(second.id, first.id);
    assert.equal(second.status, 'DRAFT');
    assert.equal(
      await db.invoiceCharge.count({ where: { jobId: job.id, kind: 'WHOLE_JOB', releasedAt: null } }),
      1,
      'Exactly one active whole-job claim',
    );
  });

  await t.test(
    'voiding a per-visit invoice moves its visits into release history so they can be billed again',
    async () => {
      const client = await newClient(),
        job = await newJob(client);
      const series = await ok('POST', `/jobs/${job.id}/recurrence`, {
        startAt: '2042-03-01T04:30:00Z',
        endAt: '2042-03-01T05:30:00Z',
        frequency: 'WEEKLY',
        occurrences: 3,
        assignedUserIds: [],
      });
      await ok('PATCH', `/jobs/${job.id}/billing`, { basis: 'PER_VISIT' });
      const plan = await ok('GET', `/jobs/${job.id}/invoicing-plan`);
      await ok('PATCH', `/jobs/${job.id}/invoicing-plan`, { version: plan.version, mode: 'NONE' });
      const [first, second] = series.visits;
      for (const visit of [first, second]) await ok('PATCH', `/visits/${visit.id}`, { status: 'COMPLETED' });
      const invoice = await ok('POST', `/jobs/${job.id}/billing-invoices`, {
        idempotencyKey: key(),
        visitIds: [first.id, second.id],
      });
      assert.deepEqual(
        (await ok('GET', `/jobs/${job.id}/billing`)).completedUnbilledVisits.map((row) => row.id),
        [],
      );
      await voidIt(invoice, 'CREATED_IN_ERROR');
      assert.equal(await db.invoiceVisit.count({ where: { invoiceId: invoice.id } }), 0);
      const history = await db.invoiceVisitRelease.findMany({
        where: { invoiceId: invoice.id },
        orderBy: { visitId: 'asc' },
      });
      assert.deepEqual(
        history.map((row) => row.visitId),
        [first.id, second.id].sort(),
      );
      assert.ok(history.every((row) => row.reservedAt <= row.releasedAt && row.jobId === job.id));
      const billing = await ok('GET', `/jobs/${job.id}/billing`);
      assert.deepEqual(billing.completedUnbilledVisits.map((row) => row.id).sort(), [first.id, second.id].sort());
      assert.ok(
        billing.invoices.some((row) => row.id === invoice.id && row.status === 'VOID'),
        'Billing history still lists the voided invoice',
      );
      const rebilled = await ok('POST', `/jobs/${job.id}/billing-invoices`, {
        idempotencyKey: key(),
        visitIds: [first.id],
      });
      assert.notEqual(rebilled.id, invoice.id);
      assert.equal((await db.invoiceVisit.findUniqueOrThrow({ where: { visitId: first.id } })).invoiceId, rebilled.id);
    },
  );

  await t.test(
    'voiding a combined invoice reopens the reminders it resolved and the work can be batched again',
    async () => {
      const client = await newClient(),
        jobA = await newJob(client),
        jobB = await newJob(client, { lineItems: [line(5000)] });
      const reminder = (jobId) =>
        ok('POST', '/invoicing-reminders', { jobId, dueDate: day(), coverage: 'JOB', idempotencyKey: key() });
      const [remA, remB] = [await reminder(jobA.id), await reminder(jobB.id)];
      const input = (reminders) => ({
        selectionMode: 'DUE_REMINDERS',
        selections: reminders.map((row) => ({
          jobId: row.jobId,
          kind: 'ONE_OFF',
          reminders: [{ id: row.id, version: row.version }],
        })),
      });
      const batch = async (reminders) => {
        const preview = await ok('POST', '/invoice-batches/preview', input(reminders));
        assert.equal(preview.eligible, true, JSON.stringify(preview.reasons));
        return ok('POST', '/invoice-batches', {
          ...input(reminders),
          previewToken: preview.previewToken,
          idempotencyKey: key(),
        });
      };
      const made = await batch([remA, remB]);
      assert.equal(made.invoices.length, 1);
      assert.deepEqual(made.resolvedReminderIds.sort(), [remA.id, remB.id].sort());
      const combined = made.invoices[0];
      await voidIt(combined);
      const reopened = await Promise.all([remA, remB].map((row) => ok('GET', `/invoicing-reminders/${row.id}`)));
      for (const [index, row] of reopened.entries()) {
        assert.deepEqual([row.state, row.invoiceId, row.resolutionReason], ['OPEN', null, null]);
        assert.equal(row.version, [remA, remB][index].version + 2, 'Resolved then reopened');
      }
      assert.equal(
        await db.invoicingReminderInvoice.count({ where: { invoiceId: combined.id } }),
        2,
        'Links remain as history',
      );
      assert.equal(
        (await db.auditLog.count({ where: { companyId: company.id, action: 'invoicing.reminder_reopened' } })) >= 2,
        true,
      );
      const again = await batch(reopened);
      assert.equal(again.invoices.length, 1);
      assert.notEqual(again.invoices[0].id, combined.id);
      assert.equal(
        await db.invoiceCharge.count({
          where: { jobId: { in: [jobA.id, jobB.id] }, kind: 'WHOLE_JOB', releasedAt: null },
        }),
        2,
      );
    },
  );

  await t.test('voided invoices leave revenue, outstanding and the invoices list total', async () => {
    const client = await newClient(),
      invoice = await issued(client);
    const before = await ok('GET', '/reports', undefined, officeCookie);
    await voidIt(invoice);
    const after = await ok('GET', '/reports');
    assert.equal(after.totals.revenueCents, before.totals.revenueCents - invoice.subtotalCents);
    assert.equal(after.totals.outstandingCents, before.totals.outstandingCents - invoice.totalCents);
    assert.equal((await ok('GET', `/invoices/${invoice.id}`)).status, 'VOID');
  });
});
