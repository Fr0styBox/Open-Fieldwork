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
const password = `Sales-pipeline-verification-${randomUUID()}`;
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
    data: { name: `Sales pipeline verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreign = await db.company.create({ data: { name: `Sales pipeline isolation ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, crew, outsider] = await Promise.all([
    user('sp-admin', 'ADMIN'),
    user('sp-office', 'OFFICE'),
    user('sp-field', 'FIELD'),
    user('sp-crew', 'OFFICE'),
    user('sp-outsider', 'ADMIN', foreign.id),
  ]);
  users = { admin, office, field, crew, outsider };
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
    if (server.exitCode !== null) throw new Error(`Sales pipeline API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Sales pipeline API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, crewCookie, foreignCookie] = await Promise.all(
    [admin, office, field, crew, outsider].map(login),
  );
  await ok('PUT', `/users/${crew.id}/permissions`, { preset: 'CREW_LEAD' });
  client = await ok('POST', '/clients', { name: `Alder Works ${suffix}`, email: `sp-${suffix}@example.invalid` });
  other = await ok('POST', '/clients', { name: `Birch Studio ${suffix}`, email: `sp2-${suffix}@example.invalid` });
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

// The contract in docs/features/sales-pipeline.md.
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
const newRequest = (title, owner = client) =>
  ok('POST', '/requests', { clientId: owner.id, title: `${title} ${suffix}` });
const newQuote = (title, unitPriceCents, owner = client) =>
  ok('POST', '/quotes', {
    clientId: owner.id,
    title: `${title} ${suffix}`,
    lineItems: [{ name: title, quantity: 1, unitPriceCents }],
  });
const move = (quote, action) => ok('POST', `/quotes/${quote.id}/transition`, { action });
const board = async (query = '', cookie = officeCookie) => ok('GET', `/pipeline${query}`, undefined, cookie);
const cards = async (query = '') =>
  Object.fromEntries(
    (await board(query)).stages.map((stage) => [stage.key, stage.items.filter((item) => item.title.endsWith(suffix))]),
  );
const where = async (id, query = '') => {
  for (const [key, items] of Object.entries(await cards(query))) {
    const card = items.find((item) => item.id === id);
    if (card) return { stage: key, card };
  }
  return null;
};

test('sales pipeline', async (t) => {
  const r = {},
    q = {};
  await t.test('open requests and quotes appear in their pipeline stages; won ones leave the board', async () => {
    r.fresh = await newRequest('Hedge enquiry');
    r.later = await newRequest('Lawn enquiry');
    await ok('POST', `/requests/${r.later.id}/assessment`, { schedule: 'UNSCHEDULED' });
    r.booked = await newRequest('Patio enquiry');
    await ok('POST', `/requests/${r.booked.id}/assessment`, {
      startAt: at(day(1), '10:00'),
      endAt: at(day(1), '11:00'),
    });
    r.assessed = await newRequest('Fence enquiry');
    const done = await ok('POST', `/requests/${r.assessed.id}/assessment`, {
      startAt: at(day(-2), '10:00'),
      endAt: at(day(-2), '11:00'),
    });
    await ok('PATCH', `/assessments/${done.id}`, { status: 'COMPLETED' });
    q.draft = await newQuote('Deck stain', 12000);
    q.waiting = await newQuote('Gutter clean', 8000);
    await move(q.waiting, 'send');
    q.changes = await newQuote('Tree removal', 50000);
    await move(q.changes, 'send');
    await move(q.changes, 'request_changes');
    q.won = await newQuote('Window wash', 6000);
    await move(q.won, 'send');
    await move(q.won, 'approve');
    const stages = await cards();
    const ids = (key) => stages[key].map((item) => item.id);
    assert.deepEqual(
      [
        ids('NEW_REQUEST'),
        ids('ASSESSMENT_UNSCHEDULED'),
        ids('ASSESSMENT_SCHEDULED'),
        ids('ASSESSMENT_COMPLETED'),
        ids('DRAFT_QUOTE'),
        ids('AWAITING_RESPONSE'),
        ids('CHANGES_REQUESTED'),
      ],
      [[r.fresh.id], [r.later.id], [r.booked.id], [r.assessed.id], [q.draft.id], [q.waiting.id], [q.changes.id]],
    );
    const waiting = stages.AWAITING_RESPONSE[0];
    assert.deepEqual(
      [
        waiting.kind,
        waiting.number,
        waiting.client.name,
        waiting.valueCents,
        waiting.freshness,
        waiting.salesperson,
        waiting.task,
        waiting.canMarkLost,
      ],
      ['quote', q.waiting.number, client.name, 8000, 'NEW', null, null, true],
    );
    assert.deepEqual(
      [stages.NEW_REQUEST[0].valueCents, stages.DRAFT_QUOTE[0].canMarkLost],
      [null, false],
      'requests have no value; draft quotes cannot be marked lost',
    );
    await db.serviceRequest.update({
      where: { id: r.fresh.id },
      data: { createdAt: new Date(Date.now() - 30 * 3_600_000) },
    });
    assert.equal((await where(r.fresh.id)).card.freshness, 'STALE', 'red after a day');
    const full = await board();
    assert.equal(full.stages.length, 7);
    assert.ok(
      full.won30.count >= 1 && full.won30.valueCents >= 6000,
      'the approved quote counts as won in the last 30 days',
    );
    assert.equal(await where(q.won.id), null, 'won opportunities leave the board');
  });

  await t.test('a salesperson is set from the board, carried on conversion and used to filter', async () => {
    assert.deepEqual(
      (
        await ok(
          'PATCH',
          `/pipeline/requests/${r.fresh.id}/salesperson`,
          { salespersonId: users.office.id },
          officeCookie,
        )
      ).salesperson,
      { id: users.office.id, name: 'sp-office' },
    );
    await ok('PATCH', `/pipeline/quotes/${q.waiting.id}/salesperson`, { salespersonId: users.office.id }, officeCookie);
    assert.equal((await where(r.fresh.id)).card.salesperson.name, 'sp-office');
    assert.deepEqual(
      (await cards(`?salespersonId=${users.office.id}`)).NEW_REQUEST.map((item) => item.id),
      [r.fresh.id],
    );
    assert.ok(
      Object.values(await cards('?salespersonId=unassigned'))
        .flat()
        .every((item) => !item.salesperson),
      'Unassigned shows only cards without a salesperson',
    );
    for (const [body, status] of [
      [{ salespersonId: users.outsider.id }, 400],
      [{ salespersonId: users.field.id }, 200],
      [{ salespersonId: null }, 200],
    ])
      assert.equal(
        (await api('PATCH', `/pipeline/quotes/${q.draft.id}/salesperson`, body, officeCookie)).status,
        status,
        JSON.stringify(body),
      );
    assert.equal(
      (await api('PATCH', `/pipeline/quotes/${q.won.id}/salesperson`, { salespersonId: null }, officeCookie)).data.code,
      'OPPORTUNITY_CLOSED',
    );
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'request.salesperson_updated', entityId: r.fresh.id },
    });
    assert.equal(audit.metadata.salesperson, 'sp-office');
  });

  await t.test(
    'tasks: five open and five completed at most, the first due on the card, and they follow the opportunity',
    async () => {
      const task = (kind, id, body) => api('POST', `/pipeline/${kind}/${id}/tasks`, body, officeCookie);
      const first = (
        await task('requests', r.fresh.id, {
          title: 'Call back',
          instructions: 'Ask about the side hedge',
          ownerId: users.office.id,
          dueOn: day(3),
        })
      ).data;
      await task('requests', r.fresh.id, { title: 'Send photos', dueOn: day(-1) });
      await task('requests', r.fresh.id, { title: 'No date' });
      let card = (await where(r.fresh.id)).card;
      assert.deepEqual(
        [card.task.title, card.task.overdue, card.openTasks],
        ['Send photos', true, 3],
        'the earliest due, overdue',
      );
      for (const title of ['Four', 'Five']) assert.equal((await task('requests', r.fresh.id, { title })).status, 201);
      assert.equal((await task('requests', r.fresh.id, { title: 'Six' })).data.code, 'TASK_LIMIT');
      for (const [body, label] of [
        [{ title: ' ' }, 'a title'],
        [{ title: 'x'.repeat(121) }, 'at most 120'],
        [{ title: 'Due', dueOn: '2026-02-30' }, 'a real date'],
        [{ title: 'Owner', ownerId: users.outsider.id }, 'an owner of the company'],
      ])
        assert.equal((await task('quotes', q.waiting.id, body)).status, 400, label);
      const many = [];
      for (let index = 0; index < 5; index++)
        many.push((await task('quotes', q.waiting.id, { title: `Follow up ${index}` })).data);
      for (const row of many) await ok('PATCH', `/pipeline/tasks/${row.id}`, { completed: true }, officeCookie);
      const sixth = (await task('quotes', q.waiting.id, { title: 'Follow up 5' })).data;
      assert.equal(
        (await api('PATCH', `/pipeline/tasks/${sixth.id}`, { completed: true }, officeCookie)).data.code,
        'TASK_LIMIT',
        'five completed at most',
      );
      await ok('DELETE', `/pipeline/tasks/${many[0].id}`, undefined, officeCookie);
      const reopened = await ok(
        'PATCH',
        `/pipeline/tasks/${many[1].id}`,
        { completed: false, title: 'Follow up again' },
        officeCookie,
      );
      assert.deepEqual([reopened.completedAt, reopened.title], [null, 'Follow up again']);
      const brief = await ok('GET', `/pipeline/quotes/${q.waiting.id}`, undefined, officeCookie);
      assert.deepEqual(
        [brief.tasks.length, brief.tasks.filter((row) => !row.completedAt).length],
        [5, 2],
        'five left after one was deleted, two of them open',
      );
      assert.ok(brief.tasks.slice(0, 2).every((row) => !row.completedAt));
      // Converting the request carries the opportunity, its salesperson and its tasks to the quote.
      const quote = await ok('POST', `/requests/${r.fresh.id}/convert`, { target: 'quote' });
      q.fromRequest = quote;
      assert.equal(quote.salespersonId, users.office.id, 'the salesperson is carried');
      assert.equal(await db.opportunityTask.count({ where: { requestId: r.fresh.id } }), 0);
      assert.equal(await db.opportunityTask.count({ where: { quoteId: quote.id } }), 5, 'the tasks moved to the quote');
      const moved = await ok('GET', `/pipeline/quotes/${quote.id}`, undefined, officeCookie);
      assert.deepEqual(
        [moved.requestId, new Date(moved.createdAt).getTime()],
        [r.fresh.id, (await db.serviceRequest.findUniqueOrThrow({ where: { id: r.fresh.id } })).createdAt.getTime()],
        'the opportunity dates from the request',
      );
      card = (await where(quote.id)).card;
      assert.deepEqual([card.title, card.task.title, card.salesperson.name], [quote.title, 'Send photos', 'sp-office']);
      assert.equal(await where(r.fresh.id), null, 'the request leaves the board');
      // An archived opportunity's tasks are deleted.
      await task('quotes', q.changes.id, { title: 'Revise price' });
      await move(q.changes, 'archive');
      assert.equal(await db.opportunityTask.count({ where: { quoteId: q.changes.id } }), 0);
      await task('requests', r.booked.id, { title: 'Confirm the date' });
      await ok('PATCH', `/requests/${r.booked.id}`, { action: 'archive' });
      assert.equal(await db.opportunityTask.count({ where: { requestId: r.booked.id } }), 0);
      assert.equal((await task('requests', r.booked.id, { title: 'Too late' })).data.code, 'OPPORTUNITY_CLOSED');
    },
  );

  await t.test(
    'Mark as Lost archives the opportunity with its reason, and the Sales Outcomes report lists won and lost',
    async () => {
      await api('POST', `/pipeline/requests/${r.later.id}/tasks`, { title: 'Chase' }, officeCookie);
      const lostRequest = await ok(
        'POST',
        `/pipeline/requests/${r.later.id}/lost`,
        { reason: '  Chose a competitor ' },
        officeCookie,
      );
      assert.equal(lostRequest.reason, 'Chose a competitor');
      const request = await db.serviceRequest.findUniqueOrThrow({
        where: { id: r.later.id },
        include: { assessment: true, tasks: true },
      });
      assert.deepEqual(
        [request.status, request.lostById, request.assessment.status, request.tasks.every((row) => row.completedAt)],
        ['ARCHIVED', users.office.id, 'CANCELLED', true],
        'archived; the assessment cancelled and tasks completed',
      );
      await ok('POST', `/pipeline/quotes/${q.waiting.id}/lost`, {}, officeCookie);
      const lostQuote = await db.quote.findUniqueOrThrow({ where: { id: q.waiting.id } });
      assert.deepEqual(
        [lostQuote.status, lostQuote.lostReason, await db.opportunityTask.count({ where: { quoteId: q.waiting.id } })],
        ['ARCHIVED', null, 0],
        'a lost quote loses its tasks',
      );
      assert.equal(
        (await api('POST', `/pipeline/quotes/${q.draft.id}/lost`, {}, officeCookie)).data.code,
        'DRAFT_QUOTE',
      );
      assert.equal(
        (await api('POST', `/pipeline/quotes/${q.waiting.id}/lost`, {}, officeCookie)).data.code,
        'OPPORTUNITY_CLOSED',
        'only once',
      );
      assert.equal(
        (await api('POST', `/pipeline/requests/${r.assessed.id}/lost`, { reason: 'x'.repeat(201) }, officeCookie))
          .status,
        400,
      );
      // A request converted straight to a job is won at the job's value.
      const direct = await newRequest('Direct job');
      const job = await ok('POST', `/requests/${direct.id}/convert`, { target: 'job' });
      const jobTotal = (await db.job.findUniqueOrThrow({ where: { id: job.id } })).totalCents;
      const report = await ok('GET', '/pipeline/outcomes', undefined, officeCookie);
      const ours = report.items.filter((row) => row.title.endsWith(suffix));
      const outcome = (id) => ours.find((row) => row.id === id);
      assert.deepEqual([outcome(q.won.id).outcome, outcome(q.won.id).totalCents], ['WON', 6000]);
      assert.deepEqual(
        [outcome(direct.id).outcome, outcome(direct.id).kind, outcome(direct.id).totalCents],
        ['WON', 'request', jobTotal],
      );
      assert.deepEqual([outcome(q.waiting.id).outcome, outcome(q.waiting.id).totalCents], ['LOST', 8000]);
      assert.deepEqual(
        [outcome(r.later.id).outcome, outcome(r.later.id).lostReason, outcome(r.later.id).totalCents],
        ['LOST', 'Chose a competitor', 0],
      );
      assert.equal(outcome(q.changes.id), undefined, 'archiving without marking lost is no outcome');
      assert.ok(report.won.count >= 2 && ours.every((row) => row.closedAt));
      assert.deepEqual(
        (await ok('GET', '/pipeline/outcomes?type=lost', undefined, officeCookie)).items
          .filter((row) => row.title.endsWith(suffix))
          .map((row) => row.outcome)
          .sort(),
        ['LOST', 'LOST'],
      );
      assert.deepEqual(
        (await ok('GET', `/pipeline/outcomes?from=${day(1)}`, undefined, officeCookie)).items,
        [],
        'nothing closed after today',
      );
      assert.equal((await api('GET', '/pipeline/outcomes?type=maybe', undefined, officeCookie)).status, 400);
      const top = await board();
      assert.ok(top.lost30.count >= 2 && top.lost30.valueCents >= 8000);
      assert.ok(
        await db.auditLog.findFirst({ where: { companyId: company.id, action: 'quote.lost', entityId: q.waiting.id } }),
      );
    },
  );

  await t.test('search, created dates and sorting narrow and order the board', async () => {
    const big = await newQuote('Driveway seal', 90000, other),
      small = await newQuote('Mailbox fix', 1500, other);
    const draftIds = async (query) => (await cards(query)).DRAFT_QUOTE.map((item) => item.id);
    const byValue = await draftIds('?sort=value');
    assert.ok(
      byValue.indexOf(big.id) < byValue.indexOf(q.draft.id) && byValue.indexOf(q.draft.id) < byValue.indexOf(small.id),
      'the largest first',
    );
    const byCreated = await draftIds('?sort=created');
    assert.ok(byCreated.indexOf(small.id) < byCreated.indexOf(q.draft.id), 'newest first');
    const byTime = await draftIds('');
    assert.ok(byTime.indexOf(q.fromRequest.id) < byTime.indexOf(small.id), 'the longest in stage first by default');
    assert.deepEqual(
      (await draftIds(`?search=${encodeURIComponent('birch studio')}`)).sort(),
      [big.id, small.id].sort(),
      'client names, ignoring case',
    );
    assert.deepEqual(await draftIds(`?search=%23${big.number}`), [big.id], 'a quote number');
    assert.deepEqual((await cards(`?from=${day(1)}`)).DRAFT_QUOTE, [], 'nothing created after today');
    assert.ok((await draftIds(`?from=${day(0)}&to=${day(0)}`)).includes(small.id));
    assert.equal((await api('GET', '/pipeline?sort=oldest', undefined, officeCookie)).status, 400);
  });

  await t.test(
    'the pipeline needs schedule, request and quote editing, pricing and reports, and is per company',
    async () => {
      assert.equal((await api('GET', '/pipeline', undefined, fieldCookie)).status, 403);
      assert.equal((await api('GET', '/pipeline', undefined, crewCookie)).status, 403, 'a crew lead has no reports');
      assert.equal((await api('GET', '/pipeline', undefined, null)).status, 401);
      for (const [method, path] of [
        ['GET', `/pipeline/quotes/${q.draft.id}`],
        ['GET', `/pipeline/requests/${r.assessed.id}`],
        ['PATCH', `/pipeline/quotes/${q.draft.id}/salesperson`],
        ['POST', `/pipeline/requests/${r.assessed.id}/lost`],
        ['POST', `/pipeline/quotes/${q.draft.id}/tasks`],
      ])
        assert.equal(
          (
            await api(
              method,
              path,
              method === 'GET'
                ? undefined
                : method === 'PATCH'
                  ? { salespersonId: null }
                  : path.endsWith('/lost')
                    ? {}
                    : { title: 'Isolation' },
              foreignCookie,
            )
          ).status,
          404,
          `${method} ${path}`,
        );
      const theirs = await board('', foreignCookie);
      assert.equal(theirs.stages.flatMap((stage) => stage.items).length, 0);
      await ok('PUT', `/users/${users.office.id}/permissions`, {
        permissions: {
          clients: 'EDIT',
          requests: 'EDIT',
          quotes: 'EDIT',
          jobs: 'EDIT',
          invoices: 'EDIT',
          schedule: 'EDIT_ALL',
          timesheets: 'ALL',
          showPricing: true,
          payments: true,
          jobCosting: true,
          reports: true,
          clientCommunications: true,
        },
      });
      assert.equal(
        (await api('GET', '/pipeline', undefined, officeCookie)).status,
        200,
        'edit rights are enough to use the board',
      );
      assert.equal(
        (await api('POST', `/pipeline/requests/${r.assessed.id}/lost`, {}, officeCookie)).status,
        403,
        'Mark as Lost archives, so it needs delete rights',
      );
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    },
  );
});
