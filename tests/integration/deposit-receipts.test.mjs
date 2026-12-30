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
const password = `Deposit-receipts-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  admin,
  cookie,
  worker;
const delivered = [];
async function api(method, path, body) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body) {
  const result = await api(method, path, body);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 400)}`,
  );
  return result.data;
}
const receipts = (depositId) =>
  db.outboxEvent.findMany({
    where: {
      companyId: company.id,
      type: 'deposit.receipt_requested',
      payload: { path: ['depositId'], equals: depositId },
    },
  });
async function deliver(event) {
  const before = delivered.length;
  // The API process stamps availableAt with its own clock; claim no earlier than the stamp.
  await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime()) + 1000), event.id);
  return {
    message: delivered.length > before ? delivered.at(-1) : null,
    event: await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } }),
  };
}

before(async () => {
  company = await db.company.create({
    data: { name: `Deposit receipts ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  admin = await db.user.create({
    data: {
      name: `dr-admin ${suffix}`,
      role: 'ADMIN',
      companyId: company.id,
      passwordHash: await hashPassword(password),
      email: `dr-admin-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Deposit receipts API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Deposit receipts API readiness failed: ${logs}`);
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

test('deposit receipts', async (t) => {
  let client, quote;
  await t.test('a deposit on a quote sends the client the receipt template and the deposit as recorded', async () => {
    client = await ok('POST', '/clients', { name: `Mira Shah ${suffix}`, email: `mira-dr-${suffix}@example.invalid` });
    quote = await ok('POST', '/quotes', {
      clientId: client.id,
      title: `Patio ${suffix}`,
      lineItems: [{ name: 'Patio', quantity: 1, unitPriceCents: 50000 }],
      deposit: { kind: 'FIXED', value: 10000 },
    });
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'approve' });
    const key = randomUUID();
    const deposit = await ok('POST', `/quotes/${quote.id}/deposits`, {
      amountCents: 10000,
      method: 'BANK_TRANSFER',
      reference: 'NEFT 42',
      receivedAt: '2026-10-18T05:00:00.000Z',
      idempotencyKey: key,
    });
    assert.equal(
      (
        await ok('POST', `/quotes/${quote.id}/deposits`, {
          amountCents: 10000,
          method: 'BANK_TRANSFER',
          reference: 'NEFT 42',
          receivedAt: '2026-10-18T05:00:00.000Z',
          idempotencyKey: key,
        })
      ).id,
      deposit.id,
    );
    const events = await receipts(deposit.id);
    assert.equal(events.length, 1, 'one receipt, however often the deposit is retried');
    const { message } = await deliver(events[0]);
    assert.deepEqual(
      [message.to, message.subject],
      [[client.email], `Payment of INR 100.00 received by Deposit receipts ${suffix}`],
    );
    assert.equal(
      message.text,
      [
        `Hi Mira Shah ${suffix},`,
        '',
        'Thank you for your payment of INR 100.00.',
        '',
        `Deposit receipts ${suffix} recorded a deposit of INR 100.00 by Bank transfer on 2026-10-18.`,
        `It is a deposit for quote #${quote.number} and will count toward its invoice.`,
        'Reference: NEFT 42',
        'This records an offline payment; this application did not charge a payment method.',
      ].join('\n'),
    );
    const listed = (await ok('GET', `/clients/${client.id}/communications`)).items.find(
      (item) => item.type === 'deposit.receipt_requested',
    );
    assert.deepEqual([listed.reference.kind, listed.reference.id], ['QUOTE', quote.id]);
  });

  await t.test('client credit says it is held on the account; a saved receipt template opens it', async () => {
    await ok('PUT', '/email-templates/RECEIPT', {
      subject: 'Receipt: {{amount}}',
      body: 'Dear {{client_name}}, we received {{amount}} ({{payment_method}}) on {{payment_date}}.',
    });
    const credit = await ok('POST', `/clients/${client.id}/deposits`, {
      amountCents: 2500,
      method: 'CASH',
      receivedAt: '2026-10-17T20:00:00.000Z',
      idempotencyKey: randomUUID(),
    });
    const { message } = await deliver((await receipts(credit.id))[0]);
    assert.equal(message.subject, 'Receipt: INR 25.00');
    assert.match(
      message.text,
      new RegExp(`^Dear Mira Shah ${suffix}, we received INR 25\\.00 \\(Cash\\) on 2026-10-18\\.\\n\\n`),
      'the company-local day (Asia/Kolkata)',
    );
    assert.match(message.text, /It is held as credit on your account for future invoices\.\n/);
    assert.doesNotMatch(message.text, /Reference:/);
    const listed = (await ok('GET', `/clients/${client.id}/communications`)).items.filter(
      (item) => item.type === 'deposit.receipt_requested',
    );
    assert.deepEqual(listed.map((item) => item.reference.kind).sort(), ['CLIENT', 'QUOTE']);
  });

  await t.test(
    'a deposit voided before its receipt goes out is not receipted; a client without email is told nothing',
    async () => {
      const mistake = await ok('POST', `/clients/${client.id}/deposits`, {
        amountCents: 1000,
        method: 'CHECK',
        idempotencyKey: randomUUID(),
      });
      await ok('POST', `/deposits/${mistake.id}/void`, { reason: 'RECORDED_IN_ERROR' });
      const { message, event } = await deliver((await receipts(mistake.id))[0]);
      assert.equal(message, null);
      assert.deepEqual([event.status, event.lastError], ['NEEDS_CONFIGURATION', 'DEPOSIT_VOIDED']);
      const quiet = await ok('POST', '/clients', { name: `No email ${suffix}`, phone: '+91 90000 00000' });
      const held = await ok('POST', `/clients/${quiet.id}/deposits`, {
        amountCents: 1000,
        method: 'CASH',
        idempotencyKey: randomUUID(),
      });
      const silent = await deliver((await receipts(held.id))[0]);
      assert.deepEqual(
        [silent.message, silent.event.status, silent.event.lastError],
        [null, 'NEEDS_CONFIGURATION', 'CLIENT_EMAIL_MISSING_OR_INVALID'],
        'as for payment receipts',
      );
    },
  );
});
