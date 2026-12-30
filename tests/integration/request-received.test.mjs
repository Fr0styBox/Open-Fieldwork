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
const password = `Request-received-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  admin,
  cookie,
  worker,
  form;
const delivered = [];
async function api(method, path, body, session = cookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      ...(session ? { Cookie: session } : {}),
      ...headers,
    },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, session = cookie, headers = {}) {
  const result = await api(method, path, body, session, headers);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 400)}`,
  );
  return result.data;
}
const contact = (extra = {}) => ({
  firstName: 'Mira',
  lastName: 'Shah',
  email: `mira-${suffix}@example.invalid`,
  phone: '+91 90000 40000',
  address: '7 Synthetic Road',
  city: 'Pune',
  postalCode: '411001',
  ...extra,
});
const submit = (body = {}) =>
  api(
    'POST',
    `/public/request-forms/${form.slug}/submissions`,
    {
      contact: contact(),
      consent: true,
      answers: { describe: 'Trim the front hedge.' },
      idempotencyKey: randomUUID(),
      ...body,
    },
    null,
    { 'X-Forwarded-For': `10.9.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}` },
  );
const received = (requestId) =>
  db.outboxEvent.findMany({
    where: {
      companyId: company.id,
      type: 'request.received_confirmation',
      payload: { path: ['requestId'], equals: requestId },
    },
  });
async function deliver(event) {
  assert.equal(await worker.runOnce(new Date(Date.now() + 1000), event.id), true);
  return delivered.at(-1);
}

