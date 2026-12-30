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
const password = `Progress-invoicing-verification-${randomUUID()}`;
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
    data: { name: `Progress invoicing verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Progress invoicing isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('pi-admin', 'ADMIN'),
    user('pi-office', 'OFFICE'),
    user('pi-field', 'FIELD'),
    user('pi-outsider', 'ADMIN', foreign.id),
    user('pi-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Progress invoicing API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Progress invoicing API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Progress invoicing client ${suffix}`,
    email: `pi-${suffix}@example.invalid`,
  });
  const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
  token = new URL(link.url).hash.replace('#token=', '');
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

// The contract in docs/features/progress-invoicing.md.
const key = () => randomUUID();
const fields = ['subtotalCents', 'discountCents', 'taxCents', 'totalCents'];
const amounts = (row) => fields.map((field) => row[field]);
const sum = (rows, field) => rows.reduce((total, row) => total + row[field], 0);
const share = (amount, numerator, denominator) =>
  Math.floor((amount * numerator * 2 + denominator) / (denominator * 2));
const percent = (...rows) => rows.map(([description, value]) => ({ description, value }));
const lines = () => [
  { name: 'Patio construction', quantity: 1, unitPriceCents: 250000 },
  { name: 'Paving stones', quantity: 40, unitPriceCents: 2500 },
  { name: 'Loyalty discount', quantity: 1, unitPriceCents: -10000 },
];
const newJob = (extra = {}) =>
  ok('POST', '/jobs', {
    clientId: client.id,
    title: `Patio project ${key().slice(0, 6)}`,
    lineItems: lines(),
    taxBps: 1800,
    discountCents: 20000,
    ...extra,
  });
const scheduleOf = (id) => ok('GET', `/jobs/${id}/payment-schedule`);
const setSchedule = (id, kind, installments, cookie) =>
  ok('PUT', `/jobs/${id}/payment-schedule`, { kind, installments }, cookie);
const bill = (jobId, installmentId, body = {}, cookie) =>
  ok('POST', `/jobs/${jobId}/payment-schedule/${installmentId}/invoice`, body, cookie);
const reminders = (id) => ok('GET', `/invoicing-reminders?jobId=${id}&limit=100`);
const today = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
function checkInvoice(invoice) {
  assert.equal(invoice.pricingMode, 'PROGRESS');
  assert.equal(
    invoice.subtotalCents - invoice.discountCents + invoice.taxCents,
    invoice.totalCents,
    'the invoice balances',
  );
  assert.equal(sum(invoice.lineItems, 'dueCents'), invoice.subtotalCents, 'line shares add up to the subtotal');
  for (const item of invoice.lineItems)
    assert.ok(
      Math.abs(item.dueCents) <= Math.abs(item.totalCents) && item.dueCents * item.totalCents >= 0,
      `${item.name}: share within the item`,
    );
}

