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
const password = `Job-deletion-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  users,
  client,
  token;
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
const portal = (method, path, body) => api(method, path, body, null, { 'x-portal-token': token });
async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}
const line = (unitPriceCents = 10000, extra = {}) => ({
  name: 'Garden clean-up',
  quantity: 2,
  unitPriceCents,
  ...extra,
});
const newQuote = (extra) =>
  ok('POST', '/quotes', {
    clientId: client.id,
    title: `INTERNAL QUOTE ${randomUUID().slice(0, 6)}`,
    lineItems: [line()],
    ...extra,
  });
const approve = async (id) => {
  await ok('POST', `/quotes/${id}/transition`, { action: 'send' });
  return ok('POST', `/quotes/${id}/transition`, { action: 'approve' });
};
const shown = { showQuantities: true, showUnitPrices: true, showLineTotals: true, showTotals: true };
const details = (quote) => ({
  salespersonId: quote.salespersonId,
  clientMessage: quote.clientMessage,
  disclaimer: quote.disclaimer,
  showQuantities: quote.showQuantities,
  showUnitPrices: quote.showUnitPrices,
  showLineTotals: quote.showLineTotals,
  showTotals: quote.showTotals,
});

before(async () => {
  company = await db.company.create({
    data: { name: `Job deletion verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Job deletion isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('jd-admin', 'ADMIN'),
    user('jd-office', 'OFFICE'),
    user('jd-field', 'FIELD'),
    user('jd-outsider', 'ADMIN', foreign.id),
    user('jd-departed', 'OFFICE', company.id, false),
  ]);
  users = { admin, office, field, outsider, departed };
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
    if (server.exitCode !== null) throw new Error(`Job deletion API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Job deletion API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Job deletion client ${suffix}`,
    email: `jd-${suffix}@example.invalid`,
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

const newJob = (title = 'Gutter clean') => ok('POST', '/jobs', { clientId: client.id, title, lineItems: [line()] });
const refusal = async (jobId, blockers, cookie = adminCookie) => {
  const result = await api('DELETE', `/jobs/${jobId}`, {}, cookie);
  assert.equal(result.status, 409, JSON.stringify(result.data));
  assert.equal(result.data.code, 'JOB_HAS_RECORDS');
  assert.deepEqual(result.data.blockers, blockers);
  assert.ok(await db.job.findUnique({ where: { id: jobId } }), 'the job is kept');
  return result.data.message;
};

test('deleting jobs', async (t) => {
  await t.test(
    'a job with nothing recorded is deleted with its visits, notes and open reminders; its quote stays converted',
    async () => {
      const quote = await newQuote({ title: 'Roof wash' });
      await approve(quote.id);
      const job = await ok('POST', `/quotes/${quote.id}/convert`, {});
      await ok('POST', `/jobs/${job.id}/visits`, { date: '2042-07-01', assignedUserIds: [users.field.id] });
      await ok('POST', `/jobs/${job.id}/visits`, { schedule: 'UNSCHEDULED' });
      const cancelled = await ok('POST', `/jobs/${job.id}/visits`, { date: '2042-07-08' });
      await ok('PATCH', `/visits/${cancelled.id}`, { status: 'CANCELLED' });
      await ok('POST', `/jobs/${job.id}/notes`, { body: 'Ladder needed' });
      await ok('POST', `/jobs/${job.id}/complete`, { laterVisits: 'CANCEL' });
      await ok('POST', `/jobs/${job.id}/reopen`, {});
      const reminders = await db.invoicingReminder.count({ where: { jobId: job.id } });
      const deleted = await ok('DELETE', `/jobs/${job.id}`, {});
      assert.deepEqual(deleted, { id: job.id, number: job.number, deleted: true });
      assert.equal((await api('GET', `/jobs/${job.id}`)).status, 404);
      assert.deepEqual(
        await Promise.all([
          db.visit.count({ where: { jobId: job.id } }),
          db.note.count({ where: { jobId: job.id } }),
          db.invoicingReminder.count({ where: { jobId: job.id } }),
          db.jobInvoicingPlan.count({ where: { jobId: job.id } }),
          db.jobLineItem.count({ where: { jobId: job.id } }),
        ]),
        [0, 0, 0, 0, 0],
      );
      const source = await ok('GET', `/quotes/${quote.id}`);
      assert.deepEqual(
        [source.status, source.job],
        ['CONVERTED', null],
        'converted stays final after the job is deleted',
      );
      const audit = await db.auditLog.findFirst({
        where: { companyId: company.id, entityType: 'job', entityId: job.id, action: 'job.deleted' },
      });
      assert.deepEqual(
        [
          audit.metadata.number,
          audit.metadata.quoteId,
          audit.metadata.visits,
          audit.metadata.notes,
          audit.metadata.invoicingReminders,
        ],
        [job.number, quote.id, 3, 1, reminders],
      );
      assert.equal((await api('DELETE', `/jobs/${job.id}`, {})).status, 404, 'deleting again finds nothing');
    },
  );

  await t.test('a request converted to a job stays converted after the job is deleted', async () => {
    const request = await ok('POST', '/requests', { clientId: client.id, title: 'Leaking tap' });
    const job = await ok('POST', `/requests/${request.id}/convert`, { target: 'job' });
    await ok('DELETE', `/jobs/${job.id}`, {});
    assert.equal((await ok('GET', `/requests/${request.id}`)).status, 'CONVERTED');
    const again = await api('POST', `/requests/${request.id}/convert`, { target: 'job' });
    assert.equal(again.status, 409);
    assert.match(JSON.stringify(again.data), /was deleted/);
  });

  await t.test('jobs with invoices, work, costs or client communication are closed instead', async () => {
    const invoiced = await newJob('Invoiced');
    await ok('POST', `/jobs/${invoiced.id}/invoice`, {});
    const done = await newJob('Visited');
    const visit = await ok('POST', `/jobs/${done.id}/visits`, { date: '2026-01-05' });
    await ok('PATCH', `/visits/${visit.id}`, { status: 'COMPLETED' });
    const message = await refusal(done.id, ['1 started or completed visit']);
    assert.equal(
      message,
      'This job has 1 started or completed visit, so it cannot be deleted. Close it instead to keep its records.',
    );
    await ok('POST', `/jobs/${done.id}/invoice`, {});
    assert.equal(
      await refusal(done.id, ['1 invoice', '1 started or completed visit']),
      'This job has 1 invoice and 1 started or completed visit, so it cannot be deleted. Close it instead to keep its records.',
    );
    await refusal(invoiced.id, ['1 invoice']);
    // A voided invoice still counts: the job stays for the record.
    const voided = await newJob('Voided invoice');
    const draft = await ok('POST', `/jobs/${voided.id}/invoice`, {});
    await ok('POST', `/invoices/${draft.id}/void`, { reason: 'CREATED_IN_ERROR' });
    await refusal(voided.id, ['1 invoice']);
    const costed = await newJob('Costed');
    await ok('POST', '/expenses', {
      name: `Supplies ${suffix}`,
      amountCents: 2450,
      expenseDate: '2026-10-10',
      idempotencyKey: randomUUID(),
      jobId: costed.id,
    });
    await ok('POST', '/expenses', {
      name: `More supplies ${suffix}`,
      amountCents: 550,
      expenseDate: '2026-10-11',
      idempotencyKey: randomUUID(),
      jobId: costed.id,
    });
    await refusal(costed.id, ['2 expenses']);
    const confirmed = await newJob('Confirmed');
    const upcoming = await ok('POST', `/jobs/${confirmed.id}/visits`, { date: '2042-08-01' });
    await db.visit.update({ where: { id: upcoming.id }, data: { clientConfirmedAt: new Date() } });
    await refusal(confirmed.id, ['1 client-confirmed visit']);
  });

  await t.test('only office users who may delete jobs can, within their company', async () => {
    const job = await newJob('Permission check');
    assert.equal((await api('DELETE', `/jobs/${job.id}`, {}, null)).status, 401);
    assert.equal((await api('DELETE', `/jobs/${job.id}`, {}, fieldCookie)).status, 403);
    assert.equal((await api('DELETE', `/jobs/${job.id}`, {}, foreignCookie)).status, 404);
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'CREW_LEAD' });
    try {
      assert.equal(
        (await api('DELETE', `/jobs/${job.id}`, {}, officeCookie)).status,
        403,
        'crew leads edit but do not delete',
      );
    } finally {
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    }
    assert.ok(await db.job.findUnique({ where: { id: job.id } }));
    assert.equal((await ok('DELETE', `/jobs/${job.id}`, {}, officeCookie)).deleted, true);
  });
});
