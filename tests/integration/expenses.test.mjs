import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaClient } = require('@prisma/client');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const PDFDocument = require('pdfkit');
const url = new URL(process.env.DATABASE_URL);
assert.match(url.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
const db = new PrismaClient();
const suffix = randomUUID().slice(0, 8),
  password = `Expense-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreignCompany,
  admin,
  office,
  field,
  colleague,
  outsider;
let adminCookie, officeCookie, fieldCookie, colleagueCookie, foreignCookie, client, job, otherJob, foreignJob;
const key = () => randomUUID();
const sha = (value) => createHash('sha256').update(value).digest('hex');
async function response(method, path, body, cookie = adminCookie) {
  return fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function api(method, path, body, cookie = adminCookie) {
  const r = await response(method, path, body, cookie),
    text = await r.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: r.status, data, headers: r.headers };
}
async function ok(method, path, body, cookie = adminCookie) {
  const r = await api(method, path, body, cookie);
  assert.ok(r.status >= 200 && r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}
async function login(user) {
  const r = await api('POST', '/auth/login', { email: user.email, password }, null);
  assert.equal(r.status, 201);
  return r.headers.get('set-cookie').split(';')[0];
}
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
async function receiptPdf(options = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument(options),
      chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc
      .fontSize(16)
      .text('Synthetic supplier receipt')
      .fontSize(10)
      .text('Equipment supplies: 24.50. Test document only.');
    doc.end();
  });
}
before(async () => {
  company = await db.company.create({
    data: { name: `Expense verification ${suffix}`, currency: 'INR', timeZone: 'America/New_York' },
  });
  foreignCompany = await db.company.create({ data: { name: `Expense isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({
      data: { name, role, companyId, passwordHash, hourlyCostCents: 3600, email: `${name}-${suffix}@example.invalid` },
    });
  [admin, office, field, colleague, outsider] = await Promise.all([
    user('expense-admin', 'ADMIN'),
    user('expense-office', 'OFFICE'),
    user('expense-field', 'FIELD'),
    user('expense-colleague', 'FIELD'),
    user('expense-outsider', 'ADMIN', foreignCompany.id),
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
    if (server.exitCode !== null) throw new Error(`Expense API exited: ${logs}`);
    try {
      if ((await fetch(base + '/health')).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(250);
  }
  assert.ok(ready, `Expense API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, colleagueCookie, foreignCookie] = await Promise.all(
    [admin, office, field, colleague, outsider].map(login),
  );
  client = await ok('POST', '/clients', { name: `Expense client ${suffix}` });
  const newJob = (title) =>
    ok('POST', '/jobs', {
      clientId: client.id,
      title,
      lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 10000 }],
    });
  job = await newJob('Assigned expense job');
  otherJob = await newJob('Unassigned expense job');
  await ok('POST', `/jobs/${job.id}/visits`, {
    startAt: '2041-03-10T14:00:00Z',
    endAt: '2041-03-10T15:00:00Z',
    assignedUserIds: [field.id],
  });
  const foreignClient = await ok('POST', '/clients', { name: 'Foreign expense client' }, foreignCookie);
  foreignJob = await ok(
    'POST',
    '/jobs',
    {
      clientId: foreignClient.id,
      title: 'Foreign job',
      lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 5000 }],
    },
    foreignCookie,
  );
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

const input = (overrides = {}) => ({
  name: `Supplies ${suffix}`,
  description: 'Synthetic expense',
  amountCents: 2450,
  expenseDate: '2024-03-10',
  idempotencyKey: key(),
  ...overrides,
});
const createExpense = (overrides = {}, cookie = adminCookie) => ok('POST', '/expenses', input(overrides), cookie);
const detail = (id, cookie = adminCookie) => ok('GET', `/expenses/${id}`, undefined, cookie);
const reportQuery = (query) => `/expense-reports?from=2024-01-01&to=2024-12-31&${query}`;
let code, fieldExpense, paidCandidate, sealedReceipt, pendingReceipt, paidBody;

test('manual expense rules and conservative compatibility', async (t) => {
  await t.test('general costs, signed credits and real date-only input preserve exact cents', async () => {
    const cost = await createExpense();
    assert.equal(cost.jobId, null);
    assert.equal(cost.amountCents, 2450);
    assert.equal(cost.expenseDate, '2024-03-10');
    assert.equal(cost.incurredAt, '2024-03-10T05:00:00.000Z');
    assert.equal(cost.costBasis, 'AS_ENTERED');
    assert.equal(cost.source, 'MANUAL');
    assert.equal(cost.createdById, admin.id);
    assert.equal(cost.reimbursementStatus, 'NOT_REQUIRED');
    const credit = await createExpense({ amountCents: -2450, expenseDate: '2024-02-29' });
    assert.equal(credit.amountCents, -2450);
    assert.equal(credit.expenseDate, '2024-02-29');
    for (const change of [
      { amountCents: 0 },
      { amountCents: 0.5 },
      { amountCents: 100000001 },
      { amountCents: -100000001 },
      { expenseDate: '2023-02-29' },
      { expenseDate: '2024-04-31' },
      { expenseDate: '2024-03-10T00:00:00Z' },
      { companyId: foreignCompany.id },
      { costBasis: 'NET_OF_TAX' },
      { name: ' ' },
    ]) {
      assert.equal((await api('POST', '/expenses', input(change))).status, 400, JSON.stringify(change));
    }
    assert.equal((await api('POST', '/expenses', input({ amountCents: -1, reimbursableToId: field.id }))).status, 400);
    assert.equal((await createExpense({ amountCents: -100000000 })).amountCents, -100000000);
  });
  await t.test(
    'new creates replay exactly and conflicting idempotency cannot lose or duplicate a purchase',
    async () => {
      const body = input();
      const [a, b] = await Promise.all([ok('POST', '/expenses', body), ok('POST', '/expenses', body)]);
      assert.deepEqual(a, b);
      assert.equal(await db.expense.count({ where: { id: a.id } }), 1);
      assert.equal((await api('POST', '/expenses', { ...body, amountCents: 1 })).status, 409);
      assert.equal((await api('POST', '/expenses', body, officeCookie)).status, 409);
      await ok('PATCH', `/expenses/${a.id}`, { version: a.version, name: 'Later correction' });
      assert.deepEqual(await ok('POST', '/expenses', body), a);
    },
  );
  await t.test('legacy creates preserve timestamps and identical keyless purchases remain distinct', async () => {
    const body = {
      jobId: job.id,
      description: 'Legacy purchase — retained',
      amountCents: 1987,
      incurredAt: '2024-03-10T04:59:59.789Z',
    };
    const a = await ok('POST', '/expenses', body),
      b = await ok('POST', '/expenses', body);
    assert.notEqual(a.id, b.id);
    assert.equal(a.description, body.description);
    assert.equal(a.name, null);
    assert.equal(a.incurredAt, body.incurredAt);
    assert.equal(a.expenseDate, '2024-03-09');
    assert.equal(a.costBasis, 'AS_ENTERED');
    const keyed = { ...body, idempotencyKey: key() };
    assert.deepEqual(await ok('POST', '/expenses', keyed), await ok('POST', '/expenses', keyed));
  });
  await t.test(
    'migrated provenance and oversized historical costs survive edits and permit a bounded negative correction',
    async () => {
      const legacy = await db.expense.create({
        data: {
          companyId: company.id,
          jobId: job.id,
          description: 'Migrated original description',
          amountCents: 2147483647,
          expenseDate: '2024-03-09',
          incurredAt: new Date('2024-03-10T04:59:59.789Z'),
          source: 'LEGACY',
          costBasis: 'UNKNOWN',
        },
      });
      const labelled = await ok('PATCH', `/expenses/${legacy.id}`, {
        version: legacy.version,
        name: 'Historical purchase',
      });
      assert.equal(labelled.amountCents, 2147483647);
      assert.equal(labelled.description, legacy.description);
      assert.equal(labelled.createdById, null);
      const credit = await ok('PATCH', `/expenses/${legacy.id}`, { version: labelled.version, amountCents: -321 });
      assert.equal(credit.amountCents, -321);
      assert.equal(credit.source, 'LEGACY');
      assert.equal(credit.costBasis, 'UNKNOWN');
      assert.equal(credit.incurredAt, legacy.incurredAt.toISOString());
      const history = await ok('GET', `/expenses/${legacy.id}/history`);
      assert.ok(
        history.items.some((item) => item.before?.amountCents === 2147483647 && item.after?.amountCents === -321),
      );
    },
  );
  await t.test('accounting codes are administrator controlled and snapshot original labels', async () => {
    for (const cookie of [officeCookie, fieldCookie])
      assert.equal((await api('POST', '/expense-codes', { label: 'Not permitted' }, cookie)).status, 403);
    code = await ok('POST', '/expense-codes', { label: `Supplies ${suffix}` });
    assert.equal((await api('POST', '/expense-codes', { label: `  SUPPLIES ${suffix.toUpperCase()}  ` })).status, 409);
    const cost = await createExpense({ accountingCodeId: code.id });
    const originalLabel = code.label;
    code = await ok('PATCH', `/expense-codes/${code.id}`, { version: code.version, label: `Materials ${suffix}` });
    assert.equal((await detail(cost.id)).accountingCodeLabel, originalLabel);
    assert.equal((await api('PATCH', `/expense-codes/${code.id}`, { version: 1, active: false })).status, 409);
    code = await ok('PATCH', `/expense-codes/${code.id}`, { version: code.version, active: false });
    assert.equal(
      (await ok('GET', '/expense-codes')).some((item) => item.id === code.id),
      false,
    );
    assert.equal(
      (await ok('GET', '/expense-codes?includeInactive=true')).some((item) => item.id === code.id),
      true,
    );
    assert.ok([400, 409].includes((await api('POST', '/expenses', input({ accountingCodeId: code.id }))).status));
    const corrected = await ok('PATCH', `/expenses/${cost.id}`, {
      version: cost.version,
      description: 'Historical code retained',
    });
    assert.equal(corrected.accountingCodeLabel, originalLabel);
    code = await ok('PATCH', `/expense-codes/${code.id}`, { version: code.version, active: true });
  });
});

test('expense ownership, corrections and operational totals', async (t) => {
  await t.test('FIELD sees only its own eligible submissions and scoped choices', async () => {
    fieldExpense = await createExpense({ jobId: job.id, reimbursableToId: field.id }, fieldCookie);
    assert.equal(fieldExpense.createdById, field.id);
    assert.equal(fieldExpense.reimbursementStatus, 'PENDING');
    assert.equal((await api('GET', `/expenses/${fieldExpense.id}`, undefined, colleagueCookie)).status, 404);
    assert.equal((await api('GET', `/expenses/${fieldExpense.id}`, undefined, foreignCookie)).status, 404);
    for (const route of [`/expenses/${fieldExpense.id}/history`, `/expenses/${fieldExpense.id}`])
      assert.equal((await api('GET', route, undefined, foreignCookie)).status, 404);
    assert.equal((await api('POST', '/expenses', input({ jobId: otherJob.id }), fieldCookie)).status, 404);
    assert.equal((await api('POST', '/expenses', input({ jobId: foreignJob.id }))).status, 404);
    assert.ok(
      [400, 403].includes(
        (await api('POST', '/expenses', input({ reimbursableToId: colleague.id }), fieldCookie)).status,
      ),
    );
    assert.ok([400, 404].includes((await api('POST', '/expenses', input({ reimbursableToId: outsider.id }))).status));
    const foreignCode = await ok('POST', '/expense-codes', { label: `Foreign ${suffix}` }, foreignCookie);
    assert.ok(
      [400, 404].includes((await api('POST', '/expenses', input({ accountingCodeId: foreignCode.id }))).status),
    );
    const byOffice = await createExpense({ reimbursableToId: field.id }, officeCookie);
    assert.equal((await api('GET', `/expenses/${byOffice.id}`, undefined, fieldCookie)).status, 404);
    const choices = await ok('GET', '/expense-options', undefined, fieldCookie);
    assert.deepEqual(
      choices.users.map((user) => user.id),
      [field.id],
    );
    assert.ok(choices.jobs.some((item) => item.id === job.id));
    assert.ok(!choices.jobs.some((item) => [otherJob.id, foreignJob.id].includes(item.id)));
    assert.ok(!JSON.stringify(choices).includes('hourlyCostCents'));
    const scoped = await ok('GET', `/expenses?createdById=${admin.id}`, undefined, fieldCookie);
    assert.equal(scoped.items.length, 0);
    assert.equal(scoped.total, 0);
  });
  await t.test("recipient changes hide another worker's claim and all retained history", async () => {
    const own = await createExpense({}, fieldCookie);
    const changed = await ok(
      'PATCH',
      `/expenses/${own.id}`,
      { version: own.version, reimbursableToId: colleague.id },
      officeCookie,
    );
    assert.equal(changed.reimbursableToId, colleague.id);
    for (const route of [`/expenses/${own.id}`, `/expenses/${own.id}/history`])
      assert.equal((await api('GET', route, undefined, fieldCookie)).status, 404);
    assert.equal(
      (await ok('GET', '/expenses', undefined, fieldCookie)).items.some((item) => item.id === own.id),
      false,
    );
  });
  await t.test('stale and concurrent updates preserve one complete audited correction', async () => {
    const cost = await createExpense({ jobId: job.id });
    const attempts = await Promise.all([
      api('PATCH', `/expenses/${cost.id}`, { version: cost.version, name: 'Correction A' }),
      api('PATCH', `/expenses/${cost.id}`, { version: cost.version, name: 'Correction B' }),
    ]);
    assert.deepEqual(attempts.map((result) => result.status).sort(), [200, 409]);
    const current = await detail(cost.id);
    assert.equal(current.version, cost.version + 1);
    const history = await ok('GET', `/expenses/${cost.id}/history`);
    assert.equal(history.items.filter((item) => item.action === 'expense.updated').length, 1);
    assert.ok(!JSON.stringify(history).includes('passwordHash'));
    const changed = await ok('PATCH', `/expenses/${cost.id}`, {
      version: current.version,
      expenseDate: '2024-11-03',
      jobId: null,
    });
    assert.equal(changed.expenseDate, '2024-11-03');
    assert.equal(changed.incurredAt, cost.incurredAt);
    assert.equal(changed.jobId, null);
  });
  await t.test('moving and soft deleting a cost updates each job exactly once while retaining history', async () => {
    const before = await ok('GET', '/reports');
    const baseline = (id) => before.jobs.find((item) => item.id === id).expenseCents;
    const cost = await createExpense({ jobId: job.id, amountCents: 3275 });
    const moved = await ok('PATCH', `/expenses/${cost.id}`, { version: cost.version, jobId: otherJob.id });
    let report = await ok('GET', '/reports');
    assert.equal(report.jobs.find((item) => item.id === job.id).expenseCents, baseline(job.id));
    assert.equal(report.jobs.find((item) => item.id === otherJob.id).expenseCents, baseline(otherJob.id) + 3275);
    const deleted = await ok('DELETE', `/expenses/${cost.id}`, {
      version: moved.version,
      reason: 'Duplicate synthetic purchase',
    });
    assert.ok(deleted.deletedAt);
    assert.equal(deleted.amountCents, 3275);
    report = await ok('GET', '/reports');
    assert.equal(report.jobs.find((item) => item.id === otherJob.id).expenseCents, baseline(otherJob.id));
    assert.equal(
      (await ok('GET', `/jobs/${otherJob.id}`)).expenses.some((item) => item.id === cost.id),
      false,
    );
    const deletedPage = await ok('GET', `/expenses?deleted=only&q=${encodeURIComponent(cost.name)}`);
    assert.ok(deletedPage.items.some((item) => item.id === cost.id));
    assert.equal(deletedPage.totals.amountCents, 0);
    assert.equal(
      (await api('PATCH', `/expenses/${cost.id}`, { version: deleted.version, name: 'Revive silently' })).status,
      409,
    );
    assert.ok((await ok('GET', `/expenses/${cost.id}/history`)).items.some((item) => item.action.includes('delet')));
  });
  await t.test('operational reports keep job plus general cost consistent during concurrent reassignment', async () => {
    let cost = await createExpense({ jobId: job.id, amountCents: 867530 });
    const initial = await ok('GET', '/reports');
    const expected = initial.totals.expenseCents + initial.totals.generalExpenseCents;
    for (let attempt = 0; attempt < 12; attempt++) {
      const [report, changed] = await Promise.all([
        ok('GET', '/reports'),
        ok('PATCH', `/expenses/${cost.id}`, { version: cost.version, jobId: cost.jobId ? null : job.id }),
      ]);
      assert.equal(report.totals.expenseCents + report.totals.generalExpenseCents, expected, `Reassignment ${attempt}`);
      cost = changed;
    }
  });
  await t.test(
    'historical own records remain readable after reassignment but FIELD edits require current assignment',
    async () => {
      const temporary = await ok('POST', '/jobs', {
        clientId: client.id,
        title: 'Reassigned work',
        lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 1000 }],
      });
      const visit = await ok('POST', `/jobs/${temporary.id}/visits`, {
        startAt: '2041-03-11T14:00:00Z',
        endAt: '2041-03-11T15:00:00Z',
        assignedUserIds: [field.id],
      });
      const cost = await createExpense({ jobId: temporary.id }, fieldCookie);
      await ok('PATCH', `/visits/${visit.id}`, { assignedUserIds: [colleague.id] });
      assert.equal((await detail(cost.id, fieldCookie)).id, cost.id);
      assert.ok(
        [403, 404].includes(
          (
            await api(
              'PATCH',
              `/expenses/${cost.id}`,
              { version: cost.version, description: 'No longer assigned' },
              fieldCookie,
            )
          ).status,
        ),
      );
    },
  );
  await t.test(
    'new links require active work while historical closed-job corrections do not reactivate work',
    async () => {
      const closedJob = await ok('POST', '/jobs', {
        clientId: client.id,
        title: 'Closed expense work',
        lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 1000 }],
      });
      const cost = await createExpense({ jobId: closedJob.id });
      await ok('POST', `/jobs/${closedJob.id}/complete`, {});
      assert.ok([400, 409].includes((await api('POST', '/expenses', input({ jobId: closedJob.id }))).status));
      await ok('PATCH', `/expenses/${cost.id}`, { version: cost.version, description: 'Historical correction' });
      assert.equal((await ok('GET', `/jobs/${closedJob.id}`)).status, 'COMPLETED');
    },
  );
});

async function beginReceipt(
  expense,
  bytes = pixel,
  contentType = 'image/png',
  cookie = adminCookie,
  name = 'receipt.png',
) {
  const current = await detail(expense.id, cookie);
  const intent = await ok(
    'POST',
    `/expenses/${expense.id}/receipts`,
    { version: current.version, fileName: name, contentType, size: bytes.length },
    cookie,
  );
  assert.equal(intent.expenseVersion, current.version + 1);
  const put = await fetch(intent.uploadUrl, { method: 'PUT', headers: { 'Content-Type': contentType }, body: bytes });
  assert.equal(put.status, 200);
  return intent;
}

test('private receipts validate and seal expense-owned bytes', async (t) => {
  await t.test('PNG receipt validates, downloads exact bytes and resists original-upload overwrite', async () => {
    paidCandidate = await createExpense({ jobId: job.id, reimbursableToId: field.id }, fieldCookie);
    sealedReceipt = await beginReceipt(paidCandidate, pixel, 'image/png', fieldCookie);
    const complete = await ok('POST', `/expense-receipts/${sealedReceipt.id}/complete`, {}, fieldCookie);
    assert.equal(complete.status, 'READY');
    const download = await ok('GET', `/expense-receipts/${sealedReceipt.id}/download`, undefined, fieldCookie);
    const file = await fetch(download.url);
    assert.equal(file.status, 200);
    assert.match(file.headers.get('content-disposition'), /attachment/i);
    assert.equal(sha(Buffer.from(await file.arrayBuffer())), sha(pixel));
    const unsigned = new URL(download.url);
    unsigned.search = '';
    assert.equal((await fetch(unsigned)).status, 403);
    assert.equal(
      (
        await fetch(sealedReceipt.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'image/png' },
          body: Buffer.alloc(pixel.length),
        })
      ).status,
      200,
    );
    const second = await ok('GET', `/expense-receipts/${sealedReceipt.id}/download`, undefined, fieldCookie);
    assert.equal(sha(Buffer.from(await (await fetch(second.url)).arrayBuffer())), sha(pixel));
    const saved = await db.expenseReceipt.findUnique({ where: { id: sealedReceipt.id } });
    assert.notEqual(saved.sealedKey, saved.objectKey);
    assert.equal(saved.sha256, sha(pixel));
    const history = await ok('GET', `/expenses/${paidCandidate.id}/history`, undefined, fieldCookie);
    const requested = history.items.find(
      (item) => item.action === 'expense.receipt_requested' && item.receipt?.id === sealedReceipt.id,
    );
    const sealed = history.items.find(
      (item) => item.action === 'expense.receipt_sealed' && item.receipt?.id === sealedReceipt.id,
    );
    assert.equal(requested?.receipt?.sha256, null, 'Request history must not claim a fingerprint established later');
    assert.equal(sealed?.receipt?.sha256, sha(pixel));
    const current = await detail(paidCandidate.id, fieldCookie);
    assert.ok(!JSON.stringify(current.receipts).includes(saved.objectKey));
    for (const cookie of [colleagueCookie, foreignCookie]) {
      assert.equal((await api('GET', `/expense-receipts/${sealedReceipt.id}/download`, undefined, cookie)).status, 404);
      assert.equal((await api('POST', `/expense-receipts/${sealedReceipt.id}/complete`, {}, cookie)).status, 404);
    }
  });
  await t.test('safe PDFs download unchanged while encrypted, truncated and corrupt files are rejected', async () => {
    const cost = await createExpense();
    const pdf = await receiptPdf();
    const receipt = await beginReceipt(cost, pdf, 'application/pdf', adminCookie, 'supplier.pdf');
    await ok('POST', `/expense-receipts/${receipt.id}/complete`, {});
    const link = await ok('GET', `/expense-receipts/${receipt.id}/download`);
    assert.equal(sha(Buffer.from(await (await fetch(link.url)).arrayBuffer())), sha(pdf));
    const jpeg = require('jpeg-js').encode({ data: Buffer.from([255, 128, 64, 255]), width: 1, height: 1 }, 80).data;
    const photo = await beginReceipt(cost, jpeg, 'image/jpeg', adminCookie, 'photo.jpg');
    const completions = await Promise.all([
      ok('POST', `/expense-receipts/${photo.id}/complete`, {}),
      ok('POST', `/expense-receipts/${photo.id}/complete`, {}),
    ]);
    assert.deepEqual(completions[0], completions[1]);
    assert.equal(completions[0].expenseVersion, photo.expenseVersion + 1);
    const photoLink = await ok('GET', `/expense-receipts/${photo.id}/download`);
    assert.equal(sha(Buffer.from(await (await fetch(photoLink.url)).arrayBuffer())), sha(jpeg));
    const encrypted = await receiptPdf({ userPassword: 'synthetic-only', ownerPassword: 'synthetic-owner' });
    for (const [bytes, mime, name] of [
      [encrypted, 'application/pdf', 'encrypted.pdf'],
      [Buffer.from('%PDF-1.7\nnot a document\n%%EOF'), 'application/pdf', 'invalid.pdf'],
      [Buffer.alloc(pixel.length), 'image/png', 'broken.png'],
      [pdf, 'image/jpeg', 'fake.jpg'],
    ]) {
      const intent = await beginReceipt(cost, bytes, mime, adminCookie, name);
      assert.ok([400, 422].includes((await api('POST', `/expense-receipts/${intent.id}/complete`, {})).status), name);
      assert.equal((await db.expenseReceipt.findUnique({ where: { id: intent.id } })).status, 'PENDING');
    }
  });
  await t.test(
    'receipt intents validate metadata, versions and aggregate count; deletion retains sealed evidence',
    async () => {
      const cost = await createExpense();
      for (const change of [
        { size: 20971521 },
        { size: 0 },
        { contentType: 'image/webp' },
        { fileName: '../secret.pdf' },
        { objectKey: 'foreign' },
        { version: 999 },
      ]) {
        const result = await api('POST', `/expenses/${cost.id}/receipts`, {
          version: cost.version,
          fileName: 'receipt.png',
          contentType: 'image/png',
          size: pixel.length,
          ...change,
        });
        assert.ok([400, 409].includes(result.status), JSON.stringify(change));
      }
      for (let count = 0; count < 10; count++) {
        const current = await detail(cost.id);
        await ok('POST', `/expenses/${cost.id}/receipts`, {
          version: current.version,
          fileName: `${count}.png`,
          contentType: 'image/png',
          size: pixel.length,
        });
      }
      const full = await detail(cost.id);
      assert.equal(
        (
          await api('POST', `/expenses/${cost.id}/receipts`, {
            version: full.version,
            fileName: 'eleventh.png',
            contentType: 'image/png',
            size: pixel.length,
          })
        ).status,
        409,
      );
      const receipt = full.receipts[0];
      await ok('DELETE', `/expense-receipts/${receipt.id}`, { version: full.version, reason: 'Abandoned upload' });
      const afterDelete = await detail(cost.id);
      await ok('POST', `/expenses/${cost.id}/receipts`, {
        version: afterDelete.version,
        fileName: 'replacement.png',
        contentType: 'image/png',
        size: pixel.length,
      });
      assert.ok((await db.expenseReceipt.findUnique({ where: { id: receipt.id } })).deletedAt);
      const stored = await db.expenseReceipt.findUnique({ where: { id: sealedReceipt.id } });
      assert.equal(stored.sha256, sha(pixel));
      pendingReceipt = await beginReceipt(paidCandidate, pixel, 'image/png', fieldCookie, 'pending-before-payment.png');
    },
  );
});

const payrollBody = (expenses, overrides = {}) => ({
  userIds: [field.id],
  throughDate: '2024-03-10',
  idempotencyKey: key(),
  includeTime: false,
  expenses: expenses.map((item) => ({ id: item.id, version: item.version })),
  ...overrides,
});
let untouchedHours, paidResult;
test('explicit atomic expense reimbursement and immutable payment history', async (t) => {
  await t.test('expenses-only selection pays exact claims and never approves unrelated hours', async () => {
    const categories = await ok('GET', '/time-categories');
    untouchedHours = await ok('POST', '/time-entries', {
      userId: field.id,
      categoryId: categories.find((item) => item.code === 'GENERAL').id,
      startedAt: '2024-03-09T15:00:00Z',
      endedAt: '2024-03-09T16:00:00Z',
    });
    const otherClaim = await createExpense({ reimbursableToId: field.id });
    const current = await detail(paidCandidate.id);
    paidBody = payrollBody([current]);
    const before = await ok('GET', '/reports');
    for (const cookie of [officeCookie, fieldCookie])
      assert.equal((await api('POST', '/timesheets/confirm-payroll', paidBody, cookie)).status, 403);
    const [a, b] = await Promise.all([
      ok('POST', '/timesheets/confirm-payroll', paidBody),
      ok('POST', '/timesheets/confirm-payroll', paidBody),
    ]);
    assert.deepEqual(a, b);
    paidResult = a;
    assert.equal(a.updatedCount, 0);
    assert.equal(a.paidExpenseCount, 1);
    assert.equal(a.paidExpenseCents, current.amountCents);
    assert.deepEqual(a.expenseIds, [current.id]);
    assert.deepEqual(a.timeEntryIds, []);
    assert.equal((await db.timeEntry.findUnique({ where: { id: untouchedHours.id } })).status, 'UNAPPROVED');
    assert.equal((await detail(otherClaim.id)).reimbursementStatus, 'PENDING');
    const paid = await detail(current.id);
    assert.equal(paid.reimbursementStatus, 'PAID');
    assert.ok(paid.paidAt);
    assert.equal(paid.payrollBatchId, a.batchId);
    const after = await ok('GET', '/reports');
    assert.deepEqual(after.totals, before.totals);
  });
  await t.test('paid costs and receipts are immutable, but READY completion retry is pure', async () => {
    const paid = await detail(paidCandidate.id);
    for (const change of [
      { name: 'Rewrite' },
      { description: 'Rewrite' },
      { amountCents: 1 },
      { expenseDate: '2024-01-01' },
      { jobId: null },
      { reimbursableToId: null },
      { accountingCodeId: code.id },
    ])
      assert.equal((await api('PATCH', `/expenses/${paid.id}`, { version: paid.version, ...change })).status, 409);
    assert.equal(
      (await api('DELETE', `/expenses/${paid.id}`, { version: paid.version, reason: 'Erase payment' })).status,
      409,
    );
    assert.equal(
      (
        await api('POST', `/expenses/${paid.id}/receipts`, {
          version: paid.version,
          fileName: 'new.png',
          contentType: 'image/png',
          size: pixel.length,
        })
      ).status,
      409,
    );
    assert.equal(
      (await api('DELETE', `/expense-receipts/${sealedReceipt.id}`, { version: paid.version, reason: 'Erase receipt' }))
        .status,
      409,
    );
    assert.equal((await api('POST', `/expense-receipts/${pendingReceipt.id}/complete`, {})).status, 409);
    const auditBefore = await db.auditLog.count({ where: { companyId: company.id } });
    await ok('POST', `/expense-receipts/${sealedReceipt.id}/complete`, {}, fieldCookie);
    assert.equal((await detail(paid.id)).version, paid.version);
    assert.equal(await db.auditLog.count({ where: { companyId: company.id } }), auditBefore);
    assert.deepEqual(await ok('POST', '/timesheets/confirm-payroll', paidBody), paidResult);
    assert.equal((await api('POST', '/timesheets/confirm-payroll', { ...paidBody, includeTime: true })).status, 409);
  });
  await t.test(
    'administrator adjustment reduces cost once without mutating or netting original settlement',
    async () => {
      const paid = await detail(paidCandidate.id),
        before = await ok('GET', '/reports');
      const body = input({ amountCents: -450, jobId: job.id, adjustmentReason: 'Supplier refunded unused materials' });
      assert.equal((await api('POST', `/expenses/${paid.id}/adjustments`, body, officeCookie)).status, 403);
      const adjustment = await ok('POST', `/expenses/${paid.id}/adjustments`, body);
      assert.equal(adjustment.originalExpenseId, paid.id);
      assert.equal(adjustment.source, 'ADJUSTMENT');
      assert.equal(adjustment.reimbursementStatus, 'NOT_REQUIRED');
      assert.deepEqual(await ok('POST', `/expenses/${paid.id}/adjustments`, body), adjustment);
      const after = await ok('GET', '/reports');
      assert.equal(
        after.jobs.find((item) => item.id === job.id).expenseCents,
        before.jobs.find((item) => item.id === job.id).expenseCents - 450,
      );
      const unchanged = await detail(paid.id);
      assert.equal(unchanged.amountCents, paid.amountCents);
      assert.equal(unchanged.payrollBatchId, paid.payrollBatchId);
      assert.equal(unchanged.version, paid.version);
      assert.ok(unchanged.adjustments.some((item) => item.id === adjustment.id));
      const batch = await ok('GET', `/payroll-batches/${paid.payrollBatchId}`);
      assert.equal(batch.expenseCents, paid.amountCents);
      assert.equal(batch.expenses[0].amountCents, paid.amountCents);
    },
  );
  await t.test('stale or wrong-recipient selections roll back both hours and expense payments', async () => {
    const claim = await createExpense({ reimbursableToId: field.id });
    const stale = await createExpense({ reimbursableToId: field.id });
    const wrong = await createExpense({ reimbursableToId: colleague.id });
    for (const expense of [
      { id: stale.id, version: stale.version + 1 },
      { id: wrong.id, version: wrong.version },
    ]) {
      const result = await api('POST', '/timesheets/confirm-payroll', {
        ...payrollBody([claim], { includeTime: true }),
        expenses: [{ id: claim.id, version: claim.version }, expense],
      });
      assert.ok([400, 409].includes(result.status));
      assert.equal((await detail(claim.id)).reimbursementStatus, 'PENDING');
      assert.equal((await db.timeEntry.findUnique({ where: { id: untouchedHours.id } })).status, 'UNAPPROVED');
    }
    const foreign = await createExpense({ reimbursableToId: outsider.id }, foreignCookie);
    assert.ok(
      [404, 409].includes(
        (await api('POST', '/timesheets/confirm-payroll', payrollBody([foreign], { includeTime: true }))).status,
      ),
    );
    assert.equal((await db.timeEntry.findUnique({ where: { id: untouchedHours.id } })).status, 'UNAPPROVED');
    const credit = await createExpense({ amountCents: -100 });
    assert.equal((await api('POST', '/timesheets/confirm-payroll', payrollBody([credit]))).status, 409);
  });
  await t.test(
    'competing confirmations pay a claim once and independent future expenses ignore the hours cutoff',
    async () => {
      const claim = await createExpense({ reimbursableToId: colleague.id, expenseDate: '2040-02-29' });
      const a = payrollBody([claim], { userIds: [colleague.id] }),
        b = { ...a, idempotencyKey: key() };
      const results = await Promise.all([
        api('POST', '/timesheets/confirm-payroll', a),
        api('POST', '/timesheets/confirm-payroll', b),
      ]);
      assert.deepEqual(results.map((item) => item.status).sort(), [201, 409]);
      const paid = await detail(claim.id);
      assert.equal(paid.reimbursementStatus, 'PAID');
      const batch = await ok('GET', `/payroll-batches/${paid.payrollBatchId}`);
      assert.equal(batch.timeEntries.length, 0);
      assert.equal(batch.expenses.length, 1);
      assert.equal(batch.expenses[0].id, claim.id);
    },
  );
  await t.test('legacy time-only confirmation pays no expenses and the ADMIN batch history is scoped', async () => {
    const claim = await createExpense({ reimbursableToId: field.id });
    const result = await ok('POST', '/timesheets/confirm-payroll', {
      userIds: [field.id],
      throughDate: '2024-03-10',
      idempotencyKey: key(),
    });
    assert.equal(result.updatedCount, 1);
    assert.equal(result.paidExpenseCount, 0);
    assert.equal((await detail(claim.id)).reimbursementStatus, 'PENDING');
    assert.equal((await db.timeEntry.findUnique({ where: { id: untouchedHours.id } })).status, 'PAID');
    const batch = await ok('GET', `/payroll-batches/${result.batchId}`);
    assert.equal(batch.timeEntries[0].durationSeconds, 3600);
    assert.equal(batch.timeEntries[0].hourlyCostCents, 3600);
    assert.equal(batch.timeCostCents, 3600);
    assert.equal(batch.expenses.length, 0);
    for (const cookie of [fieldCookie, officeCookie]) {
      assert.equal((await api('GET', '/payroll-batches', undefined, cookie)).status, 403);
      assert.equal((await api('GET', `/payroll-batches/${result.batchId}`, undefined, cookie)).status, 403);
    }
    assert.equal((await api('GET', `/payroll-batches/${result.batchId}`, undefined, foreignCookie)).status, 404);
    const page = await ok('GET', `/payroll-batches?userId=${field.id}&limit=1`);
    assert.equal(page.items.length, 1);
    assert.ok(page.total >= 2);
    assert.equal(page.hasMore, true);
  });
  await t.test('combined confirmation commits exact hour and claim snapshots in one batch', async () => {
    const categories = await ok('GET', '/time-categories');
    const hour = await ok('POST', '/time-entries', {
      userId: field.id,
      categoryId: categories.find((item) => item.code === 'GENERAL').id,
      startedAt: '2024-03-10T15:00:00Z',
      endedAt: '2024-03-10T15:30:00Z',
    });
    const claim = await createExpense({ amountCents: 777, reimbursableToId: field.id });
    const result = await ok('POST', '/timesheets/confirm-payroll', payrollBody([claim], { includeTime: true }));
    assert.equal(result.updatedCount, 1);
    assert.equal(result.paidExpenseCount, 1);
    assert.equal(result.paidExpenseCents, 777);
    assert.equal(result.timeCostCents, 1800);
    const batch = await ok('GET', `/payroll-batches/${result.batchId}`);
    assert.deepEqual(
      batch.timeEntries.map((item) => item.id),
      [hour.id],
    );
    assert.deepEqual(
      batch.expenses.map((item) => item.id),
      [claim.id],
    );
    assert.equal(batch.payableSeconds, 1800);
    assert.equal(batch.timeCostCents, 1800);
    assert.equal(batch.expenseCents, 777);
    assert.equal((await detail(claim.id)).payrollBatchId, batch.id);
  });
  await t.test(
    'editing and confirming concurrently cannot pay a different amount than the selected version',
    async () => {
      const claim = await createExpense({ amountCents: 910, reimbursableToId: field.id });
      const results = await Promise.all([
        api('PATCH', `/expenses/${claim.id}`, { version: claim.version, amountCents: 920 }),
        api('POST', '/timesheets/confirm-payroll', payrollBody([claim])),
      ]);
      assert.equal(results.filter((item) => item.status >= 200 && item.status < 300).length, 1);
      assert.equal(results.filter((item) => item.status === 409).length, 1);
      const current = await detail(claim.id);
      if (current.reimbursementStatus === 'PAID') {
        assert.equal(current.amountCents, 910);
        assert.equal((await ok('GET', `/payroll-batches/${current.payrollBatchId}`)).expenseCents, 910);
      } else {
        assert.equal(current.amountCents, 920);
        assert.equal(current.paidAt, null);
      }
    },
  );
  await t.test('historically inactive recipients can be reimbursed without inventing hours', async () => {
    const recipient = await db.user.create({
      data: {
        companyId: company.id,
        name: 'Former employee',
        email: `former-${suffix}@example.invalid`,
        passwordHash: 'non-authenticating-test-placeholder',
        role: 'FIELD',
      },
    });
    const claim = await createExpense({ reimbursableToId: recipient.id, amountCents: 321 });
    await db.user.update({ where: { id: recipient.id }, data: { active: false } });
    const result = await ok('POST', '/timesheets/confirm-payroll', payrollBody([claim], { userIds: [recipient.id] }));
    assert.equal(result.updatedCount, 0);
    assert.equal(result.paidExpenseCents, 321);
    assert.equal((await detail(claim.id)).reimbursableTo.active, false);
  });
  await t.test('pre-migration time-only idempotency evidence still replays without fabricated batches', async () => {
    const body = { userIds: [field.id], throughDate: '2024-01-01', idempotencyKey: key() };
    const original = { updatedCount: 3, throughDate: body.throughDate, userIds: body.userIds };
    const fingerprint = sha(JSON.stringify({ actor: admin.id, action: 'payroll', input: body }));
    await db.timeMutation.create({
      data: { companyId: company.id, key: body.idempotencyKey, fingerprint, result: original },
    });
    assert.deepEqual(await ok('POST', '/timesheets/confirm-payroll', body), original);
    assert.deepEqual(
      await ok('POST', '/timesheets/confirm-payroll', { ...body, includeTime: true, expenses: [] }),
      original,
    );
    assert.equal(
      await db.payrollBatch.count({ where: { companyId: company.id, idempotencyKey: body.idempotencyKey } }),
      0,
    );
  });
});

test('expense reports reconcile filtered signed costs independently of paging and reimbursement', async (t) => {
  await t.test('general/job, credit and pending/paid totals match every filtered row', async () => {
    const marker = `Report ${suffix}`;
    await createExpense({ name: marker, amountCents: 1000 });
    await createExpense({ name: marker, amountCents: -250, jobId: job.id });
    const pending = await createExpense({ name: marker, amountCents: 700, reimbursableToId: field.id, jobId: job.id });
    const paid = await createExpense({ name: marker, amountCents: 300, reimbursableToId: colleague.id });
    await ok('POST', '/timesheets/confirm-payroll', payrollBody([paid], { userIds: [colleague.id] }));
    const deleted = await createExpense({ name: marker, amountCents: 9999 });
    await ok('DELETE', `/expenses/${deleted.id}`, { version: deleted.version, reason: 'Report exclusion fixture' });
    const query = `q=${encodeURIComponent(marker)}`;
    const all = await ok('GET', reportQuery(query));
    const page = await ok('GET', reportQuery(`${query}&limit=1&offset=1`));
    assert.equal(all.total, 4);
    assert.equal(page.items.length, 1);
    assert.equal(page.total, 4);
    assert.deepEqual(all.totals, page.totals);
    assert.deepEqual(all.totals, {
      count: 4,
      amountCents: 1750,
      jobExpenseCents: 450,
      generalExpenseCents: 1300,
      pendingReimbursementCents: 700,
      paidReimbursementCents: 300,
    });
    const general = await ok('GET', reportQuery(`${query}&scope=GENERAL`));
    assert.equal(general.totals.amountCents, 1300);
    const selected = await ok('GET', reportQuery(`${query}&status=PENDING&reimbursableToId=${field.id}`));
    assert.deepEqual(
      selected.items.map((item) => item.id),
      [pending.id],
    );
    const withDeleted = await ok('GET', reportQuery(`${query}&deleted=include`));
    assert.equal(withDeleted.total, 5);
    assert.deepEqual(withDeleted.totals, all.totals);
    const operational = await ok('GET', '/reports');
    assert.ok(Number.isInteger(operational.totals.generalExpenseCents));
  });
  await t.test('CSV escapes formulas and delimiters, enforces bounded dates and never widens FIELD scope', async () => {
    const name = `=HYPERLINK("invalid","${suffix}")`;
    const entry = await createExpense({
      name,
      description: 'Line one\nLine two, quoted "text"',
      amountCents: -123,
      expenseDate: '2024-12-31',
    });
    const result = await response(
      'GET',
      `/expense-reports/csv?from=2024-12-31&to=2024-12-31&q=${encodeURIComponent(suffix)}`,
    );
    assert.equal(result.status, 200);
    assert.match(result.headers.get('content-type'), /csv/);
    const csv = await result.text();
    assert.ok(csv.includes(entry.id));
    assert.ok(csv.includes("'=HYPERLINK"));
    assert.ok(csv.includes('""text""'));
    const hidden = await response(
      'GET',
      `/expense-reports/csv?from=2024-01-01&to=2024-12-31&createdById=${admin.id}`,
      undefined,
      fieldCookie,
    );
    assert.equal(hidden.status, 200);
    assert.ok(!(await hidden.text()).includes(entry.id));
    for (const query of [
      '',
      'from=2024-01-01',
      'from=2024-12-31&to=2024-01-01',
      'from=2023-01-01&to=2024-12-31',
      'from=2024-02-30&to=2024-03-01',
    ])
      assert.equal((await api('GET', `/expense-reports?${query}`)).status, 400, query);
  });
});
