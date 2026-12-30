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
const password = `Pipeline-moves-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreign,
  adminCookie,
  officeCookie,
  fieldCookie,
  crewCookie,
  foreignCookie,
  users,
  client,
  other;
async function api(method, path, body, cookie = adminCookie) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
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

before(async () => {
  company = await db.company.create({
    data: { name: `Pipeline moves verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreign = await db.company.create({ data: { name: `Pipeline moves isolation ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, crew, outsider] = await Promise.all([
    user('pm-admin', 'ADMIN'),
    user('pm-office', 'OFFICE'),
    user('pm-field', 'FIELD'),
    user('pm-crew', 'OFFICE'),
    user('pm-outsider', 'ADMIN', foreign.id),
  ]);
  users = { admin, office, field, crew, outsider, otherField: await user('pm-other-field', 'FIELD') };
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
    if (server.exitCode !== null) throw new Error(`Pipeline moves API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Pipeline moves API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, crewCookie, foreignCookie] = await Promise.all(
    [admin, office, field, crew, outsider].map(login),
  );
  users.otherFieldCookie = await login(users.otherField);
  await ok('PUT', `/users/${crew.id}/permissions`, { preset: 'CREW_LEAD' });
  client = await ok('POST', '/clients', { name: `Cedar Homes ${suffix}`, email: `pm-${suffix}@example.invalid` });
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

// follow-ups: docs/features/sales-pipeline.md.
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
const at = (date, clock) => new Date(`${date}T${clock}:00+05:30`).toISOString();
const where = async (id) => {
  for (const stage of (await ok('GET', '/pipeline', undefined, officeCookie)).stages) {
    const card = stage.items.find((item) => item.id === id);
    if (card) return { stage: stage.key, card };
  }
  return null;
};

test('pipeline moves and tasks on the schedule', async (t) => {
  let request,
    quote,
    tasks = {};
  await t.test('each stage action the board starts moves the card forward; cards carry what moves need', async () => {
    request = await ok('POST', '/requests', { clientId: client.id, title: `Deck refresh ${suffix}` });
    let found = await where(request.id);
    assert.deepEqual(
      [found.stage, found.card.stage, found.card.assessmentId, found.card.approvalPending],
      ['NEW_REQUEST', 'NEW_REQUEST', null, false],
    );
    tasks.carried = await ok(
      'POST',
      `/pipeline/requests/${request.id}/tasks`,
      { title: 'Confirm measurements', ownerId: users.field.id, dueOn: day(2) },
      officeCookie,
    );
    // Assessment unscheduled: add an assessment without a date.
    const assessment = await ok(
      'POST',
      `/requests/${request.id}/assessment`,
      { schedule: 'UNSCHEDULED', assignedUserIds: [] },
      officeCookie,
    );
    found = await where(request.id);
    assert.deepEqual([found.stage, found.card.assessmentId], ['ASSESSMENT_UNSCHEDULED', assessment.id]);
    // Assessment scheduled: give it a time.
    await ok(
      'PATCH',
      `/assessments/${assessment.id}`,
      { schedule: 'TIMED', startAt: at(day(-1), '10:00'), endAt: at(day(-1), '11:00') },
      officeCookie,
    );
    assert.equal((await where(request.id)).stage, 'ASSESSMENT_SCHEDULED');
    // Assessment completed.
    await ok('PATCH', `/assessments/${assessment.id}`, { status: 'COMPLETED' }, officeCookie);
    assert.equal((await where(request.id)).stage, 'ASSESSMENT_COMPLETED');
    // Draft quote: the request becomes a quote, which carries the opportunity and its task.
    const converted = await ok('POST', `/requests/${request.id}/convert`, { target: 'quote' }, officeCookie);
    quote = converted.quote ?? converted;
    found = await where(quote.id);
    assert.deepEqual(
      [found.stage, found.card.kind, found.card.openTasks, found.card.assessmentId],
      ['DRAFT_QUOTE', 'quote', 1, null],
    );
    assert.equal(await where(request.id), null, 'the request card is gone');
    // Awaiting response (a quote needs line items before it is sent), then changes requested.
    assert.equal(
      (await api('POST', `/quotes/${quote.id}/transition`, { action: 'send' }, officeCookie)).data.message,
      'Add line items before sending',
    );
    await ok(
      'PATCH',
      `/quotes/${quote.id}`,
      {
        clientId: client.id,
        title: quote.title,
        lineItems: [{ name: 'Deck boards', quantity: 1, unitPriceCents: 90000 }],
      },
      officeCookie,
    );
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' }, officeCookie);
    assert.equal((await where(quote.id)).stage, 'AWAITING_RESPONSE');
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'request_changes' }, officeCookie);
    assert.equal((await where(quote.id)).stage, 'CHANGES_REQUESTED');
  });

  await t.test(
    'dated tasks show on the schedule: everyone’s with pipeline access, otherwise the owner’s own',
    async () => {
      const other = await ok('POST', '/requests', { clientId: client.id, title: `Fence quote ${suffix}` });
      tasks.adminOwned = await ok(
        'POST',
        `/pipeline/requests/${other.id}/tasks`,
        { title: 'Call back', ownerId: users.admin.id, dueOn: day(1) },
        officeCookie,
      );
      tasks.otherField = await ok(
        'POST',
        `/pipeline/requests/${other.id}/tasks`,
        { title: 'Photo of fence', ownerId: users.otherField.id, dueOn: day(3) },
        officeCookie,
      );
      tasks.undated = await ok(
        'POST',
        `/pipeline/requests/${other.id}/tasks`,
        { title: 'Someday', ownerId: users.field.id },
        officeCookie,
      );
      tasks.later = await ok(
        'POST',
        `/pipeline/requests/${other.id}/tasks`,
        { title: 'Next month', ownerId: users.field.id, dueOn: day(40) },
        officeCookie,
      );
      const range = `from=${day(0)}&to=${day(6)}`;
      const titles = (rows) => rows.map((row) => row.title).sort();
      const office = await ok('GET', `/opportunity-tasks?${range}`, undefined, officeCookie);
      assert.deepEqual(
        titles(office),
        ['Call back', 'Confirm measurements', 'Photo of fence'],
        'dated tasks in the range, not undated or later ones',
      );
      const carried = office.find((row) => row.title === 'Confirm measurements');
      assert.deepEqual(
        [
          carried.dueOn,
          carried.owner.name,
          carried.opportunity.kind,
          carried.opportunity.id,
          carried.opportunity.client.name,
        ],
        [day(2), 'pm-field', 'quote', quote.id, `Cedar Homes ${suffix}`],
        "a converted request's task belongs to the quote",
      );
      assert.deepEqual(
        titles(await ok('GET', `/opportunity-tasks?${range}`, undefined, fieldCookie)),
        ['Confirm measurements'],
        'field users see their own',
      );
      assert.deepEqual(
        titles(await ok('GET', `/opportunity-tasks?${range}`, undefined, crewCookie)),
        [],
        'without pipeline access only owned tasks (a crew lead owns none)',
      );
      assert.deepEqual(
        titles(await ok('GET', `/opportunity-tasks?${range}`, undefined, foreignCookie)),
        [],
        'another company sees none',
      );
      const crew = await ok('POST', '/crews', { name: `Field crew ${suffix}`, memberIds: [users.otherField.id] });
      assert.deepEqual(
        titles(await ok('GET', `/opportunity-tasks?${range}&crewId=${crew.id}`, undefined, officeCookie)),
        ['Photo of fence'],
        "a crew filter keeps its members' tasks",
      );
      assert.equal(
        (await api('GET', `/opportunity-tasks?${range}&crewId=missing-crew`, undefined, officeCookie)).status,
        404,
      );
      for (const query of [
        '',
        `from=${day(3)}&to=${day(1)}`,
        `from=${day(0)}&to=${day(70)}`,
        `from=2026-02-30&to=${day(1)}`,
      ])
        assert.equal(
          (await api('GET', `/opportunity-tasks?${query}`, undefined, officeCookie)).status,
          400,
          query || 'no range',
        );
      assert.ok(!JSON.stringify(office).includes('Cents'), 'no money in tasks');
    },
  );

  await t.test(
    'owners complete their own tasks from the schedule; others cannot; closed opportunities and limits hold',
    async () => {
      const done = await ok('PATCH', `/opportunity-tasks/${tasks.carried.id}`, { completed: true }, fieldCookie);
      assert.ok(done.completedAt);
      const audit = await db.auditLog.findFirst({
        where: { companyId: company.id, entityId: tasks.carried.id, action: 'opportunity_task.completed' },
      });
      assert.equal(audit.metadata.from, 'schedule');
      assert.equal(
        (await api('PATCH', `/opportunity-tasks/${tasks.otherField.id}`, { completed: true }, fieldCookie)).status,
        404,
        'not the owner',
      );
      assert.equal(
        (await api('PATCH', `/opportunity-tasks/${tasks.carried.id}`, { completed: true }, foreignCookie)).status,
        404,
      );
      assert.equal(
        (
          await api(
            'PATCH',
            `/opportunity-tasks/${tasks.carried.id}`,
            { completed: true, title: 'Renamed' },
            fieldCookie,
          )
        ).status,
        400,
        'owners only complete or reopen',
      );
      const reopened = await ok('PATCH', `/opportunity-tasks/${tasks.carried.id}`, { completed: false }, officeCookie);
      assert.equal(reopened.completedAt, null, 'pipeline users may reopen any task');
      assert.equal(
        (await ok('PATCH', `/opportunity-tasks/${tasks.carried.id}`, { completed: false }, officeCookie)).completedAt,
        null,
        'no change is not an error',
      );
      // Five completed tasks at most per opportunity.
      const fresh = await ok('POST', '/requests', { clientId: client.id, title: `Task limit ${suffix}` });
      const made = [];
      for (let index = 0; index < 5; index++)
        made.push(
          await ok(
            'POST',
            `/pipeline/requests/${fresh.id}/tasks`,
            { title: `Step ${index}`, ownerId: users.field.id, dueOn: day(1) },
            officeCookie,
          ),
        );
      for (const task of made) await ok('PATCH', `/opportunity-tasks/${task.id}`, { completed: true }, fieldCookie);
      const sixth = await ok(
        'POST',
        `/pipeline/requests/${fresh.id}/tasks`,
        { title: 'Step 5', ownerId: users.field.id, dueOn: day(1) },
        officeCookie,
      );
      const limit = await api('PATCH', `/opportunity-tasks/${sixth.id}`, { completed: true }, fieldCookie);
      assert.deepEqual([limit.status, limit.data.code], [409, 'TASK_LIMIT']);
      // A won quote is closed: its tasks no longer change from the schedule.
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' }, officeCookie);
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'approve' }, officeCookie);
      const closed = await api('PATCH', `/opportunity-tasks/${tasks.carried.id}`, { completed: true }, fieldCookie);
      assert.deepEqual([closed.status, closed.data.code], [409, 'OPPORTUNITY_CLOSED']);
    },
  );
});
