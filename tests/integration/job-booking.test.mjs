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
const password = `Job-booking-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreign,
  adminCookie,
  officeCookie,
  users,
  products,
  worker;
const delivered = [];
async function api(method, path, body, cookie = adminCookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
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
const weekdayHours = (open, close) => ({
  mon: { open, close },
  tue: { open, close },
  wed: { open, close },
  thu: { open, close },
  fri: { open, close },
  sat: null,
  sun: null,
});

before(async () => {
  company = await db.company.create({
    data: {
      name: `Job booking verification ${suffix}`,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      taxBps: 1800,
      businessHours: weekdayHours('09:00', '17:00'),
    },
  });
  foreign = await db.company.create({ data: { name: `Job booking isolation ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, fieldA, fieldB, outsider] = await Promise.all([
    user('jb-admin', 'ADMIN'),
    user('jb-office', 'OFFICE'),
    user('jb-field-a', 'FIELD'),
    user('jb-field-b', 'FIELD'),
    user('jb-outsider', 'ADMIN', foreign.id),
  ]);
  users = { admin, office, fieldA, fieldB, outsider };
  products = {
    mow: await db.product.create({
      data: {
        companyId: company.id,
        name: 'Lawn mowing',
        description: 'Catalog text',
        unitPriceCents: 4500,
        unitCostCents: 1000,
      },
    }),
    trim: await db.product.create({
      data: { companyId: company.id, name: 'Hedge trim', unitPriceCents: 3000, taxable: false },
    }),
    theirs: await db.product.create({ data: { companyId: foreign.id, name: 'Their mowing', unitPriceCents: 4000 } }),
  };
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
    if (server.exitCode !== null) throw new Error(`Job booking API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Job booking API readiness failed: ${logs}`);
  [adminCookie, officeCookie] = await Promise.all([admin, office].map(login));
  process.env.MAIL_MODE = 'local';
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
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  for (const row of [company, foreign])
    if (row)
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
  await db.$disconnect();
});

// The contract in docs/features/online-booking.md.
const contact = (extra = {}) => ({
  firstName: 'Arjun',
  lastName: 'Menon',
  email: `arjun-${suffix}@example.invalid`,
  phone: '+91 90000 11111',
  address: '8 Synthetic Park',
  city: 'Pune',
  postalCode: '411001',
  ...extra,
});
const submit = (slug, booking, extra = {}, sender = '10.2.0.1') =>
  api(
    'POST',
    `/public/request-forms/${slug}/submissions`,
    { contact: contact(), consent: true, answers: {}, idempotencyKey: randomUUID(), booking, ...extra },
    null,
    { 'X-Forwarded-For': sender },
  );
const deliver = async (type, requestId) => {
  const event = await db.outboxEvent.findFirstOrThrow({
    where: { companyId: company.id, type, payload: { path: ['requestId'], equals: requestId } },
    orderBy: { createdAt: 'desc' },
  });
  assert.equal(await worker.runOnce(new Date(Date.now() + 1000), event.id), true);
  return { event: await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } }), message: delivered.at(-1) };
};
const kolkata = (date, time) => new Date(new Date(`${date}T${time}:00Z`).getTime() - 330 * 60_000).toISOString();

