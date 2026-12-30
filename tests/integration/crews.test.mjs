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
const password = `Crew-verification-${randomUUID()}`;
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
    data: { name: `Crew verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Crew isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('cr-admin', 'ADMIN'),
    user('cr-office', 'OFFICE'),
    user('cr-field', 'FIELD'),
    user('cr-outsider', 'ADMIN', foreign.id),
    user('cr-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Crew API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Crew API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', { name: `Crew client ${suffix}`, email: `cr-${suffix}@example.invalid` });
  const extra = (name, role = 'FIELD') =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  crewUsers = await Promise.all(['cr-ana', 'cr-ben', 'cr-cai', 'cr-dev'].map((name) => extra(name)));
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

// The contract in docs/features/crews.md.
let crewUsers;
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
const ids = (rows) => rows.map((row) => row.id);

test('crews', async (t) => {
  let crew;
  await t.test('a crew has a unique name and active members of the company, each in one crew', async () => {
    const [ana, ben, cai] = crewUsers;
    crew = await ok('POST', '/crews', { name: 'North crew', memberIds: [ana.id, ben.id] }, officeCookie);
    assert.deepEqual([crew.name, ids(crew.members).sort()], ['North crew', [ana.id, ben.id].sort()]);
    for (const [body, status, message] of [
      [{ name: 'north CREW', memberIds: [] }, 409, /already exists/],
      [{ name: ' ', memberIds: [] }, 400],
      [{ name: 'South crew', memberIds: [ana.id] }, 409, /already in North crew/],
      [{ name: 'South crew', memberIds: [cai.id, cai.id] }, 400, /once/],
      [{ name: 'South crew', memberIds: [users.outsider.id] }, 400, /not found/],
      [{ name: 'South crew', memberIds: [users.departed.id] }, 400, /deactivated/],
    ]) {
      const result = await api('POST', '/crews', body);
      assert.equal(result.status, status, JSON.stringify(body));
      if (message) assert.match(result.data.message, message);
    }
    for (const [cookie, status] of [
      [fieldCookie, 403],
      [null, 401],
    ])
      assert.equal((await api('POST', '/crews', { name: 'X', memberIds: [] }, cookie)).status, status);
    const south = await ok('POST', '/crews', {
      name: 'South crew',
      memberIds: [ana.id, cai.id],
      moveFromOtherCrews: true,
    });
    assert.deepEqual(ids(south.members).sort(), [ana.id, cai.id].sort(), 'moving a member is explicit');
    const list = await ok('GET', '/crews');
    assert.deepEqual(
      list.map((row) => [row.name, row.members.length]),
      [
        ['North crew', 1],
        ['South crew', 2],
      ],
    );
    assert.deepEqual(await ok('GET', '/crews', undefined, foreignCookie), [], 'crews belong to their company');
    assert.ok(
      await db.auditLog.findFirst({ where: { companyId: company.id, entityId: crew.id, action: 'crew.created' } }),
    );
  });

  await t.test('assigning a crew schedules its members; later changes leave scheduled visits alone', async () => {
    const [ana, ben, cai, devi] = crewUsers;
    crew = await ok('PATCH', `/crews/${crew.id}`, { name: 'North crew', memberIds: [ben.id, devi.id] });
    const renamed = await ok('PATCH', `/crews/${crew.id}`, { name: 'North team' });
    assert.deepEqual(
      [renamed.name, ids(renamed.members).sort()],
      ['North team', [ben.id, devi.id].sort()],
      'a rename keeps the members',
    );
    crew = await ok('PATCH', `/crews/${crew.id}`, { name: 'North crew' });
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      title: `Crew job ${key().slice(0, 6)}`,
      lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 1000 }],
    });
    const visit = await ok('POST', `/jobs/${job.id}/visits`, {
      startAt: `${day(9)}T04:30:00Z`,
      endAt: `${day(9)}T05:30:00Z`,
      assignedUserIds: [],
      crewIds: [crew.id],
    });
    assert.deepEqual(visit.assignments.map((row) => row.userId).sort(), [ben.id, devi.id].sort());
    const both = await ok('POST', `/jobs/${job.id}/visits`, {
      startAt: `${day(10)}T04:30:00Z`,
      endAt: `${day(10)}T05:30:00Z`,
      assignedUserIds: [ben.id],
      crewIds: [crew.id],
    });
    assert.equal(both.assignments.length, 2, 'people chosen directly and through the crew are assigned once');
    await ok('PATCH', `/crews/${crew.id}`, {
      name: 'North crew',
      memberIds: [ben.id, cai.id],
      moveFromOtherCrews: true,
    });
    assert.deepEqual(
      (await db.visitAssignment.findMany({ where: { visitId: visit.id } })).map((row) => row.userId).sort(),
      [ben.id, devi.id].sort(),
      'existing visits keep their team',
    );
    const edited = await ok('PATCH', `/visits/${visit.id}`, { assignedUserIds: [ana.id], crewIds: [crew.id] });
    assert.deepEqual(
      edited.assignments.map((row) => row.userId).sort(),
      [ana.id, ben.id, cai.id].sort(),
      'editing a visit can add a crew',
    );
    assert.equal(
      (
        await api('POST', `/jobs/${job.id}/visits`, {
          startAt: `${day(11)}T04:30:00Z`,
          endAt: `${day(11)}T05:30:00Z`,
          assignedUserIds: [],
          crewIds: [randomUUID()],
        })
      ).status,
      400,
    );
    const series = await ok(
      'POST',
      `/jobs/${(await ok('POST', '/jobs', { clientId: client.id, title: 'Crew repeat', lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 1000 }] })).id}/recurrence`,
      {
        startAt: `${day(30)}T04:30:00Z`,
        endAt: `${day(30)}T05:30:00Z`,
        frequency: 'WEEKLY',
        occurrences: 2,
        assignedUserIds: [],
        crewIds: [crew.id],
      },
    );
    assert.ok(
      series.visits.every((row) => row.assignments.length === 2),
      'recurring visits take the crew too',
    );
  });

  await t.test('the schedule filters by crew: work assigned to any current member', async () => {
    const [ana, ben, cai] = crewUsers;
    const from = new Date(`${day(8)}T00:00:00+05:30`).toISOString(),
      to = new Date(`${day(12)}T00:00:00+05:30`).toISOString();
    const north = await ok(
      'GET',
      `/visits?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&crewId=${crew.id}`,
    );
    assert.ok(
      north.length >= 2 && north.every((row) => row.assignments.some((a) => [ben.id, cai.id].includes(a.userId))),
      JSON.stringify(north.map((row) => row.assignments.map((a) => a.userId))),
    );
    const south = (await ok('GET', '/crews')).find((row) => row.name === 'South crew');
    const southVisits = await ok(
      'GET',
      `/visits?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&crewId=${south.id}`,
    );
    assert.ok(southVisits.every((row) => row.assignments.some((a) => a.userId === ana.id)));
    assert.equal(
      (await api('GET', `/visits?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&crewId=${randomUUID()}`))
        .status,
      404,
    );
  });

  await t.test('deleting a crew removes only the crew', async () => {
    const before = await db.visitAssignment.count({ where: { userId: { in: ids(crewUsers) } } });
    assert.deepEqual(await ok('DELETE', `/crews/${crew.id}`, {}), { deleted: true });
    assert.equal(
      await db.visitAssignment.count({ where: { userId: { in: ids(crewUsers) } } }),
      before,
      'assignments stay',
    );
    assert.equal(await db.crewMember.count({ where: { crewId: crew.id } }), 0);
    assert.equal((await api('DELETE', `/crews/${crew.id}`, {})).status, 404);
    assert.equal((await api('DELETE', `/crews/${(await ok('GET', '/crews'))[0].id}`, {}, foreignCookie)).status, 404);
  });
});
