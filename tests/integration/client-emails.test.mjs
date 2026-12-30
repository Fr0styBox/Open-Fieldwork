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
const password = `Client-emails-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users,
  cookies = {},
  clients = {},
  contacts = {},
  worker;
const delivered = [];
async function api(method, path, body, cookie = cookies.admin, headers = {}) {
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
async function ok(method, path, body, cookie = cookies.admin) {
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
async function deliver(eventId) {
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: eventId } });
  assert.equal(await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), event.id), true);
  return {
    message: delivered[delivered.length - 1],
    event: await db.outboxEvent.findUniqueOrThrow({ where: { id: eventId } }),
  };
}
const portalToken = (url) => new URLSearchParams(new URL(url).hash.slice(1)).get('token');
const linkIn = (text) => text.match(/https?:\/\/\S+\/portal#token=[A-Za-z0-9_-]+/)?.[0];

before(async () => {
  company = await db.company.create({
    data: { name: `Client emails verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({
    data: { name: `Other company ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  users = {
    admin: await user('ce-admin', 'ADMIN'),
    office: await user('ce-office', 'OFFICE'),
    quiet: await user('ce-quiet', 'OFFICE'),
    reader: await user('ce-reader', 'OFFICE'),
    field: await user('ce-field', 'FIELD'),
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
    if (server.exitCode !== null) throw new Error(`Client emails API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Client emails API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
  const manager = {
    requests: 'EDIT',
    quotes: 'EDIT',
    jobs: 'EDIT',
    invoices: 'EDIT',
    schedule: 'EDIT_ALL',
    timesheets: 'OWN',
    showPricing: true,
    payments: true,
    jobCosting: false,
    reports: false,
  };
  // One office user without Client communications, and one who can only view clients.
  await ok('PUT', `/users/${users.quiet.id}/permissions`, {
    permissions: { ...manager, clients: 'EDIT', clientCommunications: false },
  });
  await ok('PUT', `/users/${users.reader.id}/permissions`, {
    permissions: { ...manager, clients: 'VIEW', clientCommunications: true },
  });
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
  clients.main = await ok('POST', '/clients', {
    name: `Email client ${suffix}`,
    email: `ce-main-${suffix}@example.invalid`,
  });
  contacts.billing = await ok('POST', `/clients/${clients.main.id}/contacts`, {
    name: 'Accounts',
    email: `ce-accounts-${suffix}@example.invalid`,
    isBillingContact: true,
  });
  contacts.site = await ok('POST', `/clients/${clients.main.id}/contacts`, {
    name: 'Site lead',
    phone: '+91 90000 00000',
  });
  contacts.former = await ok('POST', `/clients/${clients.main.id}/contacts`, {
    name: 'Former',
    email: `ce-former-${suffix}@example.invalid`,
  });
  await db.clientContact.update({ where: { id: contacts.former.id }, data: { active: false } });
  clients.silent = await ok('POST', '/clients', { name: `No email client ${suffix}` });
  clients.neighbour = await ok('POST', '/clients', {
    name: `Neighbour ${suffix}`,
    email: `ce-neighbour-${suffix}@example.invalid`,
  });
  contacts.neighbour = await ok('POST', `/clients/${clients.neighbour.id}/contacts`, {
    name: 'Neighbour contact',
    email: `ce-nc-${suffix}@example.invalid`,
  });
  clients.foreign = await db.client.create({
    data: { companyId: other.id, name: `Foreign client ${suffix}`, email: `ce-foreign-${suffix}@example.invalid` },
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

// Docs/features/client-lifecycle.md.
test('clients: login emails and general emails', async (t) => {
  await t.test('the login email carries a working client hub link and replaces earlier links', async () => {
    const copied = await ok('POST', `/clients/${clients.main.id}/portal-access`, {});
    const earlier = { 'x-portal-token': portalToken(copied.url) };
    assert.equal(
      (await api('GET', '/portal', undefined, null, earlier)).status,
      200,
      'the copied link works before the email',
    );
    const queued = await ok('POST', `/clients/${clients.main.id}/portal-login-email`, {}, cookies.office);
    assert.deepEqual([queued.queued, queued.to], [true, `ce-main-${suffix}@example.invalid`]);
    const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: queued.eventId } });
    assert.deepEqual(
      [event.type, event.payload],
      [
        'portal.login_email',
        { clientId: clients.main.id, email: `ce-main-${suffix}@example.invalid`, senderId: users.office.id },
      ],
      'the outbox holds no token; the sender is kept for the Reply-To',
    );
    assert.equal(
      (await api('GET', '/portal', undefined, null, earlier)).status,
      200,
      'the link is only replaced when the email is composed',
    );
    const { message, event: sent } = await deliver(queued.eventId);
    assert.equal(sent.status, 'DELIVERED_LOCAL');
    assert.deepEqual(
      [message.to, message.subject],
      [[`ce-main-${suffix}@example.invalid`], `Your client hub with ${company.name}`],
    );
    assert.match(message.text, new RegExp(`^Hi Email client ${suffix},`));
    const link = linkIn(message.text);
    assert.ok(link?.startsWith('http://localhost:3100/portal#token='), message.text);
    const portal = await api('GET', '/portal', undefined, null, { 'x-portal-token': portalToken(link) });
    assert.deepEqual(
      [portal.status, portal.data.client.id],
      [200, clients.main.id],
      'the emailed link opens the client hub',
    );
    assert.equal((await api('GET', '/portal', undefined, null, earlier)).status, 401, 'the earlier link stops working');
    const access = await db.portalAccess.findMany({
      where: { clientId: clients.main.id },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      access.map((row) => row.revokedAt === null),
      [false, true],
      'one active link per client',
    );
    const until = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(access[1].expiresAt);
    assert.ok(message.text.includes(`This link works until ${until}.`), 'the expiry day in the company time zone');
    const audit = await db.auditLog.findFirst({
      where: { companyId: company.id, action: 'client.portal_login_email_requested', entityId: clients.main.id },
    });
    assert.deepEqual([audit.actorId, audit.metadata.eventId], [users.office.id, queued.eventId]);
  });

  await t.test("a login email needs the client's email, client editing and Client communications", async () => {
    const missing = await api('POST', `/clients/${clients.silent.id}/portal-login-email`, {});
    assert.deepEqual([missing.status, missing.data.code], [409, 'CLIENT_EMAIL_MISSING']);
    assert.equal((await api('POST', `/clients/${clients.main.id}/portal-login-email`, {}, cookies.quiet)).status, 403);
    assert.equal(
      (await api('POST', `/clients/${clients.main.id}/portal-login-email`, {}, cookies.reader)).status,
      403,
      'viewing clients is not enough',
    );
    assert.equal((await api('POST', `/clients/${clients.main.id}/portal-login-email`, {}, cookies.field)).status, 403);
    assert.equal((await api('POST', `/clients/${clients.foreign.id}/portal-login-email`, {})).status, 404);
    assert.equal(
      (await api('POST', `/clients/${clients.main.id}/portal-login-email`, { subject: 'Custom' })).status,
      400,
      'it cannot be customized',
    );
    assert.equal(await db.outboxEvent.count({ where: { companyId: company.id, type: 'portal.login_email' } }), 1);
  });

  await t.test(
    'a login email for a client whose email was removed needs configuration and leaves the link alone',
    async () => {
      const before = await ok('POST', `/clients/${clients.neighbour.id}/portal-access`, {});
      const queued = await ok('POST', `/clients/${clients.neighbour.id}/portal-login-email`, {});
      await db.client.update({ where: { id: clients.neighbour.id }, data: { email: null } });
      const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: queued.eventId } });
      await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), event.id);
      const after = await db.outboxEvent.findUniqueOrThrow({ where: { id: queued.eventId } });
      assert.deepEqual([after.status, after.lastError], ['NEEDS_CONFIGURATION', 'CLIENT_EMAIL_MISSING_OR_INVALID']);
      assert.equal(
        (await api('GET', '/portal', undefined, null, { 'x-portal-token': portalToken(before.url) })).status,
        200,
      );
      await db.client.update({
        where: { id: clients.neighbour.id },
        data: { email: `ce-neighbour-${suffix}@example.invalid` },
      });
      // A changed address is not emailed: the history shows the address staff asked for.
      const changed = await ok('POST', `/clients/${clients.neighbour.id}/portal-login-email`, {});
      await db.client.update({
        where: { id: clients.neighbour.id },
        data: { email: `ce-moved-${suffix}@example.invalid` },
      });
      await worker.runOnce(new Date(Date.now() + 1000), changed.eventId);
      const refused = await db.outboxEvent.findUniqueOrThrow({ where: { id: changed.eventId } });
      assert.deepEqual([refused.status, refused.lastError], ['NEEDS_CONFIGURATION', 'CLIENT_EMAIL_CHANGED']);
      assert.equal(
        (await api('GET', '/portal', undefined, null, { 'x-portal-token': portalToken(before.url) })).status,
        200,
      );
      await db.client.update({
        where: { id: clients.neighbour.id },
        data: { email: `ce-neighbour-${suffix}@example.invalid` },
      });
    },
  );

  await t.test('a general email goes to the client and the chosen contacts, signed with the company name', async () => {
    const queued = await ok(
      'POST',
      `/clients/${clients.main.id}/email`,
      {
        subject: '  Gate code update ',
        message: ' The new gate code is 2468.\nThanks! ',
        contactIds: [contacts.billing.id, contacts.billing.id],
      },
      cookies.office,
    );
    assert.deepEqual(queued.recipients, [`ce-main-${suffix}@example.invalid`, `ce-accounts-${suffix}@example.invalid`]);
    const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: queued.eventId } });
    assert.deepEqual(
      [event.type, event.payload.subject, event.payload.message],
      ['client.general_email', 'Gate code update', 'The new gate code is 2468.\nThanks!'],
    );
    const { message } = await deliver(queued.eventId);
    assert.deepEqual(
      [message.to, message.subject, message.text],
      [queued.recipients, 'Gate code update', `The new gate code is 2468.\nThanks!\n\n${company.name}`],
    );
    const contactOnly = await ok('POST', `/clients/${clients.main.id}/email`, {
      subject: 'Invoice copy',
      message: 'Attached separately.',
      includeClient: false,
      contactIds: [contacts.billing.id],
    });
    assert.deepEqual(contactOnly.recipients, [`ce-accounts-${suffix}@example.invalid`]);
    const audit = await db.auditLog.findFirst({
      where: { companyId: company.id, action: 'client.email_requested', entityId: clients.main.id },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      [audit.actorId, audit.metadata.recipients, audit.metadata.subject],
      [users.office.id, 2, 'Gate code update'],
    );
  });

  await t.test(
    'general emails refuse empty text, unknown, inactive or emailless contacts, and clients without an address',
    async () => {
      const send = (body, cookie, clientId = clients.main.id) =>
        api('POST', `/clients/${clientId}/email`, body, cookie);
      const valid = { subject: 'Hello', message: 'A note.' };
      assert.deepEqual(
        await Promise.all(
          [
            { ...valid, subject: ' ' },
            { ...valid, message: '' },
            { ...valid, subject: 'Two\nlines' },
            { ...valid, subject: 'x'.repeat(201) },
            { ...valid, message: 'x'.repeat(5001) },
            { ...valid, cc: 'x' },
          ].map(async (body) => (await send(body)).status),
        ),
        [400, 400, 400, 400, 400, 400],
      );
      assert.equal(
        (await send({ ...valid, contactIds: [contacts.site.id] })).status,
        400,
        'a contact without an email',
      );
      assert.equal((await send({ ...valid, contactIds: [contacts.former.id] })).status, 400, 'an inactive contact');
      assert.equal(
        (await send({ ...valid, contactIds: [contacts.neighbour.id] })).status,
        400,
        "another client's contact",
      );
      const none = await send(valid, cookies.admin, clients.silent.id);
      assert.deepEqual([none.status, none.data.code], [409, 'NO_RECIPIENTS']);
      assert.equal((await send({ ...valid, includeClient: false })).status, 409, 'no recipient chosen');
      assert.equal((await send(valid, cookies.quiet)).status, 403);
      assert.equal((await send(valid, cookies.reader)).status, 201, 'Client communications is enough');
      assert.equal((await send(valid, cookies.field)).status, 403);
      assert.equal((await send(valid, cookies.admin, clients.foreign.id)).status, 404);
    },
  );

  await t.test("both emails appear on the client's Communication tab, and not on other clients", async () => {
    const result = await ok('GET', `/clients/${clients.main.id}/communications`);
    const types = result.items.map((item) => item.type);
    assert.deepEqual(types, [
      'client.general_email',
      'client.general_email',
      'client.general_email',
      'portal.login_email',
    ]);
    const general = result.items.find((item) => item.subject === 'Gate code update');
    assert.deepEqual(
      [general.status, general.reference.kind, general.recipients],
      ['DELIVERED_LOCAL', 'CLIENT', [`ce-main-${suffix}@example.invalid`, `ce-accounts-${suffix}@example.invalid`]],
    );
    const login = result.items.find((item) => item.type === 'portal.login_email');
    assert.deepEqual(
      [login.status, login.reference.kind, login.subject, login.recipients],
      ['DELIVERED_LOCAL', 'CLIENT', null, [`ce-main-${suffix}@example.invalid`]],
    );
    assert.equal(result.lastSent.subject, 'Gate code update', 'the latest captured email');
    const neighbour = await ok('GET', `/clients/${clients.neighbour.id}/communications`);
    assert.deepEqual(
      neighbour.items.map((item) => [item.type, item.status, item.error]),
      [
        ['portal.login_email', 'NEEDS_CONFIGURATION', 'CLIENT_EMAIL_CHANGED'],
        ['portal.login_email', 'NEEDS_CONFIGURATION', 'CLIENT_EMAIL_MISSING_OR_INVALID'],
      ],
    );
  });
});
