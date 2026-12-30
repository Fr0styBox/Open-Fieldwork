import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// MAIL_MODE=ses (docs/features/mail-delivery.md): the Amazon SES API with the instance role. The outbox worker runs
// in this process with the real adapter and nodemailer's SES transport, but a fake SESv2 client: nothing reaches AWS. The
// spawned API (for the HTTP side) runs with mail disabled, so its own worker sends nothing either.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const { LocalMailAdapter, sesTransport } = require('../../apps/api/dist/communications/local-mail.adapter.js');
const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
const { RemindersService } = require('../../apps/api/dist/reminders/reminders.service.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Ses-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
const sesEnv = [
  'MAIL_MODE',
  'SES_REGION',
  'MAIL_FROM',
  'MAIL_SYSTEM_FROM',
  'MAIL_ALLOWED_RECIPIENT_DOMAINS',
  'MAIL_SEND_FROM',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'SMTP_USER',
  'SMTP_PASSWORD',
];
const saved = Object.fromEntries(sesEnv.map((key) => [key, process.env[key]]));
const sendFrom = new Date(Date.now() - 60 * 60_000);
let server,
  logs = '',
  company,
  admin,
  adminCookie,
  allowed,
  outside,
  worker,
  mail;
// The fake SES: each call is recorded; the next answer can be an error.
const calls = [];
let failures = [];
const fakeSes = {
  config: { region: async () => 'ap-south-1' },
  send: async (command) => {
    calls.push(command.input);
    const failure = failures.shift();
    if (failure)
      throw Object.assign(new Error('synthetic SES failure'), {
        name: failure,
        $metadata: { httpStatusCode: failure === 'MessageRejected' ? 400 : 429 },
      });
    return { MessageId: `0109019a-synthetic-${calls.length}` };
  },
};
async function api(method, path, body, cookie = adminCookie) {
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
async function ok(method, path, body) {
  const result = await api(method, path, body);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
  );
  return result.data;
}
async function sentQuote(client, title) {
  const quote = await ok('POST', '/quotes', {
    clientId: client.id,
    title: `${title} ${suffix}`,
    lineItems: [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 4500 }],
  });
  await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
  const event = await db.outboxEvent.findFirstOrThrow({
    where: { companyId: company.id, type: 'quote.send_requested', payload: { path: ['quoteId'], equals: quote.id } },
  });
  return { quote, event };
}
const claimableAt = (event) => new Date(Math.max(Date.now(), event.availableAt.getTime()));
const rawOf = (input) => Buffer.from(input.Content.Raw.Data).toString('utf8');