test('direct job booking', async (t) => {
  let form, day, first, mow, trim;
  const booking = (services) => ({
    kind: 'JOB',
    interval: 30,
    earliestDays: 1,
    buffer: 0,
    memberIds: [users.fieldA.id, users.fieldB.id],
    services,
  });
  const mowService = {
    productId: products.mow.id,
    name: 'Lawn mowing',
    description: 'Front and back lawns',
    minutes: 60,
    unitPriceCents: 5000,
    unitCostCents: 1000,
    taxable: true,
    allowQuantity: true,
    minQuantity: 1,
    maxQuantity: 4,
  };
  const trimService = {
    productId: products.trim.id,
    name: 'Hedge trim',
    minutes: 90,
    unitPriceCents: 3000,
    taxable: false,
  };
  const body = (services, extra = {}) => ({
    title: 'Book a service',
    pages: true,
    active: true,
    isDefault: false,
    sections: [],
    booking: booking(services),
    ...extra,
  });

  await t.test(
    'administrators build job booking forms from catalog items, with their own prices, durations and quantities',
    async () => {
      for (const [change, label] of [
        [{ booking: booking([]) }, 'at least one service'],
        [{ booking: booking([{ ...mowService, productId: products.theirs.id }]) }, "another company's catalog item"],
        [{ booking: booking([mowService, mowService]) }, 'a catalog item twice'],
        [{ booking: { ...booking([mowService]), approval: true } }, 'approval is for assessment forms'],
        [{ booking: { ...booking([mowService]), minutes: 60 } }, 'durations come from the services'],
      ])
        assert.equal((await api('POST', '/request-forms', body([mowService], change))).status, 400, label);
      form = await ok('POST', '/request-forms', body([mowService, trimService]));
      assert.deepEqual(
        [
          form.booking.kind,
          form.booking.approval,
          form.booking.minutes,
          form.booking.services.map((row) => [
            row.name,
            row.productId,
            row.minutes,
            row.unitPriceCents,
            row.allowQuantity,
            row.minQuantity,
            row.maxQuantity,
          ]),
        ],
        [
          'JOB',
          undefined,
          undefined,
          [
            ['Lawn mowing', products.mow.id, 60, 5000, true, 1, 4],
            ['Hedge trim', products.trim.id, 90, 3000, false, 1, 1],
          ],
        ],
      );
      [mow, trim] = form.booking.services;
      // Saving the form again with the services it returned (without their ids) keeps them, in order.
      const again = await ok(
        'PATCH',
        `/request-forms/${form.id}`,
        body(form.booking.services.map(({ id: _id, ...service }) => service)),
      );
      assert.deepEqual(
        again.booking.services.map((row) => [row.name, row.unitPriceCents]),
        [
          ['Lawn mowing', 5000],
          ['Hedge trim', 3000],
        ],
      );
      [mow, trim] = again.booking.services;
    },
  );

  await t.test(
    'the public form shows each service with its description, price and duration, and offers times for the chosen length',
    async () => {
      const shown = await ok('GET', `/public/request-forms/${form.slug}`, undefined, null);
      assert.deepEqual(
        [shown.booking.kind, shown.booking.available, shown.booking.currency, shown.booking.approval],
        ['JOB', true, 'INR', false],
      );
      assert.deepEqual(
        shown.booking.services.map((row) => Object.keys(row).sort()),
        Array(2).fill([
          'allowQuantity',
          'description',
          'id',
          'maxQuantity',
          'minQuantity',
          'minutes',
          'name',
          'unitPriceCents',
        ]),
        'costs, tax flags and catalog links stay private',
      );
      assert.equal(
        (await api('GET', `/public/request-forms/${form.slug}/availability`, undefined, null)).status,
        400,
        'a job form needs the length',
      );
      const week = await ok(
        'GET',
        `/public/request-forms/${form.slug}/availability?days=7&minutes=210`,
        undefined,
        null,
      );
      day = week.days.find((row) => row.times.length).date;
      assert.deepEqual(
        week.days.find((row) => row.date === day).times,
        ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '13:00', '13:30'],
        'three and a half hours must end by 17:00',
      );
    },
  );

  await t.test('a booking converts the request into a priced one-off job with a visit, confirmed at once', async () => {
    for (const [services, problem] of [
      [[], 'Choose at least one service'],
      [[{ id: mow.id, quantity: 5 }], 'Book 1–4 of Lawn mowing'],
      [[{ id: trim.id, quantity: 2 }], 'Hedge trim is booked one at a time'],
      [[{ id: 'missing', quantity: 1 }], 'That service is no longer offered'],
    ]) {
      const refused = await submit(form.slug, { date: day, time: '09:00', services });
      assert.deepEqual([refused.status, refused.data.booking], [400, problem]);
    }
    const key = randomUUID();
    const booked = await submit(
      form.slug,
      {
        date: day,
        time: '09:00',
        services: [
          { id: trim.id, quantity: 1 },
          { id: mow.id, quantity: 2 },
        ],
      },
      { idempotencyKey: key },
    );
    assert.equal(booked.status, 201, JSON.stringify(booked.data));
    assert.deepEqual([booked.data.title, booked.data.booking.pending], ["You're booked", false]);
    const request = await db.serviceRequest.findFirstOrThrow({ where: { companyId: company.id, submissionKey: key } });
    assert.deepEqual(
      [request.status, request.approvalPending, !!request.bookedAt, !!request.convertedJobId],
      ['CONVERTED', false, true, true],
    );
    const job = await db.job.findUniqueOrThrow({
      where: { id: request.convertedJobId },
      include: {
        lineItems: { orderBy: { position: 'asc' } },
        visits: { include: { assignments: true, lineItems: true } },
        invoicingPlan: true,
      },
    });
    first = { request, job };
    assert.deepEqual(
      [job.title, job.description, job.status, !!job.bookedAt, job.propertyId === request.propertyId],
      ['Lawn mowing, Hedge trim', 'Booked online through "Book a service".', 'ACTIVE', true, true],
    );
    assert.deepEqual(
      job.lineItems.map((line) => [
        line.name,
        Number(line.quantity),
        line.unitPriceCents,
        line.unitCostCents,
        line.taxable,
        line.totalCents,
      ]),
      [
        ['Lawn mowing', 2, 5000, 1000, true, 10000],
        ['Hedge trim', 1, 3000, 0, false, 3000],
      ],
      "the form's prices in the form's order",
    );
    assert.deepEqual(
      [job.subtotalCents, job.taxBps, job.taxCents, job.totalCents],
      [13000, 1800, 1800, 14800],
      'the company rate on the taxable line only',
    );
    assert.equal(job.visits.length, 1);
    const [visit] = job.visits;
    assert.deepEqual(
      [
        visit.startAt.toISOString(),
        visit.endAt.toISOString(),
        visit.anytime,
        visit.status,
        visit.assignments.map((row) => row.userId),
        visit.lineItems.length,
      ],
      [
        kolkata(day, '09:00'),
        new Date(new Date(kolkata(day, '09:00')).getTime() + 210 * 60_000).toISOString(),
        false,
        'SCHEDULED',
        [users.fieldA.id],
        2,
      ],
    );
    assert.equal(job.invoicingPlan?.mode, 'ON_CLOSE', 'the usual invoicing default');
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'request.booked_online', entityId: request.id },
    });
    assert.deepEqual([audit.actorId, audit.metadata.kind, audit.metadata.jobNumber], [null, 'JOB', job.number]);
    assert.ok(
      (await ok('GET', `/jobs/${job.id}`, undefined, officeCookie)).bookedAt,
      'staff see the job was booked online',
    );
    const visits = await ok(
      'GET',
      `/visits?from=${day}T00:00:00.000Z&to=${day}T23:59:59.000Z`,
      undefined,
      officeCookie,
    );
    assert.ok(visits.find((row) => row.id === visit.id)?.job.bookedAt, 'and so do schedule cards');
    const repeat = await submit(
      form.slug,
      { date: day, time: '09:00', services: [{ id: mow.id, quantity: 1 }] },
      { idempotencyKey: key },
    );
    assert.deepEqual(
      [
        repeat.status,
        repeat.data.booking.pending,
        await db.job.count({ where: { companyId: company.id, bookedAt: { not: null } } }),
      ],
      [201, false, 1],
      'a repeated submission is the same booking',
    );
    const confirmation = await deliver('request.booking_confirmed', request.id);
    assert.deepEqual(
      [confirmation.message.to, confirmation.message.subject],
      [[`arjun-${suffix}@example.invalid`], `Your appointment with ${company.name} is booked`],
    );
    assert.ok(
      confirmation.message.text.includes('has booked Lawn mowing × 2, Hedge trim for ') &&
        confirmation.message.text.includes(
          'at 09:00 (Asia/Kolkata) at 8 Synthetic Park, Pune. jb-field-a will visit.',
        ) &&
        confirmation.message.text.includes('Estimated total: INR 148.00.'),
      confirmation.message.text,
    );
    const office = await deliver('request.form_submitted', request.id);
    assert.match(office.message.subject, /^New booking from Arjun Menon: /);
    assert.ok(
      office.message.text.includes(`Job #${job.number} booked for `) &&
        office.message.text.includes('with jb-field-a: Lawn mowing × 2, Hedge trim.') &&
        office.message.text.includes('Total INR 148.00.'),
      office.message.text,
    );
  });

  await t.test('booked jobs block both kinds of booking for their member; a taken time is refused', async () => {
    const hour = await ok(
      'GET',
      `/public/request-forms/${form.slug}/availability?from=${day}&days=1&minutes=60`,
      undefined,
      null,
    );
    assert.equal(hour.days[0].times[0], '09:00', 'jb-field-b is still free at 09:00');
    const second = await submit(
      form.slug,
      { date: day, time: '09:00', services: [{ id: mow.id, quantity: 1 }] },
      { contact: contact({ email: `second-${suffix}@example.invalid` }) },
      '10.2.0.2',
    );
    assert.equal(second.status, 201, JSON.stringify(second.data));
    const job = await db.job.findFirstOrThrow({
      where: { companyId: company.id, client: { email: `second-${suffix}@example.invalid` } },
      include: { visits: { include: { assignments: true } } },
    });
    assert.deepEqual(
      job.visits[0].assignments.map((row) => row.userId),
      [users.fieldB.id],
      'the member with fewer booked minutes',
    );
    const before = await db.serviceRequest.count({ where: { companyId: company.id } });
    const taken = await submit(
      form.slug,
      { date: day, time: '09:00', services: [{ id: mow.id, quantity: 1 }] },
      { contact: contact({ email: `third-${suffix}@example.invalid` }) },
      '10.2.0.3',
    );
    assert.deepEqual([taken.status, taken.data.code], [409, 'SLOT_TAKEN']);
    assert.equal(
      await db.serviceRequest.count({ where: { companyId: company.id } }),
      before,
      'nothing is created for a taken time',
    );
    const assessments = await ok('POST', '/request-forms', {
      title: 'Book an assessment',
      pages: true,
      active: true,
      isDefault: false,
      sections: [],
      booking: {
        kind: 'ASSESSMENT',
        minutes: 60,
        interval: 30,
        earliestDays: 1,
        buffer: 0,
        approval: false,
        memberIds: [users.fieldA.id, users.fieldB.id],
      },
    });
    const times = (
      await ok('GET', `/public/request-forms/${assessments.slug}/availability?from=${day}&days=1`, undefined, null)
    ).days[0].times;
    assert.deepEqual(times.slice(0, 2), ['10:00', '10:30'], 'assessment bookings see the booked visits too');
    assert.equal(
      (
        await submit(
          assessments.slug,
          { date: day, time: '10:00', services: [{ id: mow.id, quantity: 1 }] },
          { contact: contact({ email: `fourth-${suffix}@example.invalid` }) },
          '10.2.0.4',
        )
      ).data.booking,
      'This form books an assessment, not services',
    );
    // A cancelled visit frees its time and its queued confirmation is not sent.
    const visit = job.visits[0];
    await ok('PATCH', `/visits/${visit.id}`, { status: 'CANCELLED' });
    const request = await db.serviceRequest.findFirstOrThrow({ where: { convertedJobId: job.id } });
    const { event } = await deliver('request.booking_confirmed', request.id);
    assert.deepEqual([event.status, event.lastError], ['NEEDS_CONFIGURATION', 'BOOKING_NOT_CONFIRMED']);
    assert.equal(
      (
        await ok(
          'GET',
          `/public/request-forms/${form.slug}/availability?from=${day}&days=1&minutes=60`,
          undefined,
          null,
        )
      ).days[0].times[0],
      '09:00',
    );
  });

  await t.test(
    'deleting a catalog item keeps its bookable copy; deleting the form keeps the jobs it booked',
    async () => {
      await ok('DELETE', `/products/${products.mow.id}`, {});
      const kept = await ok('GET', `/request-forms/${form.id}`);
      assert.deepEqual(
        kept.booking.services.map((row) => [row.name, row.productId, row.unitPriceCents]),
        [
          ['Lawn mowing', null, 5000],
          ['Hedge trim', products.trim.id, 3000],
        ],
      );
      await ok('DELETE', `/request-forms/${form.id}`, {});
      assert.equal(await db.requestFormService.count({ where: { formId: form.id } }), 0);
      const job = await db.job.findUniqueOrThrow({ where: { id: first.job.id } });
      assert.deepEqual([job.status, !!job.bookedAt, job.totalCents], ['ACTIVE', true, 14800]);
      assert.equal((await api('GET', `/request-forms/${form.id}`, undefined, adminCookie)).status, 404);
    },
  );
});
