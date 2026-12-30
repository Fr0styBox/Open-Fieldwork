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
const password = `Email-recipients-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users = {},
  cookies = {},
  worker,
  client,
  accounts;
const delivered = [];
const mira = `mira-er-${suffix}@example.invalid`,
  work = `mira-work-er-${suffix}@example.invalid`,
  accountsEmail = `accounts-er-${suffix}@example.invalid`,
  site = `site-er-${suffix}@example.invalid`;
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
  const after = await db.outboxEvent.findUniqueOrThrow({ where: { id } });
  assert.equal(after.status, 'DELIVERED_LOCAL', JSON.stringify(after.lastError));
  assert.equal(delivered.length, before + 1);
  return { message: delivered.at(-1), event: after };
}
const latest = (type, path, value) =>
  db.outboxEvent.findFirstOrThrow({
    where: { companyId: company.id, type, payload: { path: [path], equals: value } },
    orderBy: { createdAt: 'desc' },
  });
const emails = (list) => (list ?? []).map((entry) => entry.email);
const newQuote = (title) =>
  ok('POST', '/quotes', {
    clientId: client.id,
    title: `${title} ${suffix}`,
    lineItems: [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 4000 }],
  });
async function newInvoice(title) {
  const job = await ok('POST', '/jobs', {
    clientId: client.id,
    title: `${title} ${suffix}`,
    lineItems: [{ name: 'Mow', quantity: 1, unitPriceCents: 3000 }],
  });
  return ok('POST', `/jobs/${job.id}/invoice`, {});
}

before(async () => {
  company = await db.company.create({
    data: { name: `Email recipients ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({ data: { name: `Email recipients isolation ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const passwordHash = await hashPassword(password);
  for (const [key, role, companyId] of [
    ['admin', 'ADMIN'],
    ['field', 'FIELD'],
    ['outsider', 'ADMIN', other.id],
  ])
    users[key] = await db.user.create({
      data: {
        name: `${key} ${suffix}`,
        role,
        companyId: companyId ?? company.id,
        passwordHash,
        email: `${key}-er-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Email recipients API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Email recipients API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
  process.env.MAIL_MODE = 'local';
  const { RemindersService } = require('../../apps/api/dist/reminders/reminders.service.js');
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
    new RemindersService(db),
    new DocumentsService(db),
  );
  client = await ok('POST', '/clients', {
    name: `Mira Shah ${suffix}`,
    email: mira,
    otherEmails: [{ address: work, type: 'WORK' }],
  });
  accounts = await ok('POST', `/clients/${client.id}/contacts`, {
    name: 'Accounts',
    email: accountsEmail,
    isBillingContact: true,
  });
});
after(async () => {
  for (const row of [company, other])
    if (row)
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('choosing who one email goes to', async (t) => {
  await t.test("the dialog is offered the usual recipients and the client's other emails", async () => {
    const quote = await newQuote('Options quote');
    const options = await ok('GET', `/email-recipients?kind=QUOTE&id=${quote.id}`);
    assert.deepEqual(options, {
      recipients: [
        { name: `Mira Shah ${suffix}`, email: mira, source: 'PRIMARY' },
        { name: 'Accounts', email: accountsEmail, source: 'CONTACT' },
      ],
      clientEmails: [{ address: work, type: 'WORK' }],
      maxOthers: 10,
    });
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      title: `Options job ${suffix}`,
      lineItems: [{ name: 'Mow', quantity: 1, unitPriceCents: 3000 }],
    });
    assert.deepEqual(
      (await ok('GET', `/email-recipients?kind=JOB_FOLLOW_UP&id=${job.id}`)).recipients.map((entry) => [
        entry.email,
        entry.source,
      ]),
      [
        [mira, 'PRIMARY'],
        [accountsEmail, 'CONTACT'],
      ],
    );
    assert.equal(
      (await api('GET', `/email-recipients?kind=QUOTE&id=${quote.id}`, undefined, cookies.field)).status,
      403,
      'field users',
    );
    assert.equal(
      (await api('GET', `/email-recipients?kind=QUOTE&id=${quote.id}`, undefined, cookies.outsider)).status,
      404,
      'another company',
    );
    assert.equal((await api('GET', `/email-recipients?kind=VISIT&id=${quote.id}`)).status, 400);
  });

  await t.test('a quote email leaves out a contact and adds addresses; reminders and history follow', async () => {
    const quote = await newQuote('Chosen quote');
    await ok('POST', `/quotes/${quote.id}/transition`, {
      action: 'send',
      recipients: { leaveOut: [accountsEmail.toUpperCase()], others: [work, site] },
    });
    const queued = await latest('quote.send_requested', 'quoteId', quote.id);
    assert.deepEqual([queued.payload.leaveOut, queued.payload.otherTo], [[accountsEmail], [work, site]]);
    const episode = await db.reminderEpisode.findFirstOrThrow({ where: { originalOutboxId: queued.id } });
    assert.deepEqual(emails(episode.originalRecipients), [mira], 'only the people it goes to are pinned');
    const { message } = await deliver(queued.id);
    assert.deepEqual(message.to, [mira, work, site]);
    assert.deepEqual(
      emails((await db.reminderEpisode.findUniqueOrThrow({ where: { id: episode.id } })).acceptedRecipients),
      [mira],
      'added addresses get no reminders',
    );
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'quote.send', entityId: quote.id },
    });
    assert.deepEqual([audit.metadata.leftOut, audit.metadata.added], [[accountsEmail], [work, site]]);
    const history = (await ok('GET', `/clients/${client.id}/communications`)).items.find(
      (item) => item.id === queued.id,
    );
    assert.deepEqual(history.recipients, [mira, work, site]);
  });

  await t.test('choices that cannot be sent are refused', async () => {
    const quote = await newQuote('Refused quote');
    const send = (recipients) => api('POST', `/quotes/${quote.id}/transition`, { action: 'send', recipients });
    const stranger = await send({ leaveOut: [`stranger-${suffix}@example.invalid`] });
    assert.deepEqual(
      [stranger.status, stranger.data.message],
      [400, `stranger-${suffix}@example.invalid is not one of this email's recipients`],
    );
    assert.equal(
      (await send({ others: [mira.toUpperCase()] })).data.message,
      `${mira.toUpperCase()} already receives this email`,
    );
    assert.equal((await send({ leaveOut: [mira, accountsEmail] })).data.message, 'Choose at least one recipient');
    assert.equal(
      (await send({ others: Array.from({ length: 11 }, (_, index) => `x${index}-${suffix}@example.invalid`) })).status,
      400,
    );
    assert.equal((await send({ others: ['not-an-address'] })).status, 400);
    assert.equal(
      (await api('POST', `/quotes/${quote.id}/transition`, { action: 'archive', recipients: { others: [site] } }))
        .status,
      400,
      'recipients go with sending',
    );
    assert.equal((await db.quote.findUniqueOrThrow({ where: { id: quote.id } })).status, 'DRAFT', 'nothing was sent');
  });

  await t.test('an email sent only to added addresses pins nobody, so no reminder follows it', async () => {
    const quote = await newQuote('Others only');
    await ok('POST', `/quotes/${quote.id}/transition`, {
      action: 'send',
      recipients: { leaveOut: [mira, accountsEmail], others: [site] },
    });
    const queued = await latest('quote.send_requested', 'quoteId', quote.id);
    const { message } = await deliver(queued.id);
    assert.deepEqual(message.to, [site]);
    const episode = await db.reminderEpisode.findFirstOrThrow({ where: { originalOutboxId: queued.id } });
    assert.deepEqual(
      [emails(episode.originalRecipients), episode.acceptedRecipients, episode.capturedAt],
      [[], null, null],
      'nobody accepted to remind',
    );
    const history = (await ok('GET', `/clients/${client.id}/communications`)).items.find(
      (item) => item.id === queued.id,
    );
    assert.deepEqual(history.recipients, [site]);
    const reasons = (await db.reminderOccurrence.findMany({ where: { episodeId: episode.id } })).map(
      (row) => row.state,
    );
    assert.ok(
      reasons.every((state) => state !== 'QUEUED' && state !== 'DELIVERED_LOCAL'),
      JSON.stringify(reasons),
    );
  });

  await t.test(
    'invoices: Issue invoice and Email invoice choose recipients for that email; a batch cannot',
    async () => {
      const invoice = await newInvoice('Chosen invoice');
      await ok('POST', `/invoices/${invoice.id}/issue`, { recipients: { leaveOut: [accountsEmail] } });
      const issued = await latest('invoice.send_requested', 'invoiceId', invoice.id);
      assert.deepEqual(
        emails(
          (await db.reminderEpisode.findFirstOrThrow({ where: { originalOutboxId: issued.id } })).originalRecipients,
        ),
        [mira],
      );
      assert.deepEqual((await deliver(issued.id)).message.to, [mira]);
      // Emailed again: the delivery review lists who it goes to, with the added address.
      const input = {
        method: 'EMAIL',
        attachPdf: false,
        recipients: { leaveOut: [mira], others: [work] },
        invoiceIds: [invoice.id],
      };
      const preview = await ok('POST', '/invoice-deliveries/preview', input);
      assert.deepEqual(
        [emails(preview.items[0].recipients), preview.items[0].otherAddresses],
        [[accountsEmail], [work]],
      );
      const result = await ok('POST', '/invoice-deliveries', {
        ...input,
        previewToken: preview.previewToken,
        idempotencyKey: `recipients-${suffix}`,
      });
      const again = await deliver(result.items[0].outboxEventId);
      assert.deepEqual(
        again.message.to,
        [accountsEmail, work],
        'a re-send works out its people now, without those left out',
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'invoice.delivery_queued', entityId: invoice.id },
        orderBy: { createdAt: 'desc' },
      });
      assert.deepEqual([audit.metadata.leftOut, audit.metadata.added], [[mira], [work]]);
      const second = await newInvoice('Second invoice');
      const both = await api('POST', '/invoice-deliveries/preview', { ...input, invoiceIds: [invoice.id, second.id] });
      assert.deepEqual([both.status, both.data.message], [400, 'Recipients can be chosen when one invoice is emailed']);
    },
  );

  await t.test('a job follow-up leaves out the client and adds an address', async () => {
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      title: `Follow-up recipients ${suffix}`,
      lineItems: [{ name: 'Mow', quantity: 1, unitPriceCents: 3000 }],
    });
    assert.equal(
      (
        await api('POST', `/jobs/${job.id}/follow-ups`, {
          survey: false,
          recipients: { leaveOut: [mira, accountsEmail] },
        })
      ).data.message,
      'Choose at least one recipient',
    );
    const sent = await ok('POST', `/jobs/${job.id}/follow-ups`, {
      survey: false,
      recipients: { leaveOut: [mira], others: [site] },
    });
    assert.deepEqual(sent.recipients, [accountsEmail, site]);
    assert.deepEqual((await deliver(sent.outboxId)).message.to, [accountsEmail, site]);
  });
});