before(async () => {
  company = await db.company.create({
    data: { name: `Request received ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  admin = await db.user.create({
    data: {
      name: `rr-admin ${suffix}`,
      role: 'ADMIN',
      companyId: company.id,
      passwordHash: await hashPassword(password),
      email: `rr-admin-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Request received API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Request received API readiness failed: ${logs}`);
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: admin.email, password }),
  });
  assert.equal(response.status, 201);
  cookie = response.headers.get('set-cookie').split(';')[0];
  process.env.MAIL_MODE = 'local';
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
  form = await ok('POST', '/request-forms', {
    title: `Hedge request ${suffix}`,
    pages: false,
    active: true,
    isDefault: true,
    sections: [
      {
        id: 'details',
        title: 'Details',
        questions: [{ id: 'describe', type: 'LONG', label: 'What would you like done?', required: true }],
      },
    ],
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

test('the client is told their request arrived', async (t) => {
  await t.test(
    'an online form request emails the client the built-in confirmation, beside the staff notice',
    async () => {
      const result = await submit();
      assert.equal(result.status, 201, JSON.stringify(result.data));
      const request = await db.serviceRequest.findFirstOrThrow({
        where: { companyId: company.id, client: { email: `mira-${suffix}@example.invalid` } },
        orderBy: { createdAt: 'desc' },
      });
      const [event] = await received(request.id);
      assert.ok(event, 'queued with the request');
      assert.equal(
        await db.outboxEvent.count({
          where: {
            companyId: company.id,
            type: 'request.form_submitted',
            payload: { path: ['requestId'], equals: request.id },
          },
        }),
        1,
        'the staff notice is unchanged',
      );
      const message = await deliver(event);
      assert.deepEqual(message.to, [`mira-${suffix}@example.invalid`]);
      assert.equal(message.subject, `Request received ${suffix} received your request`);
      assert.equal(message.text.split('\n')[0], 'Hi Mira Shah,');
      assert.match(
        message.text,
        new RegExp(
          `Thank you for your request\\. Request received ${suffix} has received it and will be in touch soon\\.\\n\\nRequest: Hedge request ${suffix}\\nReceived: \\d{1,2} \\w+ 20\\d\\d$`,
        ),
      );
      // It is listed with the client's communications.
      const listed = await ok('GET', `/clients/${request.clientId}/communications`);
      const item = listed.items.find((row) => row.type === 'request.received_confirmation');
      assert.ok(item, JSON.stringify(listed.items.map((row) => row.type)));
      assert.deepEqual([item.reference.kind, item.reference.id], ['REQUEST', request.id]);
    },
  );

  await t.test('a saved template opens the next confirmation; without an email address nothing is queued', async () => {
    await ok('PUT', '/email-templates/REQUEST_RECEIVED', {
      subject: 'We have your request, {{client_name}}',
      body: 'Hello {{client_name}}, {{company_name}} received "{{request_title}}".',
    });
    assert.equal(
      (await api('PUT', '/email-templates/REQUEST_RECEIVED', { subject: 'Total {{document_total}}', body: 'x' }))
        .status,
      400,
      'variables of other kinds are refused',
    );
    await submit({ contact: contact({ email: `mira-two-${suffix}@example.invalid`, address: '9 Synthetic Road' }) });
    const request = await db.serviceRequest.findFirstOrThrow({
      where: { companyId: company.id, client: { email: `mira-two-${suffix}@example.invalid` } },
    });
    const message = await deliver((await received(request.id))[0]);
    assert.equal(message.subject, 'We have your request, Mira Shah');
    assert.match(
      message.text,
      new RegExp(
        `^Hello Mira Shah, Request received ${suffix} received "Hedge request ${suffix}"\\.\\n\\nRequest: Hedge request ${suffix}`,
      ),
    );
    const before = await db.outboxEvent.count({
      where: { companyId: company.id, type: 'request.received_confirmation' },
    });
    const noEmail = await submit({
      contact: contact({ email: '', firstName: 'Phone', lastName: `Only ${suffix}`, address: '11 Synthetic Road' }),
    });
    assert.equal(noEmail.status, 201, JSON.stringify(noEmail.data));
    assert.equal(
      await db.outboxEvent.count({ where: { companyId: company.id, type: 'request.received_confirmation' } }),
      before,
      'no address, no confirmation',
    );
  });

  await t.test('a request from the client hub is confirmed too; one staff create is not', async () => {
    const client = await ok('POST', '/clients', {
      name: `Hub client ${suffix}`,
      email: `hub-${suffix}@example.invalid`,
    });
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    const token = new URL(link.url).hash.replace('#token=', '');
    const created = await ok('POST', '/portal/requests', { title: 'Gutter cleaning' }, null, {
      'x-portal-token': token,
    });
    const message = await deliver((await received(created.id))[0]);
    assert.deepEqual(
      [message.to, message.subject],
      [[`hub-${suffix}@example.invalid`], 'We have your request, Hub client ' + suffix],
    );
    assert.match(message.text, /Request: Gutter cleaning/);
    const staff = await ok('POST', '/requests', { clientId: client.id, title: 'Phoned in: fence repair' });
    assert.deepEqual(await received(staff.id), [], 'staff record requests themselves');
    const quiet = await ok('POST', '/clients', { name: `Hub no email ${suffix}`, phone: '+91 90000 00000' });
    const quietLink = await ok('POST', `/clients/${quiet.id}/portal-access`, {});
    const quietRequest = await ok('POST', '/portal/requests', { title: 'Window cleaning' }, null, {
      'x-portal-token': new URL(quietLink.url).hash.replace('#token=', ''),
    });
    assert.deepEqual(await received(quietRequest.id), [], 'no address, no confirmation');
  });

  await t.test('a confirmation whose address was removed before it went out is not sent', async () => {
    await submit({ contact: contact({ email: `mira-three-${suffix}@example.invalid`, address: '13 Synthetic Road' }) });
    const request = await db.serviceRequest.findFirstOrThrow({
      where: { companyId: company.id, client: { email: `mira-three-${suffix}@example.invalid` } },
    });
    const [event] = await received(request.id);
    await db.client.update({ where: { id: request.clientId }, data: { email: null } });
    assert.equal(await worker.runOnce(new Date(Date.now() + 1000), event.id), true);
    const after = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    assert.deepEqual(
      [after.status, after.lastError],
      ['NEEDS_CONFIGURATION', 'CLIENT_EMAIL_MISSING_OR_INVALID'],
      'an address removed before sending',
    );
  });
});
