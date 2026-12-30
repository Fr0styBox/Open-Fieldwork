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
const password = `Email-copy-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users = {},
  cookies = {},
  worker,
  client;
const delivered = [];
async function api(method, path, body, cookie = cookies.admin) {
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
async function deliver(id) {
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id } });
  const before = delivered.length;
  await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime()) + 1000), id);
  assert.equal((await db.outboxEvent.findUniqueOrThrow({ where: { id } })).status, 'DELIVERED_LOCAL');
  assert.equal(delivered.length, before + 1);
  return { message: delivered.at(-1), event };
}
const latest = (type, path, value) =>
  db.outboxEvent.findFirstOrThrow({
    where: { companyId: company.id, type, payload: { path: [path], equals: value } },
    orderBy: { createdAt: 'desc' },
  });
const newQuote = (title) =>
  ok('POST', '/quotes', {
    clientId: client.id,
    title: `${title} ${suffix}`,
    lineItems: [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 4000 }],
  });
async function newInvoice(title, cookie = cookies.admin) {
  const job = await ok(
    'POST',
    '/jobs',
    {
      clientId: client.id,
      title: `${title} ${suffix}`,
      lineItems: [{ name: 'Mow', quantity: 1, unitPriceCents: 3000 }],
    },
    cookie,
  );
  return { job, invoice: await ok('POST', `/jobs/${job.id}/invoice`, {}, cookie) };
}

before(async () => {
  company = await db.company.create({
    data: { name: `Email copy ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  for (const [key, role] of [
    ['admin', 'ADMIN'],
    ['office', 'OFFICE'],
  ])
    users[key] = await db.user.create({
      data: {
        name: `${key} ${suffix}`,
        role,
        companyId: company.id,
        passwordHash,
        email: `${key}-copy-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Email copy API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Email copy API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
  process.env.MAIL_MODE = 'local';
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  const { DocumentsService } = require('../../apps/api/dist/documents/documents.service.js');
  worker = new CommunicationsService(
    db,
    {
      config: { enabled: true },
      deliver: async (message) => {
        delivered.push(message);
        return { destination: 'TEST_CAPTURE' };
      },
    },
    undefined,
    undefined,
    new DocumentsService(db),
  );
  client = await ok('POST', '/clients', { name: `Ravi Menon ${suffix}`, email: `ravi-copy-${suffix}@example.invalid` });
});
after(async () => {
  if (company)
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

test('Send me a copy', async (t) => {
  await t.test('a quote sent with a copy blind-copies the sender; one sent without carries no copy', async () => {
    const quote = await newQuote('Copied quote');
    assert.equal(
      (await api('POST', `/quotes/${quote.id}/transition`, { action: 'archive', copyToSender: true })).status,
      400,
      'a copy goes with sending',
    );
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send', copyToSender: true }, cookies.office);
    const queued = await latest('quote.send_requested', 'quoteId', quote.id);
    assert.equal(queued.payload.copyToId, users.office.id);
    const { message } = await deliver(queued.id);
    assert.deepEqual(
      [message.to, message.bcc],
      [[client.email], [users.office.email]],
      'the client sees only their own address',
    );
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'quote.send', entityId: quote.id },
    });
    assert.equal(audit.metadata.copyToSender, true);
    const plain = await newQuote('Plain quote');
    await ok('POST', `/quotes/${plain.id}/transition`, { action: 'send' });
    const sent = await latest('quote.send_requested', 'quoteId', plain.id);
    assert.equal(sent.payload.copyToId, undefined);
    assert.equal((await deliver(sent.id)).message.bcc, undefined);
  });

  await t.test('Issue invoice and Email invoice for one invoice copy the sender; a batch cannot', async () => {
    const { invoice } = await newInvoice('Issued copy');
    await ok('POST', `/invoices/${invoice.id}/issue`, { copyToSender: true });
    const issued = await deliver((await latest('invoice.send_requested', 'invoiceId', invoice.id)).id);
    assert.deepEqual(issued.message.bcc, [users.admin.email]);
    const input = { method: 'EMAIL', attachPdf: false, copyToSender: true, invoiceIds: [invoice.id] };
    const preview = await ok('POST', '/invoice-deliveries/preview', input, cookies.office);
    const result = await ok(
      'POST',
      '/invoice-deliveries',
      { ...input, previewToken: preview.previewToken, idempotencyKey: `copy-${suffix}` },
      cookies.office,
    );
    const emailed = await deliver(result.items[0].outboxEventId);
    assert.deepEqual([emailed.message.to, emailed.message.bcc], [[client.email], [users.office.email]]);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'invoice.delivery_queued', entityId: invoice.id },
      orderBy: { createdAt: 'desc' },
    });
    assert.equal(audit.metadata.copyToSender, true);
    const { invoice: second } = await newInvoice('Second copy');
    const both = await api('POST', '/invoice-deliveries/preview', { ...input, invoiceIds: [invoice.id, second.id] });
    assert.deepEqual([both.status, both.data.message], [400, 'A copy can be sent to you when one invoice is emailed']);
  });

  await t.test('a job follow-up sent with a copy blind-copies the sender', async () => {
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      title: `Follow-up copy ${suffix}`,
      lineItems: [{ name: 'Mow', quantity: 1, unitPriceCents: 3000 }],
    });
    const sent = await ok('POST', `/jobs/${job.id}/follow-ups`, { survey: false, copyToSender: true }, cookies.office);
    const { message } = await deliver(sent.outboxId);
    assert.deepEqual([message.to, message.bcc], [[client.email], [users.office.email]]);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'job.follow_up_queued', entityId: job.id },
    });
    assert.equal(audit.metadata.copyToSender, true);
    assert.equal((await api('POST', `/jobs/${job.id}/follow-ups`, { survey: false, copyToSender: 'yes' })).status, 400);
  });

  await t.test(
    "the copy goes to the sender's address when the email is sent: none after they leave, none twice",
    async () => {
      const quote = await newQuote('Changed address');
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send', copyToSender: true }, cookies.office);
      await db.user.update({ where: { id: users.office.id }, data: { email: `office-new-${suffix}@example.invalid` } });
      assert.deepEqual((await deliver((await latest('quote.send_requested', 'quoteId', quote.id)).id)).message.bcc, [
        `office-new-${suffix}@example.invalid`,
      ]);
      const left = await newQuote('Sender left');
      await ok('POST', `/quotes/${left.id}/transition`, { action: 'send', copyToSender: true }, cookies.office);
      await db.user.update({ where: { id: users.office.id }, data: { active: false } });
      assert.equal(
        (await deliver((await latest('quote.send_requested', 'quoteId', left.id)).id)).message.bcc,
        undefined,
        'the email still goes to the client',
      );
      await db.user.update({ where: { id: users.office.id }, data: { active: true, email: users.office.email } });
      // A sender who is also the client's address receives the email once.
      const own = await ok('POST', '/clients', { name: `Own address ${suffix}`, email: users.admin.email });
      const ownQuote = await ok('POST', '/quotes', {
        clientId: own.id,
        title: `Own ${suffix}`,
        lineItems: [{ name: 'Hedge', quantity: 1, unitPriceCents: 100 }],
      });
      await ok('POST', `/quotes/${ownQuote.id}/transition`, { action: 'send', copyToSender: true });
      const once = await deliver((await latest('quote.send_requested', 'quoteId', ownQuote.id)).id);
      assert.deepEqual([once.message.to, once.message.bcc], [[users.admin.email], undefined]);
    },
  );
});
