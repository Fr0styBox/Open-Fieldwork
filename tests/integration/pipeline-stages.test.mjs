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
const password = `Pipeline-stages-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users = {},
  cookies = {},
  client;
async function api(method, path, body, cookie = cookies.admin) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, cookie = cookies.admin) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 400)}`,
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
    data: { name: `Pipeline stages verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({
    data: { name: `Pipeline stages isolation ${suffix}`, timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  for (const [key, role, companyId] of [
    ['admin', 'ADMIN'],
    ['field', 'FIELD'],
    ['outsider', 'ADMIN', foreign.id],
  ])
    users[key] = await db.user.create({
      data: {
        name: `${key} ${suffix}`,
        role,
        companyId: companyId ?? company.id,
        passwordHash,
        email: `${key}-stages-${suffix}@example.invalid`,
      },
    });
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
    if (server.exitCode !== null) throw new Error(`Pipeline stages API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Pipeline stages API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
  client = await ok('POST', '/clients', { name: `Stages client ${suffix}` });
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

const columns = async () => (await ok('GET', '/pipeline')).stages;
const columnOf = async (id) =>
  (await columns()).find((column) => column.items.some((item) => item.id === id))?.key ?? null;

test('pipeline custom stages', async (t) => {
  const stages = {};
  await t.test('custom stages go after built-in stages of their section, in order, up to 25', async () => {
    stages.callBack = await ok('POST', '/pipeline/stages', {
      section: 'REQUEST',
      name: 'Call back',
      afterStage: 'NEW_REQUEST',
    });
    stages.siteVisit = await ok('POST', '/pipeline/stages', {
      section: 'QUOTE',
      name: '  Site visit booked ',
      afterStage: 'AWAITING_RESPONSE',
    });
    stages.priceCheck = await ok('POST', '/pipeline/stages', {
      section: 'QUOTE',
      name: 'Price check',
      afterStage: 'AWAITING_RESPONSE',
    });
    assert.equal(stages.siteVisit.name, 'Site visit booked', 'names are trimmed');
    const keys = (await columns()).map((column) => (column.custom ? column.label : column.key));
    assert.deepEqual(keys, [
      'NEW_REQUEST',
      'Call back',
      'ASSESSMENT_UNSCHEDULED',
      'ASSESSMENT_SCHEDULED',
      'ASSESSMENT_COMPLETED',
      'DRAFT_QUOTE',
      'AWAITING_RESPONSE',
      'Site visit booked',
      'Price check',
      'CHANGES_REQUESTED',
    ]);
    for (const [body, status] of [
      [{ section: 'QUOTE', name: 'Wrong', afterStage: 'NEW_REQUEST' }, 400],
      [{ section: 'REQUEST', name: '', afterStage: 'NEW_REQUEST' }, 400],
      [{ section: 'REQUEST', name: 'x'.repeat(41), afterStage: 'NEW_REQUEST' }, 400],
      [{ section: 'JOB', name: 'Nope', afterStage: 'NEW_REQUEST' }, 400],
    ])
      assert.equal((await api('POST', '/pipeline/stages', body)).status, status, JSON.stringify(body));
    for (let index = 0; index < 22; index++)
      await ok('POST', '/pipeline/stages', {
        section: 'REQUEST',
        name: `Filler ${index}`,
        afterStage: 'ASSESSMENT_COMPLETED',
      });
    const limit = await api('POST', '/pipeline/stages', {
      section: 'REQUEST',
      name: 'One too many',
      afterStage: 'ASSESSMENT_COMPLETED',
    });
    assert.deepEqual([limit.status, limit.data.message], [409, 'A pipeline has at most 25 custom stages']);
    for (const row of await db.pipelineCustomStage.findMany({
      where: { companyId: company.id, name: { startsWith: 'Filler' } },
    }))
      await ok('DELETE', `/pipeline/stages/${row.id}`, {});
  });

  await t.test('rename and reorder custom stages only within their section', async () => {
    const renamed = await ok('PATCH', `/pipeline/stages/${stages.priceCheck.id}`, {
      name: 'Price check done',
      position: 0,
    });
    assert.deepEqual([renamed.name, renamed.position], ['Price check done', 0]);
    assert.deepEqual(
      (await columns()).filter((column) => column.custom && column.section === 'QUOTE').map((column) => column.label),
      ['Price check done', 'Site visit booked'],
    );
    const moved = await ok('PATCH', `/pipeline/stages/${stages.siteVisit.id}`, { afterStage: 'DRAFT_QUOTE' });
    assert.deepEqual([moved.afterStage, moved.position], ['DRAFT_QUOTE', 0]);
    assert.equal(
      (await api('PATCH', `/pipeline/stages/${stages.siteVisit.id}`, { afterStage: 'NEW_REQUEST' })).data.message,
      'A stage stays in its own section',
    );
    assert.equal((await api('PATCH', `/pipeline/stages/${stages.siteVisit.id}`, {})).status, 400);
    assert.equal(
      (await api('PATCH', `/pipeline/stages/${stages.siteVisit.id}`, { name: 'Taken' }, cookies.outsider)).status,
      404,
    );
    assert.equal(
      (
        await api(
          'POST',
          '/pipeline/stages',
          { section: 'REQUEST', name: 'Field', afterStage: 'NEW_REQUEST' },
          cookies.field,
        )
      ).status,
      403,
    );
  });

  await t.test(
    'cards drop into any custom stage, return when their built-in state changes, and when the stage goes',
    async () => {
      const request = await ok('POST', '/requests', { clientId: client.id, title: `Hedge trim ${suffix}` });
      assert.equal(await columnOf(request.id), 'NEW_REQUEST');
      await ok('PUT', `/pipeline/requests/${request.id}/stage`, { stageId: stages.callBack.id });
      const placedCard = (await columns()).find((column) => column.key === stages.callBack.id).items[0];
      assert.deepEqual(
        [placedCard.id, placedCard.stage, placedCard.column],
        [request.id, 'NEW_REQUEST', stages.callBack.id],
      );
      const brief = await ok('GET', `/pipeline/requests/${request.id}`);
      assert.deepEqual([brief.stage, brief.customStage.name], ['NEW_REQUEST', 'Call back']);
      assert.equal(brief.stageSince, brief.customStage.since, 'time in stage counts from the placement');
      await ok('PUT', `/pipeline/requests/${request.id}/stage`, { stageId: stages.priceCheck.id });
      assert.equal(await columnOf(request.id), stages.priceCheck.id, 'any custom stage, even in the quotes section');
      await ok('POST', `/requests/${request.id}/assessment`, {
        startAt: '2027-02-01T04:30:00.000Z',
        endAt: '2027-02-01T05:30:00.000Z',
      });
      assert.equal(await columnOf(request.id), 'ASSESSMENT_SCHEDULED', 'a new built-in state wins over the placement');
      assert.equal((await ok('GET', `/pipeline/requests/${request.id}`)).customStage, null);
      await ok('PUT', `/pipeline/requests/${request.id}/stage`, { stageId: stages.callBack.id });
      assert.equal(await columnOf(request.id), stages.callBack.id);
      await ok('PUT', `/pipeline/requests/${request.id}/stage`, { stageId: null });
      assert.equal(await columnOf(request.id), 'ASSESSMENT_SCHEDULED', 'taken back out');
      const quote = await ok('POST', '/quotes', {
        clientId: client.id,
        title: `Patio ${suffix}`,
        lineItems: [{ name: 'Patio', quantity: 1, unitPriceCents: 50000 }],
      });
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
      await ok('PUT', `/pipeline/quotes/${quote.id}/stage`, { stageId: stages.siteVisit.id });
      const column = (await columns()).find((row) => row.key === stages.siteVisit.id);
      assert.deepEqual([column.count, column.valueCents, column.items[0].stage], [1, 50000, 'AWAITING_RESPONSE']);
      const removed = await ok('DELETE', `/pipeline/stages/${stages.siteVisit.id}`, {});
      assert.deepEqual(removed, { deleted: true, returnedCards: 1 });
      assert.equal(await columnOf(quote.id), 'AWAITING_RESPONSE', 'a deleted stage sends its cards back');
      assert.equal(
        (await api('PUT', `/pipeline/quotes/${quote.id}/stage`, { stageId: 'missing' })).data.message,
        "Choose one of this pipeline's custom stages",
      );
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'approve' });
      assert.equal(
        (await api('PUT', `/pipeline/quotes/${quote.id}/stage`, { stageId: stages.priceCheck.id })).data.code,
        'OPPORTUNITY_CLOSED',
      );
      const audit = await db.auditLog.findMany({
        where: {
          companyId: company.id,
          action: {
            in: [
              'pipeline.stage_created',
              'pipeline.stage_updated',
              'pipeline.stage_deleted',
              'request.pipeline_stage_set',
              'quote.pipeline_stage_set',
            ],
          },
        },
      });
      assert.ok(
        [
          'pipeline.stage_created',
          'pipeline.stage_updated',
          'pipeline.stage_deleted',
          'request.pipeline_stage_set',
          'quote.pipeline_stage_set',
        ].every((action) => audit.some((row) => row.action === action)),
      );
    },
  );
});
