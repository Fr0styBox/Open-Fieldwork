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
const password = `Visit-move-verification-${randomUUID()}`;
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
    data: { name: `Visit move verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Visit move isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('vm-admin', 'ADMIN'),
    user('vm-office', 'OFFICE'),
    user('vm-field', 'FIELD'),
    user('vm-outsider', 'ADMIN', foreign.id),
    user('vm-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Visit move API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Visit move API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', { name: `Visit move client ${suffix}`, email: `vm-${suffix}@example.invalid` });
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
// 10:00–11:30 in Kolkata (UTC+05:30) on a local date.
const timed = (date, hour = 10, assignedUserIds = [users.field.id]) => ({
  startAt: new Date(`${date}T${String(hour).padStart(2, '0')}:00:00+05:30`).toISOString(),
  endAt: new Date(`${date}T${String(hour + 1).padStart(2, '0')}:30:00+05:30`).toISOString(),
  assignedUserIds,
});
const newJob = () =>
  ok('POST', '/jobs', {
    clientId: client.id,
    title: `Fence project ${key().slice(0, 6)}`,
    lineItems: [{ name: 'Fence', quantity: 1, unitPriceCents: 50000 }],
  });
const addVisits = async (jobId, visits) => (await ok('POST', `/jobs/${jobId}/visits/batch`, { visits })).visits;
const move = (jobId, moves, cookie) => api('POST', `/jobs/${jobId}/visits/move`, { moves }, cookie);
const visitOf = (id) => db.visit.findUniqueOrThrow({ where: { id }, include: { assignments: true } });

test('moving several visits of a one-off job', async (t) => {
  let job, visits;
  await t.test('selected visits move to new dates and keep their time, length, team and kind', async () => {
    job = await newJob();
    visits = await addVisits(job.id, [
      timed(day(10)),
      timed(day(11)),
      { date: day(12), assignedUserIds: [users.field.id] },
      timed(day(14), 14),
    ]);
    await db.visit.update({ where: { id: visits[0].id }, data: { clientConfirmedAt: new Date() } });
    const result = await move(
      job.id,
      [
        { visitId: visits[0].id, date: day(13) },
        { visitId: visits[1].id, date: day(14) },
        { visitId: visits[2].id, date: day(15) },
      ],
      officeCookie,
    );
    assert.equal(result.status, 201, JSON.stringify(result.data));
    assert.equal(result.data.moved, 3);
    const [first, second, anytime, untouched] = await Promise.all(visits.map((visit) => visitOf(visit.id)));
    assert.deepEqual(
      [first.startAt.toISOString(), first.endAt.toISOString()],
      [timed(day(13)).startAt, timed(day(13)).endAt],
      'same local time and length',
    );
    assert.equal(second.startAt.toISOString(), timed(day(14)).startAt);
    assert.deepEqual(
      [anytime.anytime, anytime.startAt.toISOString(), anytime.endAt.toISOString()],
      [true, new Date(`${day(15)}T00:00:00+05:30`).toISOString(), new Date(`${day(16)}T00:00:00+05:30`).toISOString()],
      'an anytime visit stays the whole day',
    );
    assert.equal(untouched.startAt.toISOString(), timed(day(14), 14).startAt, 'unselected visits stay');
    assert.deepEqual(
      first.assignments.map((row) => row.userId),
      [users.field.id],
    );
    assert.equal(first.clientConfirmedAt, null, 'a confirmation for the old time is cleared');
    const audits = await db.auditLog.findMany({
      where: { companyId: company.id, entityId: first.id, action: 'visit.updated' },
    });
    assert.ok(audits.some((row) => row.metadata.movedWithJob && row.metadata.clientConfirmationCleared));
    const jobAudit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, entityId: job.id, action: 'job.visits_moved' },
    });
    assert.deepEqual(
      jobAudit.metadata.visits.map((row) => [row.from, row.to]),
      [
        [day(10), day(13)],
        [day(11), day(14)],
        [day(12), day(15)],
      ],
    );
    assert.equal(
      (await move(job.id, [{ visitId: visits[0].id, date: day(13) }])).data.moved,
      0,
      'the same date changes nothing',
    );
  });

  await t.test('two visits can swap dates; overlaps with other work or each other are refused', async () => {
    const swap = await move(job.id, [
      { visitId: visits[0].id, date: day(14) },
      { visitId: visits[1].id, date: day(13) },
    ]);
    assert.equal(swap.status, 201, JSON.stringify(swap.data));
    assert.equal((await visitOf(visits[0].id)).startAt.toISOString(), timed(day(14)).startAt);
    const other = await newJob();
    const [busy] = await addVisits(other.id, [timed(day(20))]);
    const blocked = await move(job.id, [{ visitId: visits[0].id, date: day(20) }]);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.data.conflictingVisitId, busy.id);
    const together = await move(job.id, [
      { visitId: visits[0].id, date: day(21) },
      { visitId: visits[1].id, date: day(21) },
    ]);
    assert.equal(together.status, 409);
    assert.match(together.data.message, /would overlap/);
    assert.equal(
      (await visitOf(visits[0].id)).startAt.toISOString(),
      timed(day(14)).startAt,
      'a refused move changes nothing',
    );
  });

  await t.test('only scheduled visits of active one-off jobs move, to today or later', async () => {
    const [done, later] = await addVisits(job.id, [timed(day(0), 8), timed(day(30))]);
    await ok('PATCH', `/visits/${done.id}`, { status: 'COMPLETED' });
    const [unscheduled] = await addVisits(job.id, [{ schedule: 'UNSCHEDULED' }]);
    const cases = [
      [[{ visitId: later.id, date: day(-1) }], 400, /today or a later day/],
      [[{ visitId: done.id, date: day(31) }], 409, /Only scheduled visits/],
      [[{ visitId: unscheduled.id, date: day(31) }], 409, /unscheduled/],
      [
        [
          { visitId: later.id, date: day(31) },
          { visitId: later.id, date: day(32) },
        ],
        400,
        /once/,
      ],
      [[{ visitId: later.id, date: '2026-02-30' }], 400],
    ];
    for (const [moves, status, message] of cases) {
      const result = await move(job.id, moves);
      assert.equal(result.status, status, JSON.stringify(moves));
      if (message) assert.match(result.data.message, message);
    }
    const otherJob = await newJob();
    assert.equal(
      (await move(otherJob.id, [{ visitId: later.id, date: day(31) }])).status,
      404,
      'visits of another job',
    );
    assert.equal((await move(job.id, [{ visitId: later.id, date: day(0) }])).status, 201, 'today is allowed');
    const repeating = await newJob();
    const series = await ok('POST', `/jobs/${repeating.id}/recurrence`, {
      startAt: `${day(40)}T04:30:00Z`,
      endAt: `${day(40)}T05:30:00Z`,
      frequency: 'WEEKLY',
      occurrences: 2,
      assignedUserIds: [],
    });
    const recurring = await move(repeating.id, [{ visitId: series.visits[0].id, date: day(41) }]);
    assert.equal(recurring.status, 409);
    assert.match(recurring.data.message, /one-off/);
  });

  await t.test('access: schedule editors of the company only', async () => {
    const body = [{ visitId: visits[3].id, date: day(25) }];
    for (const [cookie, status] of [
      [fieldCookie, 403],
      [null, 401],
      [foreignCookie, 404],
    ])
      assert.equal((await move(job.id, body, cookie)).status, status);
    assert.equal((await visitOf(visits[3].id)).startAt.toISOString(), timed(day(14), 14).startAt);
  });
});