test('progress invoicing by payment schedule', async (t) => {
  let job, schedule, first;
  const invoices = [];
  await t.test('a one-off job gets a percentage schedule that adds up to 100%', async () => {
    job = await newJob();
    const empty = await scheduleOf(job.id);
    assert.deepEqual([empty.scheduled, empty.installments.length, empty.jobTotalCents], [false, 0, job.totalCents]);
    const invalid = [
      [{ kind: 'PERCENT', installments: percent(['Deposit', 3000], ['Final', 6000]) }, /90%, not 100%/],
      [{ kind: 'PERCENT', installments: percent(['All', 10000]) }],
      [{ kind: 'PERCENT', installments: percent(['Deposit', 10000], ['Final', 0]) }],
      [{ kind: 'PERCENT', installments: percent(['Deposit', 2500.5], ['Final', 7499.5]) }],
      [{ kind: 'PERCENT', installments: percent([' ', 5000], ['Final', 5000]) }],
      [
        {
          kind: 'PERCENT',
          installments: Array.from({ length: 21 }, (_, i) => ({
            description: `Stage ${i + 1}`,
            value: i < 20 ? 476 : 480,
          })),
        },
      ],
      [
        { kind: 'FIXED', installments: percent(['Deposit', 1000], ['Final', job.totalCents - 1001]) },
        /not the job total/,
      ],
      [{ kind: 'SHARES', installments: percent(['A', 5000], ['B', 5000]) }],
      [{ kind: 'PERCENT', installments: percent(['A', 5000], ['B', 5000]), extra: true }],
    ];
    for (const [body, message] of invalid) {
      const result = await api('PUT', `/jobs/${job.id}/payment-schedule`, body);
      assert.equal(result.status, 400, JSON.stringify(body).slice(0, 120));
      if (message) assert.match(result.data.message, message);
    }
    const body = { kind: 'PERCENT', installments: percent(['A', 5000], ['B', 5000]) };
    for (const [cookie, status] of [
      [fieldCookie, 403],
      [null, 401],
      [foreignCookie, 404],
    ]) {
      assert.equal((await api('PUT', `/jobs/${job.id}/payment-schedule`, body, cookie)).status, status);
      assert.equal((await api('GET', `/jobs/${job.id}/payment-schedule`, undefined, cookie)).status, status);
    }
    schedule = await setSchedule(
      job.id,
      'PERCENT',
      percent(['Deposit', 3000], ['Progress payment', 4000], ['Final payment', 3000]),
      officeCookie,
    );
    assert.equal(schedule.scheduled, true);
    assert.deepEqual(
      schedule.installments.map((row) => [row.position, row.description, row.value, row.state]),
      [
        [1, 'Deposit', 3000, 'NEXT'],
        [2, 'Progress payment', 4000, 'UPCOMING'],
        [3, 'Final payment', 3000, 'UPCOMING'],
      ],
    );
    const planned = [share(job.totalCents, 3000, 10000), share(job.totalCents, 4000, 10000)];
    assert.deepEqual(
      schedule.installments.map((row) => row.plannedCents),
      [...planned, job.totalCents - planned[0] - planned[1]],
      'the last installment takes the remainder',
    );
    assert.equal(schedule.nextInstallmentId, schedule.installments[0].id);
    assert.deepEqual(schedule.progress, {
      paidCents: 0,
      awaitingCents: 0,
      draftCents: 0,
      remainingCents: job.totalCents,
    });
    assert.deepEqual((await ok('GET', `/jobs/${job.id}`)).paymentSchedule, { installments: 3, remaining: 3 });
    assert.ok(
      await db.auditLog.findFirst({
        where: { companyId: company.id, entityId: job.id, action: 'job.payment_schedule_set' },
      }),
    );
  });

  await t.test('a scheduled job is billed only through its installments, in order', async () => {
    const whole = await api('POST', `/jobs/${job.id}/invoice`, {});
    assert.equal(whole.status, 409);
    assert.match(whole.data.message, /payment schedule/);
    assert.ok(
      !(await ok('GET', `/invoice-batches/options?clientId=${client.id}&dueOnly=false&limit=100`)).items.some(
        (row) => row.id === job.id,
      ),
      'Batch invoicing leaves it out',
    );
    const chooser = (await ok('GET', `/invoice-batches/client-options?clientId=${client.id}`)).items.find(
      (item) => item.id === job.id,
    );
    assert.ok(
      chooser && !chooser.selection && /payment schedule/.test(chooser.unavailableReason),
      JSON.stringify(chooser),
    );
    const recurring = await api('POST', `/jobs/${job.id}/recurrence`, {
      startAt: '2034-08-01T04:30:00Z',
      endAt: '2034-08-01T05:30:00Z',
      frequency: 'WEEKLY',
      occurrences: 3,
      assignedUserIds: [],
    });
    assert.equal(recurring.status, 409);
    assert.match(recurring.data.message, /payment schedule/);
    const early = await api('POST', `/jobs/${job.id}/payment-schedule/${schedule.installments[1].id}/invoice`, {});
    assert.equal(early.status, 409);
    assert.match(early.data.message, /first/);
    for (const [cookie, status] of [
      [fieldCookie, 403],
      [null, 401],
      [foreignCookie, 404],
    ])
      assert.equal(
        (await api('POST', `/jobs/${job.id}/payment-schedule/${schedule.installments[0].id}/invoice`, {}, cookie))
          .status,
        status,
      );
    assert.equal((await api('POST', `/jobs/${job.id}/payment-schedule/${randomUUID()}/invoice`, {})).status, 404);
  });

  await t.test('the next installment becomes a draft progress invoice with its locked share', async () => {
    const [deposit] = schedule.installments;
    const [a, b] = await Promise.all([
      bill(job.id, deposit.id, { dueAt: '2026-11-30T12:00:00.000Z' }, officeCookie),
      bill(job.id, deposit.id, { dueAt: '2026-11-30T12:00:00.000Z' }),
    ]);
    assert.equal(a.id, b.id, 'Creating the same installment twice returns its one invoice');
    first = a;
    invoices.push(first);
    assert.equal(await db.invoice.count({ where: { companyId: company.id, jobId: job.id } }), 1);
    assert.deepEqual([first.status, first.jobId, first.dueAt], ['DRAFT', job.id, '2026-11-30T12:00:00.000Z']);
    assert.match(first.title, /Deposit \(1 of 3\)$/);
    assert.equal(first.totalCents, share(job.totalCents, 3000, 10000));
    assert.equal(
      first.discountCents,
      share(job.discountCents, first.totalCents, job.totalCents),
      'the discount is shared in proportion',
    );
    assert.equal(first.taxCents, share(job.taxCents, first.totalCents, job.totalCents), 'so is the tax');
    checkInvoice(first);
    assert.deepEqual(
      first.lineItems.map((item) => item.totalCents),
      [250000, 100000, -10000],
      'Item Total: lines keep the full item amount',
    );
    assert.equal(first.capabilities.canEditAmounts, false);
    const charge = await db.invoiceCharge.findFirstOrThrow({ where: { invoiceId: first.id } });
    assert.deepEqual(
      [charge.kind, charge.claimKey, charge.installmentId, charge.totalCents],
      ['INSTALLMENT', `installment:${deposit.id}`, deposit.id, first.totalCents],
    );
    const patch = await api('PATCH', `/invoices/${first.id}`, {
      clientId: client.id,
      title: 'Changed',
      lineItems: lines(),
    });
    assert.equal(patch.status, 409);
    assert.match(patch.data.message, /payment schedule/);
    const detail = await ok('GET', `/invoices/${first.id}`);
    assert.deepEqual(
      [
        detail.progress.position,
        detail.progress.count,
        detail.progress.description,
        detail.progress.jobNumber,
        detail.progress.jobTotalCents,
      ],
      [1, 3, 'Deposit', job.number, job.totalCents],
    );
    assert.deepEqual(
      detail.progress.schedule.map((row) => [row.description, row.percentBps, row.status, row.current]),
      [
        ['Deposit', 3000, 'UPCOMING', true],
        ['Progress payment', 4000, 'UPCOMING', false],
        ['Final payment', 3000, 'UPCOMING', false],
      ],
      'a draft reads as upcoming',
    );
    const view = await scheduleOf(job.id);
    assert.deepEqual(
      view.installments.map((row) => row.state),
      ['DRAFT', 'NEXT', 'UPCOMING'],
    );
    assert.equal(view.progress.draftCents, first.totalCents);
    assert.ok(
      await db.auditLog.findFirst({
        where: { companyId: company.id, entityId: job.id, action: 'job.installment_invoiced' },
      }),
    );
  });

  await t.test('paying an installment shows on the schedule, the invoice, the PDF and the client hub', async () => {
    await ok('POST', `/invoices/${first.id}/issue`, {});
    const paid = await ok('POST', `/invoices/${first.id}/payments`, {
      amountCents: first.totalCents,
      method: 'BANK_TRANSFER',
      idempotencyKey: key(),
    });
    assert.equal(paid.status ?? (await ok('GET', `/invoices/${first.id}`)).status, 'PAID');
    const view = await scheduleOf(job.id);
    assert.deepEqual(
      view.installments.map((row) => row.state),
      ['PAID', 'NEXT', 'UPCOMING'],
    );
    assert.equal(view.progress.paidCents, first.totalCents);
    const detail = await ok('GET', `/invoices/${first.id}`);
    assert.equal(detail.progress.schedule[0].status, 'PAID');
    const pdf = await api('GET', `/invoices/${first.id}/pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.type, 'application/pdf');
    const shown = (await portal('GET', '/portal')).data.invoices.find((row) => row.id === first.id);
    assert.ok(shown, 'the client sees the issued progress invoice');
    assert.deepEqual(
      shown.lineItems.map((item) => item.dueCents),
      first.lineItems.map((item) => item.dueCents),
    );
    assert.deepEqual(
      [shown.progress.position, shown.progress.count, shown.progress.schedule.map((row) => row.status)],
      [1, 3, ['PAID', 'UPCOMING', 'UPCOMING']],
    );
  });

  await t.test('job price changes move the remaining installments; what is billed stays', async () => {
    const before = await scheduleOf(job.id);
    const grown = await ok('PATCH', `/jobs/${job.id}`, {
      lineItems: [...lines(), { name: 'Garden lights', quantity: 4, unitPriceCents: 5000 }],
    });
    assert.ok(grown.totalCents > job.totalCents);
    const after = await scheduleOf(job.id);
    assert.equal(
      after.installments[0].plannedCents,
      before.installments[0].plannedCents,
      'the paid deposit is unchanged',
    );
    assert.equal(after.installments[1].plannedCents, share(grown.totalCents, 4000, 10000));
    assert.equal(sum(after.installments, 'plannedCents'), grown.totalCents);
    const shrink = await api('PATCH', `/jobs/${job.id}`, {
      lineItems: [{ name: 'Survey', quantity: 1, unitPriceCents: 30000 }],
    });
    assert.equal(shrink.status, 409);
    assert.match(shrink.data.message, /already bill/);
    job = grown;
  });

  await t.test('an invoiced installment keeps its place and amount; the rest of the schedule can change', async () => {
    const [paid, progress, final] = (await scheduleOf(job.id)).installments;
    const kept = { id: paid.id, description: paid.description, value: paid.value };
    const attempts = [
      {
        kind: 'PERCENT',
        installments: [
          { ...kept, value: 2500 },
          { id: progress.id, description: 'Progress', value: 4500 },
          { id: final.id, description: 'Final', value: 3000 },
        ],
      },
      {
        kind: 'PERCENT',
        installments: [
          { ...kept, description: 'Renamed' },
          { id: progress.id, description: 'Progress', value: 4000 },
          { id: final.id, description: 'Final', value: 3000 },
        ],
      },
      {
        kind: 'PERCENT',
        installments: [
          { id: progress.id, description: 'Progress', value: 4000 },
          kept,
          { id: final.id, description: 'Final', value: 3000 },
        ],
      },
      {
        kind: 'PERCENT',
        installments: [
          { id: progress.id, description: 'Progress', value: 5000 },
          { id: final.id, description: 'Final', value: 5000 },
        ],
      },
      {
        kind: 'FIXED',
        installments: [
          { ...kept, value: paid.plannedCents },
          { description: 'Rest', value: job.totalCents - paid.plannedCents },
        ],
      },
    ];
    for (const attempt of attempts)
      assert.equal(
        (await api('PUT', `/jobs/${job.id}/payment-schedule`, attempt)).status,
        409,
        JSON.stringify(attempt).slice(0, 160),
      );
    const updated = await setSchedule(job.id, 'PERCENT', [
      kept,
      { id: progress.id, description: 'Framing', value: 2000 },
      { description: 'Lighting', value: 2000 },
      { id: final.id, description: 'Final payment', value: 3000 },
    ]);
    assert.deepEqual(
      updated.installments.map((row) => [row.position, row.description, row.value, row.state]),
      [
        [1, 'Deposit', 3000, 'PAID'],
        [2, 'Framing', 2000, 'NEXT'],
        [3, 'Lighting', 2000, 'UPCOMING'],
        [4, 'Final payment', 3000, 'UPCOMING'],
      ],
    );
    assert.equal(updated.installments[0].id, paid.id);
    assert.equal(sum(updated.installments, 'plannedCents'), job.totalCents);
    const removed = await api('DELETE', `/jobs/${job.id}/payment-schedule`, {});
    assert.equal(removed.status, 409, 'a schedule that has invoiced something stays');
    assert.ok(
      await db.auditLog.findFirst({
        where: { companyId: company.id, entityId: job.id, action: 'job.payment_schedule_updated' },
      }),
    );
    schedule = updated;
  });

  await t.test('the final installment bills exactly what is left, and the invoices add up to the job', async () => {
    for (const row of schedule.installments.slice(1)) {
      const invoice = await bill(job.id, row.id);
      checkInvoice(invoice);
      invoices.push(invoice);
    }
    assert.match(invoices[3].title, /Final payment \(4 of 4\)$/);
    const current = await ok('GET', `/jobs/${job.id}`);
    for (const field of fields) assert.equal(sum(invoices, field), current[field], `${field} adds up`);
    assert.deepEqual(current.paymentSchedule, { installments: 4, remaining: 0 });
    const view = await scheduleOf(job.id);
    assert.deepEqual([view.nextInstallmentId, view.remainingCents, view.progress.remainingCents], [null, 0, 0]);
    assert.equal(
      (await api('PATCH', `/jobs/${job.id}`, { title: 'Too late' })).status,
      409,
      'a fully invoiced job is locked as before',
    );
    assert.equal(
      (
        await api('PUT', `/jobs/${job.id}/payment-schedule`, {
          kind: 'PERCENT',
          installments: schedule.installments.map((row) => ({
            id: row.id,
            description: row.description,
            value: row.value,
          })),
        })
      ).status,
      409,
    );
    assert.equal((await api('POST', `/jobs/${job.id}/invoice`, {})).status, 409);
  });

  await t.test('voiding an installment invoice frees it to be invoiced again for the same amount', async () => {
    const framing = invoices[1];
    const voided = await ok('POST', `/invoices/${framing.id}/void`, { reason: 'CREATED_IN_ERROR' });
    assert.equal(voided.status, 'VOID');
    assert.equal((await db.invoice.findUniqueOrThrow({ where: { id: framing.id } })).billingKey, `void:${framing.id}`);
    const view = await scheduleOf(job.id);
    const row = view.installments[1];
    assert.deepEqual([row.state, row.fixed, row.invoice, view.nextInstallmentId], ['NEXT', true, null, row.id]);
    assert.deepEqual((await ok('GET', `/jobs/${job.id}`)).paymentSchedule, { installments: 4, remaining: 1 });
    // Its place is kept even though it can change.
    const omitted = await api('PUT', `/jobs/${job.id}/payment-schedule`, {
      kind: 'PERCENT',
      installments: view.installments
        .filter((item) => item.id !== row.id)
        .map((item) => ({ id: item.id, description: item.description, value: item.value })),
    });
    assert.equal(omitted.status, 409);
    const again = await bill(job.id, row.id);
    assert.notEqual(again.id, framing.id);
    assert.deepEqual(amounts(again), amounts(framing), 'the only installment left bills what the voided invoice did');
    invoices[1] = again;
    const current = await ok('GET', `/jobs/${job.id}`);
    for (const field of fields) assert.equal(sum(invoices, field), current[field], `${field} still adds up`);
  });
});

test('quote deposits, reminders and fixed schedules', async (t) => {
  await t.test('a quote deposit pays the first installments', async () => {
    const quote = await ok('POST', '/quotes', {
      clientId: client.id,
      title: `Deck quote ${key().slice(0, 6)}`,
      lineItems: [{ name: 'Deck', quantity: 1, unitPriceCents: 30000 }],
      deposit: { kind: 'FIXED', value: 20000 },
    });
    await approve(quote.id);
    await ok('POST', `/quotes/${quote.id}/deposits`, {
      amountCents: 20000,
      method: 'BANK_TRANSFER',
      idempotencyKey: key(),
    });
    const converted = await ok('POST', `/quotes/${quote.id}/convert`, {});
    const view = await setSchedule(converted.id, 'PERCENT', percent(['Deposit', 5000], ['Final payment', 5000]));
    const deposit = await bill(converted.id, view.installments[0].id);
    assert.deepEqual([deposit.totalCents, deposit.depositCents, deposit.paidCents], [15000, 15000, 15000]);
    const final = await bill(converted.id, view.installments[1].id);
    assert.deepEqual(
      [final.totalCents, final.depositCents, final.paidCents],
      [15000, 5000, 5000],
      'what is left of the deposit pays the next one',
    );
  });

  await t.test('closing a scheduled job asks for its remaining installments until the last is invoiced', async () => {
    const work = await newJob();
    const view = await setSchedule(work.id, 'PERCENT', percent(['Deposit', 5000], ['Final payment', 5000]));
    await bill(work.id, view.installments[0].id);
    await ok('POST', `/jobs/${work.id}/complete`, {});
    const open = (await reminders(work.id)).items.filter((row) => row.state === 'OPEN');
    assert.equal(open.length, 1, 'the job still needs invoicing');
    assert.equal((await ok('GET', `/jobs/${work.id}`)).invoicing.requiresInvoicing, true);
    const preview = await ok('POST', '/invoicing-reminders/preview-invoice', {
      reminders: [{ id: open[0].id, version: open[0].version }],
    });
    assert.equal(preview.eligible, false);
    assert.match(JSON.stringify(preview.reasons), /ONE_OFF_SCHEDULED/);
    const final = await bill(work.id, view.installments[1].id);
    const resolved = await ok('GET', `/invoicing-reminders/${open[0].id}`);
    assert.deepEqual([resolved.state, resolved.invoiceId], ['INVOICED', final.id]);
    assert.equal((await ok('GET', `/jobs/${work.id}`)).invoicing.requiresInvoicing, false);

    const done = await newJob();
    const plan = await setSchedule(done.id, 'PERCENT', percent(['First half', 5000], ['Second half', 5000]));
    await bill(done.id, plan.installments[0].id);
    const manual = await api('POST', '/invoicing-reminders', {
      jobId: done.id,
      dueDate: today(),
      coverage: 'JOB',
      idempotencyKey: key(),
    });
    assert.equal(manual.status, 201, 'a job with installments left can be reminded');
    const last = await bill(done.id, plan.installments[1].id);
    assert.equal((await ok('GET', `/invoicing-reminders/${manual.data.id}`)).invoiceId, last.id);
    assert.equal(
      (
        await api('POST', '/invoicing-reminders', {
          jobId: done.id,
          dueDate: today(),
          coverage: 'JOB',
          idempotencyKey: key(),
        })
      ).status,
      409,
    );
    await ok('POST', `/jobs/${done.id}/complete`, {});
    assert.equal(
      (await reminders(done.id)).items.filter((row) => row.state === 'OPEN').length,
      0,
      'a fully invoiced schedule needs no reminder',
    );
  });

  await t.test('fixed amounts add up to the job total and the balance follows job changes', async () => {
    const work = await newJob();
    const deposit = 50000;
    const view = await setSchedule(
      work.id,
      'FIXED',
      percent(['Deposit', deposit], ['Balance', work.totalCents - deposit]),
    );
    assert.deepEqual(
      view.installments.map((row) => row.plannedCents),
      [deposit, work.totalCents - deposit],
    );
    const first = await bill(work.id, view.installments[0].id);
    assert.equal(first.totalCents, deposit);
    checkInvoice(first);
    const grown = await ok('PATCH', `/jobs/${work.id}`, {
      lineItems: [...lines(), { name: 'Extra steps', quantity: 1, unitPriceCents: 10000 }],
    });
    assert.equal(
      (await scheduleOf(work.id)).installments[1].plannedCents,
      grown.totalCents - deposit,
      'the final installment absorbs the change',
    );
    const stale = await api('PUT', `/jobs/${work.id}/payment-schedule`, {
      kind: 'FIXED',
      installments: [
        { id: view.installments[0].id, description: 'Deposit', value: deposit },
        { description: 'Balance', value: work.totalCents - deposit },
      ],
    });
    assert.equal(stale.status, 400);
    assert.match(stale.data.message, /not the job total/);
    await setSchedule(work.id, 'FIXED', [
      { id: view.installments[0].id, description: 'Deposit', value: deposit },
      { description: 'Balance', value: grown.totalCents - deposit },
    ]);
    const balance = await bill(work.id, (await scheduleOf(work.id)).installments[1].id);
    checkInvoice(balance);
    for (const field of fields) assert.equal(first[field] + balance[field], grown[field], `${field} adds up`);
  });

  await t.test('an unused schedule can be removed; whole-job invoices and recurring jobs take none', async () => {
    const unused = await newJob();
    await setSchedule(unused.id, 'PERCENT', percent(['A', 5000], ['B', 5000]));
    const removed = await ok('DELETE', `/jobs/${unused.id}/payment-schedule`, {});
    assert.equal(removed.scheduled, false);
    assert.equal((await ok('GET', `/jobs/${unused.id}`)).paymentSchedule, null);
    assert.ok(
      await db.auditLog.findFirst({
        where: { companyId: company.id, entityId: unused.id, action: 'job.payment_schedule_removed' },
      }),
    );
    const whole = await ok('POST', `/jobs/${unused.id}/invoice`, {});
    assert.deepEqual([whole.pricingMode, whole.totalCents], ['DOCUMENT', unused.totalCents]);
    const refused = await api('PUT', `/jobs/${unused.id}/payment-schedule`, {
      kind: 'PERCENT',
      installments: percent(['A', 5000], ['B', 5000]),
    });
    assert.equal(refused.status, 409);
    assert.match(refused.data.message, /whole job/);
    assert.equal((await api('DELETE', `/jobs/${unused.id}/payment-schedule`, {})).status, 404);
    const repeating = await newJob();
    await ok('POST', `/jobs/${repeating.id}/recurrence`, {
      startAt: '2034-08-01T04:30:00Z',
      endAt: '2034-08-01T05:30:00Z',
      frequency: 'WEEKLY',
      occurrences: 3,
      assignedUserIds: [],
    });
    const recurring = await api('PUT', `/jobs/${repeating.id}/payment-schedule`, {
      kind: 'PERCENT',
      installments: percent(['A', 5000], ['B', 5000]),
    });
    assert.equal(recurring.status, 409);
    assert.match(recurring.data.message, /Recurring/);
  });
});
