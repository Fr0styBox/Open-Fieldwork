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
const password = `Request-activity-verification-${randomUUID()}`;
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
    data: { name: `Request activity verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Request activity isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('ra-admin', 'ADMIN'),
    user('ra-office', 'OFFICE'),
    user('ra-field', 'FIELD'),
    user('ra-outsider', 'ADMIN', foreign.id),
    user('ra-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Request activity API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Request activity API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Request activity client ${suffix}`,
    email: `ra-${suffix}@example.invalid`,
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

const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());
const shift = (value, days) => {
  const at = new Date(`${value}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
};
const feed = (requestId, query = '', cookie = adminCookie) =>
  ok('GET', `/requests/${requestId}/activity${query}`, undefined, cookie);
const changesOf = (entry) =>
  Object.fromEntries(entry.changes.map((change) => [change.field, [change.before, change.after]]));

test('request activity history', async (t) => {
  let request, home, cabin;
  await t.test('creating and editing a request records the previous and updated values', async () => {
    home = await ok('POST', `/clients/${client.id}/properties`, { name: 'Home', address: '12 Garden Road' });
    cabin = await ok('POST', `/clients/${client.id}/properties`, { name: 'Cabin', address: '4 Lake Lane' });
    request = await ok('POST', '/requests', {
      clientId: client.id,
      propertyId: home.id,
      title: 'Spring clean-up',
      requestedAt: '2026-11-01T18:30:00.000Z',
    });
    await ok(
      'PATCH',
      `/requests/${request.id}`,
      { title: 'Spring garden clean-up', description: 'Front and back beds', propertyId: cabin.id },
      officeCookie,
    );
    const { items } = await feed(request.id);
    assert.deepEqual(
      items.map((entry) => [entry.action, entry.type, entry.by]),
      [
        ['request.updated', 'updated', 'ra-office'],
        ['request.created', 'created', 'ra-admin'],
      ],
    );
    assert.deepEqual(changesOf(items[0]), {
      title: ['Spring clean-up', 'Spring garden clean-up'],
      description: [null, 'Front and back beds'],
      property: ['Home · 12 Garden Road', 'Cabin · 4 Lake Lane'],
    });
    assert.deepEqual(changesOf(items[1]), {
      title: [null, 'Spring clean-up'],
      property: [null, 'Home · 12 Garden Road'],
      requestedAt: [null, '2026-11-02'],
      status: [null, 'NEW'],
    });
    assert.equal(items[0].summary, 'Updated the request');
  });

  await t.test(
    'scheduling, reassigning and completing the assessment appear with before and after values',
    async () => {
      const assessment = await ok('POST', `/requests/${request.id}/assessment`, {
        startAt: '2040-03-05T04:30:00.000Z',
        endAt: '2040-03-05T05:30:00.000Z',
        assignedUserIds: [users.field.id],
        instructions: 'Ring the bell',
      });
      await ok('PATCH', `/assessments/${assessment.id}`, {
        startAt: '2040-03-06T04:30:00.000Z',
        endAt: '2040-03-06T05:30:00.000Z',
        assignedUserIds: [users.office.id],
        instructions: 'Use the side gate',
      });
      await ok('PATCH', `/assessments/${assessment.id}`, { status: 'COMPLETED' });
      const { items } = await feed(request.id);
      assert.deepEqual(
        items.slice(0, 3).map((entry) => [entry.action, entry.subject, entry.type]),
        [
          ['assessment.updated', 'assessment', 'updated'],
          ['assessment.updated', 'assessment', 'updated'],
          ['assessment.scheduled', 'assessment', 'created'],
        ],
      );
      assert.deepEqual(changesOf(items[2]), {
        schedule: [null, { startAt: '2040-03-05T04:30:00.000Z', endAt: '2040-03-05T05:30:00.000Z' }],
        assignees: [[], ['ra-field']],
        instructions: [null, 'Ring the bell'],
        requestStatus: ['NEW', 'ASSESSMENT'],
      });
      assert.deepEqual(changesOf(items[1]), {
        schedule: [
          { startAt: '2040-03-05T04:30:00.000Z', endAt: '2040-03-05T05:30:00.000Z' },
          { startAt: '2040-03-06T04:30:00.000Z', endAt: '2040-03-06T05:30:00.000Z' },
        ],
        assignees: [['ra-field'], ['ra-office']],
        instructions: ['Ring the bell', 'Use the side gate'],
      });
      assert.deepEqual(changesOf(items[0]), {
        status: ['SCHEDULED', 'COMPLETED'],
        requestStatus: ['ASSESSMENT', 'ASSESSMENT_COMPLETED'],
      });
    },
  );

  await t.test('filters: team member, type and local date range; newest first', async () => {
    const all = await feed(request.id);
    assert.deepEqual(
      all.actors.map((actor) => actor.name),
      ['ra-admin', 'ra-office'],
    );
    const times = all.items.map((entry) => Date.parse(entry.at));
    assert.deepEqual(
      times,
      [...times].sort((a, b) => b - a),
    );
    assert.deepEqual(
      (await feed(request.id, `?actorId=${users.office.id}`)).items.map((entry) => entry.action),
      ['request.updated'],
    );
    assert.deepEqual(
      (await feed(request.id, '?type=created')).items.map((entry) => entry.action),
      ['assessment.scheduled', 'request.created'],
    );
    assert.equal(
      (await feed(request.id, '?type=deleted')).items.length,
      0,
      'nothing on a request is deleted; archiving is an update',
    );
    assert.equal((await feed(request.id, `?from=${today}&to=${today}`)).items.length, all.items.length);
    assert.equal((await feed(request.id, `?from=${shift(today, 1)}`)).items.length, 0);
    assert.equal((await feed(request.id, `?to=${shift(today, -1)}`)).items.length, 0);
    for (const query of [`?from=${today}&to=${shift(today, -1)}`, '?type=edited', '?from=2026-02-30', '?page=2'])
      assert.equal((await api('GET', `/requests/${request.id}/activity${query}`)).status, 400, query);
  });

  await t.test('archiving, converting and portal requests read as status changes with their source', async () => {
    const archived = await ok('POST', '/requests', { clientId: client.id, title: 'Gutter check' });
    await ok('POST', `/requests/${archived.id}/assessment`, {
      startAt: '2040-03-07T04:30:00.000Z',
      endAt: '2040-03-07T05:30:00.000Z',
    });
    await ok('PATCH', `/requests/${archived.id}`, { action: 'archive' });
    const [archive] = (await feed(archived.id)).items;
    assert.deepEqual(
      [archive.action, archive.summary, changesOf(archive), archive.notes],
      [
        'request.archive',
        'Archived the request',
        { status: ['ASSESSMENT', 'ARCHIVED'] },
        ['The open assessment was cancelled.'],
      ],
    );
    const quote = await ok('POST', `/requests/${request.id}/convert`, { target: 'quote' });
    const [converted] = (await feed(request.id)).items;
    assert.deepEqual(
      [converted.action, changesOf(converted)],
      ['request.converted', { status: ['ASSESSMENT_COMPLETED', 'CONVERTED'], quote: [null, `#${quote.number}`] }],
    );
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    token = new URL(link.url).hash.replace('#token=', '');
    const portalRequest = (await portal('POST', '/portal/requests', { title: 'Window cleaning' })).data;
    const [submitted] = (await feed(portalRequest.id)).items;
    assert.deepEqual(
      [submitted.type, submitted.by, submitted.actor, submitted.summary],
      ['created', 'Client (client portal)', null, 'Submitted the request in the client portal'],
    );
  });

  await t.test('entries written before the feed say what they did not record', async () => {
    const legacy = await ok('POST', '/requests', { clientId: client.id, title: 'Older request' });
    await db.auditLog.create({
      data: {
        companyId: company.id,
        actorId: users.admin.id,
        action: 'request.updated',
        entityType: 'request',
        entityId: legacy.id,
        createdAt: new Date(Date.now() + 1000),
      },
    });
    const [entry] = (await feed(legacy.id)).items;
    assert.deepEqual(
      [entry.changes, entry.notes],
      [[], ['The changed values were not recorded for this earlier entry.']],
    );
  });

  // Notes on requests: "adding or editing notes" appears in the request's activity.
  await t.test('notes on the request appear with their text: added, changed, unlinked and deleted', async () => {
    const request = await ok('POST', '/requests', { clientId: client.id, title: `Notes in activity ${suffix}` });
    const note = await ok(
      'POST',
      '/notes',
      { entityType: 'REQUEST', entityId: request.id, body: 'Dog in the yard' },
      officeCookie,
    );
    await ok('PATCH', `/notes/${note.id}`, { body: 'Dog in the back yard; call first', linked: false }, officeCookie);
    await ok('DELETE', `/notes/${note.id}`, {});
    // A note on the client is not the request's own activity.
    await ok('POST', '/notes', { entityType: 'CLIENT', entityId: client.id, body: 'Client-level note' });
    const { items } = await feed(request.id);
    assert.deepEqual(
      items.slice(0, 3).map((entry) => [entry.action, entry.subject, entry.type, entry.summary, entry.by]),
      [
        ['note.deleted', 'note', 'deleted', 'Deleted a note', 'ra-admin'],
        ['note.updated', 'note', 'updated', 'Changed a note', 'ra-office'],
        ['note.created', 'note', 'created', 'Added a note', 'ra-office'],
      ],
    );
    assert.deepEqual(
      [changesOf(items[2]), changesOf(items[1]), changesOf(items[0])],
      [
        { note: [null, 'Dog in the yard'] },
        {
          note: ['Dog in the yard', 'Dog in the back yard; call first'],
          noteLinked: ['Shown on related work', 'Not shown on related work'],
        },
        { note: ['Dog in the back yard; call first', null] },
      ],
    );
    assert.equal(
      items.some((entry) => JSON.stringify(entry.changes).includes('Client-level note')),
      false,
    );
    assert.deepEqual(
      (await feed(request.id, '?type=deleted')).items.map((entry) => entry.action),
      ['note.deleted'],
      'a deleted note is the Deleted type',
    );
    // A pin change alone is recorded too (client notes only).
    const pinned = await ok('POST', '/notes', { entityType: 'CLIENT', entityId: client.id, body: 'Pin me' });
    await ok('PATCH', `/notes/${pinned.id}`, { pinned: true });
    const audit = await db.auditLog.findFirst({
      where: { companyId: company.id, action: 'note.updated', entityId: pinned.id },
    });
    assert.deepEqual(
      [audit.metadata.entityType, audit.metadata.entityId, audit.metadata.changes],
      ['CLIENT', client.id, [{ field: 'notePinned', before: 'Not pinned', after: 'Pinned' }]],
    );
  });

  await t.test('office users who can view requests see the feed; field users and other companies do not', async () => {
    assert.equal((await api('GET', `/requests/${request.id}/activity`, undefined, fieldCookie)).status, 403);
    assert.equal((await api('GET', `/requests/${request.id}/activity`, undefined, foreignCookie)).status, 404);
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'VIEWER' });
    try {
      assert.equal((await api('GET', `/requests/${request.id}/activity`, undefined, officeCookie)).status, 200);
    } finally {
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    }
  });
});