before(async () => {
  company = await db.company.create({
    data: { name: `SES verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  admin = await db.user.create({
    data: {
      name: 'ses-admin',
      role: 'ADMIN',
      companyId: company.id,
      active: true,
      passwordHash: await hashPassword(password),
      email: `ses-admin-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`SES API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, logs);
  const login = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: admin.email, password }),
  });
  assert.equal(login.status, 201);
  adminCookie = login.headers.get('set-cookie').split(';')[0];
  allowed = await ok('POST', '/clients', { name: `SES client ${suffix}`, email: `ses-${suffix}@example.invalid` });
  outside = await ok('POST', '/clients', {
    name: `Outside client ${suffix}`,
    email: `outside-${suffix}@real-client.example`,
  });
  for (const key of sesEnv) delete process.env[key];
  Object.assign(process.env, {
    MAIL_MODE: 'ses',
    SES_REGION: 'ap-south-1',
    MAIL_FROM: 'Open Fieldwork <no-reply@open-fieldwork.example>',
    MAIL_ALLOWED_RECIPIENT_DOMAINS: 'example.invalid',
    MAIL_SEND_FROM: sendFrom.toISOString(),
  });
  mail = new LocalMailAdapter();
  assert.deepEqual([mail.config.enabled, mail.config.mode, mail.config.region], [true, 'SES_API', 'ap-south-1']);
  mail.transport = sesTransport(fakeSes);
  worker = new CommunicationsService(db, mail, undefined, new RemindersService(db));
});
after(async () => {
  for (const key of sesEnv)
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: company.id, status: { in: ['PENDING', 'NEEDS_CONFIGURATION'] } },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

test('SES API: one send per email, recorded as delivered, allowlisted, held backlog, classified failures', async (t) => {
  await t.test('a quote email goes to SES once, as written, and is recorded as DELIVERED', async () => {
    const { quote, event } = await sentQuote(allowed, 'SES quote');
    const before = calls.length;
    assert.equal(await worker.runOnce(claimableAt(event), event.id), true);
    const stored = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    assert.deepEqual([stored.status, stored.lastError, stored.attempts], ['DELIVERED', null, 1]);
    assert.equal(calls.length, before + 1, 'exactly one SendEmail');
    const input = calls.at(-1),
      raw = rawOf(input);
    assert.deepEqual(input.Destination.ToAddresses, [`ses-${suffix}@example.invalid`]);
    assert.match(input.FromEmailAddress, /no-reply@open-fieldwork.example/);
    assert.match(raw, new RegExp(`^Message-ID: <outbox-${event.id}@open-fieldwork\\.example>$`, 'm'));
    assert.ok(raw.includes(String(quote.number)) && !raw.includes('[Local sandbox]'));
    // Counted as sent wherever DELIVERED is: the quote's follow-up episode and the client's Communication tab.
    const episode = await db.reminderEpisode.findFirstOrThrow({ where: { originalOutboxId: event.id } });
    assert.ok(
      episode.capturedAt &&
        episode.acceptedRecipients.some((recipient) => recipient.email === `ses-${suffix}@example.invalid`),
    );
    const tab = await ok('GET', `/clients/${allowed.id}/communications`);
    assert.equal(tab.items.find((item) => item.id === event.id).status, 'DELIVERED');
    // A second run finds nothing to send: no duplicate.
    assert.equal(await worker.runOnce(new Date(), event.id), false);
    assert.equal(calls.length, before + 1);
  });

  await t.test('a recipient outside the allowed domains never reaches SES', async () => {
    const { event } = await sentQuote(outside, 'Outside quote');
    const before = calls.length;
    await worker.runOnce(claimableAt(event), event.id);
    const stored = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    assert.deepEqual(
      [stored.status, stored.lastError, calls.length],
      ['NEEDS_CONFIGURATION', 'RECIPIENT_NOT_ALLOWED', before],
    );
  });

  await t.test('an email queued before MAIL_SEND_FROM stays held; the outbox reports the SES mode', async () => {
    const { event } = await sentQuote(allowed, 'Backlog quote');
    await db.outboxEvent.update({
      where: { id: event.id },
      data: { createdAt: new Date(sendFrom.getTime() - 60_000) },
    });
    assert.equal(await worker.runOnce(claimableAt(event), event.id), false, 'not claimed');
    assert.equal((await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })).status, 'PENDING');
    const listed = await worker.list({
      id: admin.id,
      companyId: company.id,
      role: 'ADMIN',
      name: admin.name,
      email: admin.email,
      hourlyCostCents: 0,
    });
    assert.deepEqual(
      [listed.adapter.mode, listed.adapter.configured, listed.adapter.heldBefore, listed.retryPolicy.deliveryGuarantee],
      ['SES_API', true, sendFrom.toISOString(), 'AT_LEAST_ONCE'],
    );
    assert.match(listed.adapter.detail, /Amazon SES API \(ap-south-1/);
    await db.outboxEvent.update({ where: { id: event.id }, data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' } });
  });

  await t.test(
    'a message SES rejects needs attention and is not resent; throttling is retried, then delivered once',
    async () => {
      const rejected = await sentQuote(allowed, 'Rejected quote');
      failures = ['MessageRejected'];
      let before = calls.length;
      await worker.runOnce(claimableAt(rejected.event), rejected.event.id);
      let stored = await db.outboxEvent.findUniqueOrThrow({ where: { id: rejected.event.id } });
      assert.deepEqual(
        [stored.status, stored.lastError, calls.length - before],
        ['NEEDS_CONFIGURATION', 'SES_MESSAGE_REJECTED', 1],
      );
      assert.equal(
        await worker.runOnce(new Date(Date.now() + 60 * 60_000), rejected.event.id),
        false,
        'never picked up again on its own',
      );

      const throttled = await sentQuote(allowed, 'Throttled quote');
      failures = ['TooManyRequestsException'];
      before = calls.length;
      await worker.runOnce(claimableAt(throttled.event), throttled.event.id);
      stored = await db.outboxEvent.findUniqueOrThrow({ where: { id: throttled.event.id } });
      assert.deepEqual(
        [stored.status, stored.lastError, stored.attempts],
        ['PENDING', 'SES_TOO_MANY_REQUESTS', 1],
        'retried later with a code',
      );
      assert.equal(await worker.runOnce(claimableAt(stored), throttled.event.id), true);
      stored = await db.outboxEvent.findUniqueOrThrow({ where: { id: throttled.event.id } });
      assert.deepEqual([stored.status, stored.attempts, calls.length - before], ['DELIVERED', 2, 2]);
    },
  );

  await t.test(
    'an email SES accepted is never sent again when recording the result fails; it is held for a person',
    async () => {
      const { event } = await sentQuote(allowed, 'Unrecorded quote');
      const record = worker.transportResult;
      worker.transportResult = async () => {
        throw Object.assign(new Error('synthetic database outage'), { code: 'P1001' });
      };
      const before = calls.length;
      try {
        assert.equal(await worker.runOnce(claimableAt(event), event.id), true);
      } finally {
        worker.transportResult = record;
      }
      const stored = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
      assert.deepEqual(
        [stored.status, stored.lastError, stored.leaseToken, calls.length - before],
        ['NEEDS_CONFIGURATION', 'DELIVERED_NOT_RECORDED', null, 1],
      );
      assert.equal(
        await worker.runOnce(new Date(Date.now() + 60 * 60_000), event.id),
        false,
        'not picked up again, even after the lease time',
      );
      assert.equal(calls.length - before, 1, 'one send only');
    },
  );
});
