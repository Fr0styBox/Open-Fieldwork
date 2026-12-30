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
const password = `Future-visit-verification-${randomUUID()}`;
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
    data: { name: `Future visit verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Future visit isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('fv-admin', 'ADMIN'),
    user('fv-office', 'OFFICE'),
    user('fv-field', 'FIELD'),
    user('fv-outsider', 'ADMIN', foreign.id),
    user('fv-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Future visit API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Future visit API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Future visits client ${suffix}`,
    email: `fv-${suffix}@example.invalid`,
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

// The contract in docs/features/visit-scheduling.md.
const key = () => randomUUID();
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
const at = (date, hour, minute = 0) =>
  new Date(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+05:30`).toISOString();
const newJob = () =>
  ok('POST', '/jobs', {
    clientId: client.id,
    title: `Lawn care ${key().slice(0, 6)}`,
    lineItems: [{ name: 'Mowing', quantity: 1, unitPriceCents: 4000 }],
  });
const visitOf = (id) =>
  db.visit.findUniqueOrThrow({
    where: { id },
    include: { assignments: true, lineItems: { orderBy: { position: 'asc' } } },
  });
// Each scenario starts its weekly series on its own weeks so the series never meet on a calendar.
const series = async (base = 7) => {
  const job = await newJob();
  const made = await ok('POST', `/jobs/${job.id}/recurrence`, {
    startAt: at(day(base), 9),
    endAt: at(day(base), 10),
    frequency: 'WEEKLY',
    occurrences: 4,
    assignedUserIds: [users.field.id],
  });
  return { job, visits: made.visits.sort((a, b) => a.startAt.localeCompare(b.startAt)) };
};

test('updating future visits', async (t) => {
  await t.test('a new time of day and team go to later scheduled visits, which keep their dates', async () => {
    const { job, visits } = await series();
    await db.visit.update({ where: { id: visits[2].id }, data: { clientConfirmedAt: new Date() } });
    const edited = await ok(
      'PATCH',
      `/visits/${visits[1].id}`,
      { startAt: at(day(14), 13, 30), endAt: at(day(14), 15), assignedUserIds: [users.office.id], applyToFuture: true },
      officeCookie,
    );
    assert.equal(edited.updatedFuture, 2);
    const [first, second, third, fourth] = await Promise.all(visits.map((visit) => visitOf(visit.id)));
    assert.equal(first.startAt.toISOString(), at(day(7), 9), 'earlier visits stay as they were');
    assert.deepEqual(
      first.assignments.map((row) => row.userId),
      [users.field.id],
    );
    assert.deepEqual(
      [second.startAt.toISOString(), second.endAt.toISOString()],
      [at(day(14), 13, 30), at(day(14), 15)],
    );
    assert.deepEqual(
      [third.startAt.toISOString(), third.endAt.toISOString()],
      [at(day(21), 13, 30), at(day(21), 15)],
      'same time and length on its own date',
    );
    assert.equal(fourth.startAt.toISOString(), at(day(28), 13, 30));
    assert.ok(
      [second, third, fourth].every(
        (visit) => visit.assignments.length === 1 && visit.assignments[0].userId === users.office.id,
      ),
    );
    assert.equal(third.clientConfirmedAt, null, 'a confirmation for the old time is cleared');
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, entityId: fourth.id, action: 'visit.updated' },
    });
    assert.equal(audit.metadata.appliedFrom, visits[1].id);
    const moved = await ok('PATCH', `/visits/${visits[2].id}`, { date: day(22), applyToFuture: true });
    assert.equal(moved.updatedFuture, 1, 'an anytime edit makes later visits anytime');
    assert.deepEqual(
      [(await visitOf(visits[3].id)).anytime, (await visitOf(visits[3].id)).startAt.toISOString()],
      [true, new Date(`${day(28)}T00:00:00+05:30`).toISOString()],
    );
    assert.equal(job.id, (await visitOf(visits[3].id)).jobId);
  });

  await t.test(
    'started, finished and cancelled visits keep their times; a team change alone also applies',
    async () => {
      const { visits } = await series(42);
      await ok('PATCH', `/visits/${visits[2].id}`, { status: 'CANCELLED' });
      const before = await visitOf(visits[2].id);
      const result = await ok('PATCH', `/visits/${visits[0].id}`, {
        assignedUserIds: [users.office.id, users.field.id],
        applyToFuture: true,
      });
      assert.equal(result.updatedFuture, 2, 'the cancelled visit is skipped');
      const cancelled = await visitOf(visits[2].id);
      assert.deepEqual(
        [cancelled.status, cancelled.assignments.length, cancelled.startAt.toISOString()],
        ['CANCELLED', before.assignments.length, before.startAt.toISOString()],
      );
      assert.equal((await visitOf(visits[3].id)).assignments.length, 2);
      assert.equal(
        (await visitOf(visits[3].id)).startAt.toISOString(),
        at(day(63), 9),
        'a team change leaves times alone',
      );
    },
  );

  await t.test('a conflict on a later visit refuses the whole edit, naming its date', async () => {
    const { visits } = await series(77);
    const other = await newJob();
    await ok('POST', `/jobs/${other.id}/visits`, {
      startAt: at(day(91), 16),
      endAt: at(day(91), 17),
      assignedUserIds: [users.field.id],
    });
    const refused = await api('PATCH', `/visits/${visits[0].id}`, {
      startAt: at(day(77), 16),
      endAt: at(day(77), 17),
      applyToFuture: true,
    });
    assert.equal(refused.status, 409);
    assert.match(refused.data.message, new RegExp(`The visit on ${day(91)}`));
    assert.equal((await visitOf(visits[0].id)).startAt.toISOString(), at(day(77), 9), 'nothing changed');
  });

  await t.test('only time and team edits of dated visits apply forward', async () => {
    const { job, visits } = await series(112);
    for (const [body, status] of [
      [{ status: 'IN_PROGRESS', applyToFuture: true }, 400],
      [{ applyToFuture: true }, 400],
      [{ schedule: 'UNSCHEDULED', applyToFuture: true }, 409],
    ])
      assert.equal((await api('PATCH', `/visits/${visits[0].id}`, body)).status, status, JSON.stringify(body));
    const [placeholder] = (
      await ok('POST', `/jobs/${job.id}/visits/batch`, { visits: [{ schedule: 'UNSCHEDULED', assignedUserIds: [] }] })
    ).visits;
    assert.equal(
      (await api('PATCH', `/visits/${placeholder.id}`, { assignedUserIds: [], applyToFuture: true })).status,
      409,
    );
    assert.equal(
      (await api('PATCH', `/visits/${visits[0].id}`, { assignedUserIds: [], applyToFuture: true }, fieldCookie)).status,
      403,
    );
  });

  await t.test('visit prices can go to later visits of a recurring job', async () => {
    const { visits } = await series(147);
    const priced = await ok('PATCH', `/visits/${visits[1].id}/pricing`, {
      lineItems: [
        { name: 'Mowing', quantity: 1, unitPriceCents: 4500 },
        { name: 'Edging', quantity: 1, unitPriceCents: 1500 },
      ],
      applyToFuture: true,
    });
    assert.equal(priced.updatedFuture, 2);
    const [first, , third, fourth] = await Promise.all(visits.map((visit) => visitOf(visit.id)));
    assert.deepEqual(
      first.lineItems.map((line) => line.unitPriceCents),
      [4000],
      'earlier visits keep their prices',
    );
    for (const visit of [third, fourth])
      assert.deepEqual(
        [visit.pricingCustomized, visit.lineItems.map((line) => [line.name, line.unitPriceCents])],
        [
          true,
          [
            ['Mowing', 4500],
            ['Edging', 1500],
          ],
        ],
      );
  });
});
