// Deleting a draft invoice that was never sent, when nothing it holds must be kept.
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
const password = `Draft-deletion-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreignCompany,
  users,
  cookies = {};
const key = () => randomUUID();
async function api(method, path, body, cookie = cookies.admin) {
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
  ok('POST', '/clients', { name: `Draft client ${key()}`, email: `draft-${key()}@example.invalid` });
const newInvoice = (client) =>
  ok('POST', '/invoices', { clientId: client.id, title: `Draft invoice ${key()}`, lineItems: [line()] });
const newJob = (client, extra = {}) =>
  ok('POST', '/jobs', { clientId: client.id, title: `Draft job ${key()}`, lineItems: [line()], ...extra });
const remove = (invoice, cookie = cookies.admin) => api('DELETE', `/invoices/${invoice.id}`, {}, cookie);

before(async () => {
  company = await db.company.create({
    data: { name: `Draft deletion ${suffix}`, currency: 'AED', timeZone: 'Asia/Kolkata' },
  });
  foreignCompany = await db.company.create({ data: { name: `Draft deletion isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  users = Object.fromEntries(
    await Promise.all(
      [
        ['admin', 'ADMIN'],
        ['office', 'OFFICE'],
        ['lead', 'OFFICE'],
        ['field', 'FIELD'],
        ['outsider', 'ADMIN', foreignCompany.id],
      ].map(async ([name, role, companyId]) => [name, await user(`draft-${name}`, role, companyId)]),
    ),
  );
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
    if (server.exitCode !== null) throw new Error(`Draft deletion API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Draft deletion API readiness failed: ${logs}`);
  for (const [name, value] of Object.entries(users)) cookies[name] = await login(value);
  // A crew lead edits invoices but does not delete them.
  await ok('PUT', `/users/${users.lead.id}/permissions`, { preset: 'CREW_LEAD' });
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

