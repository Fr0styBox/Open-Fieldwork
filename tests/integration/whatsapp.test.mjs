// Manual WhatsApp click-to-chat. Open Fieldwork prepares the number and message and records that
// WhatsApp was opened; it never sends anything or records a message as sent or delivered.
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
const password = `Whatsapp-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users = {},
  cookies = {},
  client,
  noPhone,
  badPhone;
const key = () => randomUUID();
async function api(method, path, body, cookie = cookies.admin) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let data = raw;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, cookie = cookies.admin) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
  );
  return result.data;
}
const compose = (kind, id, cookie) => api('POST', '/whatsapp/messages', { kind, id }, cookie);
const line = { name: 'Gutter clean', quantity: 1, unitPriceCents: 9000 };

before(async () => {
  company = await db.company.create({
    data: { name: `Gulf Gardens ${suffix}`, currency: 'AED', timeZone: 'Asia/Dubai', country: 'AE' },
  });
  other = await db.company.create({ data: { name: `WhatsApp isolation ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const passwordHash = await hashPassword(password);
  for (const [name, role, companyId] of [
    ['admin', 'ADMIN', company.id],
    ['office', 'OFFICE', company.id],
    ['restricted', 'OFFICE', company.id],
    ['field', 'FIELD', company.id],
    ['outsider', 'ADMIN', other.id],
  ])
    users[name] = await db.user.create({
      data: { name: `wa-${name}`, role, companyId, passwordHash, email: `wa-${name}-${suffix}@example.invalid` },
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
    if (server.exitCode !== null) throw new Error(`WhatsApp API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `WhatsApp API readiness failed: ${logs}`);
  for (const [name, user] of Object.entries(users)) {
    const response = await fetch(base + '/auth/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password }),
    });
    assert.equal(response.status, 201);
    cookies[name] = response.headers.get('set-cookie').split(';')[0];
  }
  client = await ok('POST', '/clients', {
    firstName: 'Asha',
    lastName: `Rao ${suffix}`,
    email: `asha-${suffix}@example.invalid`,
    phone: '050 000 0001',
  });
  noPhone = await ok('POST', '/clients', { name: `No phone ${suffix}`, email: `nophone-${suffix}@example.invalid` });
  badPhone = await ok('POST', '/clients', {
    name: `Bad phone ${suffix}`,
    email: `badphone-${suffix}@example.invalid`,
    phone: 'ask at reception',
  });
  const viewer = (await ok('GET', `/users/${users.restricted.id}/permissions`)).presets.VIEWER;
  await ok('PUT', `/users/${users.restricted.id}/permissions`, { permissions: { ...viewer, clients: 'NAME_ADDRESS' } });
});
after(async () => {
  await db.outboxEvent.updateMany({
    where: { companyId: company.id, status: 'PENDING' },
    data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
  });
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('manual WhatsApp click-to-chat', async (t) => {
  await t.test(
    'a client: the number in E.164 form, a message, the wa.me link, and only "opened" recorded',
    async () => {
      const outboxBefore = await db.outboxEvent.count({ where: { companyId: company.id } });
      const result = await ok('POST', '/whatsapp/messages', { kind: 'CLIENT', id: client.id }, cookies.office);
      assert.deepEqual(
        [result.phone, result.status, result.text],
        ['+971500000001', 'OPENED', `Hello Asha, this is Gulf Gardens ${suffix}.`],
      );
      assert.equal(result.url, `https://wa.me/971500000001?text=${encodeURIComponent(result.text)}`);
      assert.equal(
        await db.outboxEvent.count({ where: { companyId: company.id } }),
        outboxBefore,
        'nothing is queued or sent',
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'whatsapp.opened', entityId: client.id },
      });
      assert.deepEqual(
        [audit.actorId, audit.entityType, audit.metadata],
        [users.office.id, 'client', { kind: 'CLIENT', clientId: client.id, phone: '…0001' }],
      );
      assert.ok(!JSON.stringify(audit.metadata).includes('500000001'), 'the audit keeps four digits, never the number');
      assert.equal(
        await db.auditLog.count({
          where: { companyId: company.id, action: { in: ['whatsapp.sent', 'whatsapp.delivered'] } },
        }),
        0,
      );
      const feed = await ok('GET', '/activity-feed');
      const entry = feed.items.find((item) => item.summary === 'opened WhatsApp for a client');
      assert.ok(entry, JSON.stringify(feed.items.slice(0, 4).map((item) => item.summary)));
      assert.equal(entry.client, client.name);
    },
  );

  await t.test(
    'quotes and invoices link the client hub sign-in page only once the client can see them there',
    async () => {
      const quote = await ok('POST', '/quotes', { clientId: client.id, title: 'Gutters', lineItems: [line] });
      const draft = await ok('POST', '/whatsapp/messages', { kind: 'QUOTE', id: quote.id });
      assert.equal(
        draft.text,
        `Hello Asha, this is Gulf Gardens ${suffix} about your quote #${quote.number} (Gutters).`,
      );
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
      const hubKey = (await db.company.findUniqueOrThrow({ where: { id: company.id } })).clientHubKey;
      const sent = await ok('POST', '/whatsapp/messages', { kind: 'QUOTE', id: quote.id });
      assert.equal(
        sent.text,
        `Hello Asha, this is Gulf Gardens ${suffix} about your quote #${quote.number} (Gutters). You can view it in our client hub: http://localhost:3100/client-hub/${hubKey}`,
      );
      const invoice = await ok('POST', '/invoices', { clientId: client.id, title: 'Spring clean', lineItems: [line] });
      assert.doesNotMatch(
        (await ok('POST', '/whatsapp/messages', { kind: 'INVOICE', id: invoice.id })).text,
        /client hub/,
        'a draft invoice is not in the client hub',
      );
      await ok('POST', `/invoices/${invoice.id}/issue`, {});
      assert.match(
        (await ok('POST', '/whatsapp/messages', { kind: 'INVOICE', id: invoice.id })).text,
        new RegExp(`invoice #${invoice.number} \\(Spring clean\\)\\. You can view it in our client hub`),
      );
    },
  );

  await t.test('jobs, visits and assessments, for the people who may see them', async () => {
    const job = await ok('POST', '/jobs', { clientId: client.id, title: 'Lawn care', lineItems: [line] });
    const visit = await ok('POST', `/jobs/${job.id}/visits`, {
      startAt: '2046-03-05T06:00:00.000Z',
      endAt: '2046-03-05T07:00:00.000Z',
      assignedUserIds: [users.field.id],
    });
    const unassigned = await ok('POST', `/jobs/${job.id}/visits`, {
      startAt: '2046-03-06T06:00:00.000Z',
      endAt: '2046-03-06T07:00:00.000Z',
      assignedUserIds: [],
    });
    assert.equal(
      (await ok('POST', '/whatsapp/messages', { kind: 'JOB', id: job.id })).text,
      `Hello Asha, this is Gulf Gardens ${suffix} about your job #${job.number} (Lawn care).`,
    );
    const visitText = (await ok('POST', '/whatsapp/messages', { kind: 'VISIT', id: visit.id }, cookies.field)).text;
    assert.equal(
      visitText,
      `Hello Asha, this is Gulf Gardens ${suffix}. Your visit for Lawn care is booked for Monday, 5 March 2046 at 10:00 (Asia/Dubai).`,
    );
    const anytime = await ok('POST', `/jobs/${job.id}/visits`, {
      date: '2046-03-08',
      assignedUserIds: [],
    });
    assert.match(
      (await ok('POST', '/whatsapp/messages', { kind: 'VISIT', id: anytime.id })).text,
      /booked for 2046-03-08, any time that day/,
      "an anytime visit names the company's day, east of UTC too",
    );
    assert.equal(
      (await compose('VISIT', unassigned.id, cookies.field)).status,
      404,
      'a field user only for their own visits',
    );
    assert.equal((await compose('JOB', job.id, cookies.field)).status, 200, 'and the jobs of those visits');
    for (const kind of ['CLIENT', 'QUOTE', 'INVOICE', 'ASSESSMENT'])
      assert.equal((await compose(kind, client.id, cookies.field)).status, kind === 'ASSESSMENT' ? 404 : 403, kind);
    const request = await ok('POST', '/requests', { clientId: client.id, title: 'New hedge' });
    const assessment = await ok('POST', `/requests/${request.id}/assessment`, {
      startAt: '2046-03-07T05:00:00.000Z',
      endAt: '2046-03-07T06:00:00.000Z',
      assignedUserIds: [],
    });
    assert.equal(
      (await ok('POST', '/whatsapp/messages', { kind: 'ASSESSMENT', id: assessment.id })).text,
      `Hello Asha, this is Gulf Gardens ${suffix}. Your assessment for New hedge is booked for Wednesday, 7 March 2046 at 09:00 (Asia/Dubai).`,
    );
  });

  await t.test('a missing or unusable number is explained, and access follows the record', async () => {
    const missing = await compose('CLIENT', noPhone.id);
    assert.deepEqual([missing.status, missing.data.code], [409, 'WHATSAPP_NUMBER']);
    assert.match(missing.data.message, /no phone number/);
    const bad = await compose('CLIENT', badPhone.id);
    assert.equal(bad.status, 409);
    assert.match(bad.data.message, /not a phone number WhatsApp can use/);
    assert.equal(
      await db.auditLog.count({
        where: { companyId: company.id, action: 'whatsapp.opened', entityId: { in: [noPhone.id, badPhone.id] } },
      }),
      0,
      'nothing is recorded when WhatsApp is not opened',
    );
    // Another company's records are not found; a name-and-address user sees no contact details; no session is refused.
    assert.equal((await compose('CLIENT', client.id, cookies.outsider)).status, 404);
    const restricted = await compose('CLIENT', client.id, cookies.restricted);
    assert.deepEqual(
      [restricted.status, restricted.data.message],
      [403, 'View full client and property info permission required'],
    );
    assert.equal((await compose('CLIENT', client.id, null)).status, 401);
    for (const bodyless of [
      {},
      { kind: 'SMS', id: client.id },
      { kind: 'CLIENT' },
      { kind: 'CLIENT', id: client.id, text: 'custom' },
    ])
      assert.equal((await api('POST', '/whatsapp/messages', bodyless)).status, 400, JSON.stringify(bodyless));
    // A company with no country reads a local number as unknown and asks for the + code.
    await db.company.update({ where: { id: company.id }, data: { country: null } });
    const local = await compose('CLIENT', client.id);
    assert.equal(local.status, 409);
    assert.match(local.data.message, /no country code/);
    await db.company.update({ where: { id: company.id }, data: { country: 'AE' } });
  });
});