test('deleting a draft invoice', async (t) => {
  await t.test(
    'only a draft never sent is deleted, by people who may delete invoices, and it leaves an audited record',
    async () => {
      const client = await newClient(),
        draft = await newInvoice(client),
        sent = await newInvoice(client),
        marked = await newInvoice(client),
        voided = await newInvoice(client);
      await ok('POST', `/invoices/${sent.id}/issue`, {});
      await ok('POST', `/invoices/${marked.id}/mark-sent`, {});
      await ok('POST', `/invoices/${voided.id}/void`, { reason: 'DUPLICATE' });
      assert.deepEqual(
        [draft.capabilities.canDelete, (await ok('GET', `/invoices/${sent.id}`)).capabilities.canDelete],
        [true, false],
      );
      for (const [cookie, status] of [
        [cookies.field, 403],
        [null, 401],
        [cookies.outsider, 404],
        [cookies.lead, 403],
      ])
        assert.equal((await remove(draft, cookie)).status, status);
      for (const invoice of [sent, marked, voided]) {
        const refused = await remove(invoice);
        assert.deepEqual([refused.status, refused.data.code], [409, 'INVOICE_NOT_DRAFT'], invoice.id);
      }
      // A note and a custom field value go with the draft.
      const field = await ok('POST', '/custom-fields', {
        target: 'INVOICE',
        name: `PO number ${suffix}`,
        valueType: 'TEXT',
      });
      await ok('PUT', '/custom-fields/values', {
        entityType: 'INVOICE',
        entityId: draft.id,
        values: { [field.id]: 'PO-77' },
      });
      await ok('POST', '/notes', { entityType: 'INVOICE', entityId: draft.id, body: 'Waiting for the PO number' });
      const deleted = await ok('DELETE', `/invoices/${draft.id}`, {}, cookies.office);
      assert.deepEqual([deleted.deleted, deleted.id, deleted.number], [true, draft.id, draft.number]);
      assert.equal((await api('GET', `/invoices/${draft.id}`)).status, 404);
      assert.equal((await remove(draft)).status, 404, 'deleting again finds nothing');
      assert.deepEqual(
        await Promise.all([
          db.invoice.count({ where: { id: draft.id } }),
          db.invoiceLineItem.count({ where: { invoiceId: draft.id } }),
          db.note.count({ where: { invoiceId: draft.id } }),
          db.customFieldValue.count({ where: { entityType: 'INVOICE', entityId: draft.id } }),
        ]),
        [0, 0, 0, 0],
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'invoice.deleted', entityId: draft.id },
      });
      assert.deepEqual(
        [
          audit.actorId,
          audit.metadata.number,
          audit.metadata.title,
          audit.metadata.clientId,
          audit.metadata.totalCents,
          audit.metadata.notesRemoved,
        ],
        [users.office.id, draft.number, draft.title, client.id, draft.totalCents, 1],
      );
      // The number is not reused.
      const next = await newInvoice(client);
      assert.ok(next.number > voided.number);
      // The delete log and the activity feed show what was deleted.
      const log = await ok('GET', '/reports/delete-log');
      assert.deepEqual(
        [log.rows[0].type, log.rows[0].title, log.rows[0].client],
        ['Invoice', `Invoice #${draft.number} — ${draft.title}`, client.name],
      );
      const feed = await ok('GET', '/activity-feed');
      const entry = feed.items.find((item) => item.summary === `deleted draft invoice #${draft.number}`);
      assert.ok(entry, JSON.stringify(feed.items.slice(0, 5).map((item) => item.summary)));
      assert.equal(entry.client, client.name);
    },
  );

  await t.test('a one-off job draft frees the job to be edited and invoiced again', async () => {
    const client = await newClient(),
      job = await newJob(client),
      first = await ok('POST', `/jobs/${job.id}/invoice`, {});
    assert.equal(
      (await api('PATCH', `/jobs/${job.id}`, { title: 'Edited before deletion' })).status,
      409,
      'an invoiced job is locked',
    );
    await ok('DELETE', `/invoices/${first.id}`, {});
    assert.equal((await ok('GET', `/jobs/${job.id}`)).invoice, null);
    assert.equal(await db.invoiceCharge.count({ where: { invoiceId: first.id } }), 0, 'its claim goes with it');
    assert.equal(
      (await ok('PATCH', `/jobs/${job.id}`, { title: 'Edited after deletion' })).title,
      'Edited after deletion',
    );
    const second = await ok('POST', `/jobs/${job.id}/invoice`, {});
    assert.notEqual(second.id, first.id);
    assert.equal(
      await db.invoiceCharge.count({ where: { jobId: job.id, kind: 'WHOLE_JOB', releasedAt: null } }),
      1,
      'exactly one active whole-job claim',
    );
  });

  await t.test('a per-visit draft returns its visits to the unbilled list, with no release history', async () => {
    const client = await newClient(),
      job = await newJob(client);
    const series = await ok('POST', `/jobs/${job.id}/recurrence`, {
      startAt: '2042-04-01T04:30:00Z',
      endAt: '2042-04-01T05:30:00Z',
      frequency: 'WEEKLY',
      occurrences: 2,
      assignedUserIds: [],
    });
    await ok('PATCH', `/jobs/${job.id}/billing`, { basis: 'PER_VISIT' });
    const plan = await ok('GET', `/jobs/${job.id}/invoicing-plan`);
    await ok('PATCH', `/jobs/${job.id}/invoicing-plan`, { version: plan.version, mode: 'NONE' });
    for (const visit of series.visits) await ok('PATCH', `/visits/${visit.id}`, { status: 'COMPLETED' });
    const invoice = await ok('POST', `/jobs/${job.id}/billing-invoices`, {
      idempotencyKey: key(),
      visitIds: series.visits.map((visit) => visit.id),
    });
    assert.deepEqual((await ok('GET', `/jobs/${job.id}/billing`)).completedUnbilledVisits, []);
    const deleted = await ok('DELETE', `/invoices/${invoice.id}`, {});
    assert.deepEqual(deleted.releasedVisitIds, series.visits.map((visit) => visit.id).sort());
    assert.deepEqual(
      [
        await db.invoiceVisit.count({ where: { invoiceId: invoice.id } }),
        await db.invoiceVisitRelease.count({ where: { invoiceId: invoice.id } }),
      ],
      [0, 0],
    );
    assert.deepEqual(
      (await ok('GET', `/jobs/${job.id}/billing`)).completedUnbilledVisits.map((row) => row.id).sort(),
      series.visits.map((visit) => visit.id).sort(),
    );
  });

  await t.test('a combined draft reopens the invoicing reminders it resolved', async () => {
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
    const combined = made.invoices[0];
    const deleted = await ok('DELETE', `/invoices/${combined.id}`, {});
    assert.deepEqual(deleted.reopenedReminderIds.sort(), [remA.id, remB.id].sort());
    const reopened = await Promise.all([remA, remB].map((row) => ok('GET', `/invoicing-reminders/${row.id}`)));
    for (const [index, row] of reopened.entries())
      assert.deepEqual([row.state, row.invoiceId, row.version], ['OPEN', null, [remA, remB][index].version + 2]);
    assert.equal(await db.invoicingReminderInvoice.count({ where: { invoiceId: combined.id } }), 0);
    const audits = await db.auditLog.findMany({
      where: { companyId: company.id, action: 'invoicing.reminder_reopened', entityId: { in: [remA.id, remB.id] } },
    });
    assert.deepEqual(
      audits.map((row) => row.metadata.reason),
      ['INVOICE_DELETED', 'INVOICE_DELETED'],
    );
    const again = await batch(reopened);
    assert.equal(again.invoices.length, 1);
  });

  await t.test('a draft holding a deposit or a file is kept and must be voided instead', async () => {
    const client = await newClient(),
      draft = await newInvoice(client);
    const credit = await ok('POST', `/clients/${client.id}/deposits`, {
      amountCents: 3000,
      method: 'CASH',
      idempotencyKey: key(),
    });
    const applied = await ok('POST', `/invoices/${draft.id}/deposits`, {
      depositId: credit.id,
      amountCents: 1000,
      idempotencyKey: key(),
    });
    assert.equal(applied.capabilities.canDelete, false, 'not offered while a deposit is applied');
    const refused = await remove(draft);
    assert.deepEqual(
      [refused.status, refused.data.code, refused.data.blockers],
      [409, 'INVOICE_HAS_RECORDS', ['DEPOSITS']],
    );
    assert.match(refused.data.message, /deposits, which must be kept.*Void it instead/);
    // Removing the deposit keeps its history, so the draft still cannot be deleted; voiding it is the way out.
    const application = (await db.depositApplication.findFirstOrThrow({ where: { invoiceId: draft.id } })).id;
    await ok('POST', `/invoices/${draft.id}/deposits/${applied.applicationId ?? application}/remove`, {});
    assert.equal((await remove(draft)).status, 409);
    assert.equal((await ok('POST', `/invoices/${draft.id}/void`, { reason: 'CREATED_IN_ERROR' })).status, 'VOID');
    // A file on one of its notes is kept too.
    const other = await newInvoice(client);
    const note = await ok('POST', '/notes', {
      entityType: 'INVOICE',
      entityId: other.id,
      body: 'Signed work order attached',
    });
    await db.attachment.create({
      data: {
        companyId: company.id,
        noteId: note.id,
        uploadedById: users.admin.id,
        fileName: 'order.pdf',
        contentType: 'application/pdf',
        size: 1024,
        objectKey: `test/${key()}`,
        status: 'READY',
      },
    });
    const kept = await remove(other);
    assert.deepEqual([kept.status, kept.data.blockers], [409, ['FILES']]);
    assert.equal(await db.invoice.count({ where: { id: other.id } }), 1, 'a refused deletion changes nothing');
    assert.equal(await db.note.count({ where: { invoiceId: other.id } }), 1);
  });
});
