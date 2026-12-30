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
const password = `Email-attachments-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const sheet = Buffer.from('%PDF-1.4\n% synthetic site plan\n');
let server,
  logs = '',
  company,
  other,
  users = {},
  cookies = {},
  worker;
const delivered = [];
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
async function attach(noteId, fileName, type, body) {
  const intent = await ok('POST', `/notes/${noteId}/attachments`, { fileName, contentType: type, size: body.length });
  const put = await fetch(intent.uploadUrl, { method: 'PUT', headers: { 'Content-Type': type }, body });
  assert.equal(put.status, 200);
  await ok('POST', `/attachments/${intent.id}/complete`, {});
  return intent.id;
}
const lines = [{ name: 'Lawn renovation', quantity: 1, unitPriceCents: 4500 }];
const offered = (kind, id, cookie) => ok('GET', `/email-attachments?kind=${kind}&id=${id}`, undefined, cookie);
async function send(outboxId) {
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
  assert.equal(await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), outboxId), true);
  return delivered.at(-1);
}

before(async () => {
  company = await db.company.create({
    data: {
      name: `Email files ${suffix}`,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      address: '1 Synthetic Lane\nPune',
    },
  });
  other = await db.company.create({ data: { name: `Email files isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  for (const [key, role, companyId] of [
    ['admin', 'ADMIN'],
    ['office', 'OFFICE'],
    ['outsider', 'ADMIN', other.id],
  ])
    users[key] = await db.user.create({
      data: {
        name: `${key} ${suffix}`,
        role,
        companyId: companyId ?? company.id,
        passwordHash,
        email: `${key}-files-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Email files API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Email files API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
  const { RemindersService } = require('../../apps/api/dist/reminders/reminders.service.js');
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  const { DocumentsService } = require('../../apps/api/dist/documents/documents.service.js');
  const { EmailAttachmentsService } = require('../../apps/api/dist/documents/email-attachments.js');
  const { StorageService } = require('../../apps/api/dist/storage/storage.module.js');
  process.env.MAIL_MODE = 'local';
  const documents = new DocumentsService(db);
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
    documents,
    undefined,
    undefined,
    undefined,
    new EmailAttachmentsService(db, documents, new StorageService()),
  );
});
after(async () => {
  await db.outboxEvent.updateMany({
    where: { companyId: { in: [company.id, other.id] }, status: 'PENDING' },
    data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
  });
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('files from notes on quote and invoice emails', async (t) => {
  let client, quote, otherQuote, photo, plan, clientFile, foreignFile;
  await t.test(
    'the email offers the files of the notes on the quote, its own and linked ones, with the PDF size and the 10 MB limit',
    async () => {
      client = await ok('POST', '/clients', {
        name: `Files client ${suffix}`,
        email: `client-${suffix}@example.invalid`,
      });
      quote = await ok('POST', '/quotes', { clientId: client.id, title: `Files quote ${suffix}`, lineItems: lines });
      otherQuote = await ok('POST', '/quotes', {
        clientId: client.id,
        title: `Other quote ${suffix}`,
        lineItems: lines,
      });
      const quoteNote = await ok('POST', '/notes', { entityType: 'QUOTE', entityId: quote.id, body: 'Site photos' });
      photo = await attach(quoteNote.id, 'front-lawn.png', 'image/png', pixel);
      plan = await attach(quoteNote.id, 'site plan.pdf', 'application/pdf', sheet);
      const clientNote = await ok('POST', '/notes', {
        entityType: 'CLIENT',
        entityId: client.id,
        body: 'Gate key photo',
      });
      clientFile = await attach(clientNote.id, 'gate.png', 'image/png', pixel);
      const otherNote = await ok('POST', '/notes', {
        entityType: 'QUOTE',
        entityId: otherQuote.id,
        body: 'Not this quote',
      });
      foreignFile = await attach(otherNote.id, 'other.png', 'image/png', pixel);
      const list = await offered('QUOTE', quote.id);
      assert.equal(list.limitBytes, 10 * 1024 * 1024);
      assert.equal(list.maxFiles, 10);
      assert.ok(list.pdfBytes > 1000, 'the quote PDF as rendered now');
      assert.deepEqual(list.files.map((file) => [file.fileName, file.linked, file.sentToClientAt]).sort(), [
        ['front-lawn.png', false, null],
        ['gate.png', true, null],
        ['site plan.pdf', false, null],
      ]);
      const manager = (await ok('GET', `/users/${users.office.id}/permissions`)).permissions;
      await ok('PUT', `/users/${users.office.id}/permissions`, { permissions: { ...manager, notes: 'JOBS' } });
      assert.deepEqual((await offered('QUOTE', quote.id, cookies.office)).files, [], 'no notes access, no files');
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
      assert.equal(
        (await api('GET', `/email-attachments?kind=QUOTE&id=${quote.id}`, undefined, cookies.outsider)).status,
        404,
      );
    },
  );

  await t.test(
    'sending a quote with the PDF and two files attaches them and makes the files client-facing',
    async () => {
      for (const [body, label] of [
        [{ action: 'send', attachmentIds: [foreignFile] }, "another quote's file"],
        [{ action: 'send', attachmentIds: [photo, photo] }, 'a file twice'],
        [{ action: 'archive', attachPdf: true }, 'attachments without sending'],
      ])
        assert.equal((await api('POST', `/quotes/${quote.id}/transition`, body)).status, 400, label);
      assert.equal(
        (await db.quote.findUniqueOrThrow({ where: { id: quote.id } })).status,
        'DRAFT',
        'refusals change nothing',
      );
      await ok('POST', `/quotes/${quote.id}/transition`, {
        action: 'send',
        attachPdf: true,
        attachmentIds: [plan, photo],
      });
      const event = await db.outboxEvent.findFirstOrThrow({
        where: {
          companyId: company.id,
          type: 'quote.send_requested',
          payload: { path: ['quoteId'], equals: quote.id },
        },
      });
      assert.deepEqual(event.payload.attachmentIds, [plan, photo]);
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'quote.send', entityId: quote.id },
      });
      assert.deepEqual(
        audit.metadata.attachments.map((file) => file.fileName),
        ['site plan.pdf', 'front-lawn.png'],
      );
      const sentAt = (await db.attachment.findUniqueOrThrow({ where: { id: photo } })).sentToClientAt;
      assert.ok(sentAt, 'a sent file becomes client-facing');
      assert.equal(
        (await db.attachment.findUniqueOrThrow({ where: { id: clientFile } })).sentToClientAt,
        null,
        'files not chosen stay internal',
      );
      const message = await send(event.id);
      assert.deepEqual(
        message.attachments.map((file) => [file.filename, file.contentType]),
        [
          [`quote-${quote.number}.pdf`, 'application/pdf'],
          ['site plan.pdf', 'application/pdf'],
          ['front-lawn.png', 'image/png'],
        ],
      );
      assert.ok(message.attachments[0].content.subarray(0, 5).toString() === '%PDF-');
      assert.deepEqual(message.attachments[2].content, pixel, 'the stored bytes');
      assert.match(message.text, /The quote PDF and 2 other files are attached\./);
      const shown = (await offered('QUOTE', quote.id)).files.find((file) => file.id === photo);
      assert.equal(shown.sentToClientAt, sentAt.toISOString());
    },
  );

  await t.test(
    'an invoice email takes files when one invoice is sent; a file removed before sending stays out',
    async () => {
      const invoice = await ok('POST', '/invoices', {
        clientId: client.id,
        title: `Files invoice ${suffix}`,
        lineItems: lines,
      });
      const second = await ok('POST', '/invoices', {
        clientId: client.id,
        title: `Second invoice ${suffix}`,
        lineItems: lines,
      });
      const note = await ok('POST', '/notes', {
        entityType: 'INVOICE',
        entityId: invoice.id,
        body: 'Completion photos',
      });
      const done = await attach(note.id, 'done.png', 'image/png', pixel);
      const gone = await attach(note.id, 'retake.png', 'image/png', pixel);
      assert.equal(
        (
          await api('POST', '/invoice-deliveries/preview', {
            method: 'EMAIL',
            attachPdf: false,
            attachmentIds: [done],
            invoiceIds: [invoice.id, second.id],
          })
        ).status,
        400,
        'files go with one invoice only',
      );
      assert.equal(
        (
          await api('POST', '/invoice-deliveries/preview', {
            method: 'EMAIL',
            attachPdf: false,
            attachmentIds: [photo],
            invoiceIds: [invoice.id],
          })
        ).status,
        400,
        "a quote's file is not offered on the invoice",
      );
      const input = { method: 'EMAIL', attachPdf: false, attachmentIds: [done, gone], invoiceIds: [invoice.id] };
      const preview = await ok('POST', '/invoice-deliveries/preview', input);
      assert.deepEqual(
        preview.attachments.map((file) => file.fileName),
        ['done.png', 'retake.png'],
      );
      const result = await ok('POST', '/invoice-deliveries', {
        ...input,
        previewToken: preview.previewToken,
        idempotencyKey: `files-${suffix}`,
      });
      const outboxId = result.items[0].outboxEventId;
      assert.deepEqual((await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } })).payload.attachmentIds, [
        done,
        gone,
      ]);
      await ok('DELETE', `/notes/${note.id}/attachments/${gone}`, {});
      const message = await send(outboxId);
      assert.deepEqual(
        message.attachments.map((file) => file.filename),
        ['done.png'],
        'the removed file is left out',
      );
      assert.match(message.text, /1 file is attached\./);
    },
  );

  await t.test('issuing a draft invoice sends its first email with the chosen files and PDF', async () => {
    const plain = await ok('POST', '/invoices', {
      clientId: client.id,
      title: `Plain draft ${suffix}`,
      lineItems: lines,
    });
    assert.equal((await ok('POST', `/invoices/${plain.id}/issue`, {})).status, 'ISSUED', 'an empty body still issues');
    const draft = await ok('POST', '/invoices', {
      clientId: client.id,
      title: `Draft with files ${suffix}`,
      lineItems: lines,
    });
    const note = await ok('POST', '/notes', { entityType: 'INVOICE', entityId: draft.id, body: 'Signed sheet' });
    const signed = await attach(note.id, 'signed.pdf', 'application/pdf', sheet);
    assert.equal(
      (await api('POST', `/invoices/${draft.id}/issue`, { attachmentIds: [photo] })).status,
      400,
      "a quote's file",
    );
    assert.equal((await api('POST', `/invoices/${draft.id}/issue`, { extra: true })).status, 400, 'unknown fields');
    assert.equal((await db.invoice.findUniqueOrThrow({ where: { id: draft.id } })).status, 'DRAFT');
    assert.equal(
      (await ok('POST', `/invoices/${draft.id}/issue`, { attachPdf: true, attachmentIds: [signed] })).status,
      'ISSUED',
    );
    const event = await db.outboxEvent.findFirstOrThrow({
      where: {
        companyId: company.id,
        type: 'invoice.send_requested',
        payload: { path: ['invoiceId'], equals: draft.id },
      },
    });
    assert.deepEqual(
      [event.payload.attachPdf, event.payload.attachmentIds, typeof event.payload.episodeId],
      [true, [signed], 'string'],
      'the reminder episode keeps the choices',
    );
    assert.ok((await db.attachment.findUniqueOrThrow({ where: { id: signed } })).sentToClientAt);
    const message = await send(event.id);
    assert.deepEqual(
      message.attachments.map((file) => file.filename),
      [`invoice-${draft.number}.pdf`, 'signed.pdf'],
    );
    assert.match(message.text, /The invoice PDF and 1 other file is attached\./);
  });

  await t.test('everything attached is limited to 10 MB together', async () => {
    const big = await ok('POST', '/quotes', { clientId: client.id, title: `Big files ${suffix}`, lineItems: lines });
    const note = await ok('POST', '/notes', { entityType: 'QUOTE', entityId: big.id, body: 'Large logs' });
    const half = Buffer.alloc(6 * 1024 * 1024, 'a');
    const first = await attach(note.id, 'log-one.txt', 'text/plain', half);
    const second = await attach(note.id, 'log-two.txt', 'text/plain', half);
    const refused = await api('POST', `/quotes/${big.id}/transition`, {
      action: 'send',
      attachmentIds: [first, second],
    });
    assert.equal(refused.status, 400);
    assert.match(refused.data.message, /10 MB together/);
    assert.equal((await db.quote.findUniqueOrThrow({ where: { id: big.id } })).status, 'DRAFT');
    await ok('POST', `/quotes/${big.id}/transition`, { action: 'send', attachmentIds: [first] });
    assert.ok((await db.attachment.findUniqueOrThrow({ where: { id: first } })).sentToClientAt);
    assert.equal((await db.attachment.findUniqueOrThrow({ where: { id: second } })).sentToClientAt, null);
  });

  await t.test(
    '"Select a File": a file from the computer is kept on a note of the quote and sent; sending for approval again takes attachments',
    async () => {
      const fresh = await ok('POST', '/quotes', {
        clientId: client.id,
        title: `Upload quote ${suffix}`,
        lineItems: lines,
      });
      assert.equal((await offered('QUOTE', fresh.id)).canAddFiles, true, 'an administrator');
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'VIEWER' });
      assert.equal((await offered('QUOTE', fresh.id, cookies.office)).canAddFiles, false, 'viewing quotes only');
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
      assert.equal((await offered('QUOTE', fresh.id, cookies.office)).canAddFiles, true, 'editing quotes');
      // What the composer does: a note of the quote kept off later work, the upload, then the send with the file ticked.
      const note = await ok(
        'POST',
        '/notes',
        { entityType: 'QUOTE', entityId: fresh.id, body: 'Files added for the quote email', linked: false },
        cookies.office,
      );
      const upload = await attach(note.id, 'measurements.pdf', 'application/pdf', sheet);
      const shown = (await offered('QUOTE', fresh.id, cookies.office)).files.find((file) => file.id === upload);
      assert.deepEqual(
        [shown?.fileName, shown?.linked],
        ['measurements.pdf', false],
        "offered as the quote's own file (the client's linked note files are offered too)",
      );
      await ok('POST', `/quotes/${fresh.id}/transition`, { action: 'send', attachmentIds: [upload] }, cookies.office);
      const first = await db.outboxEvent.findFirstOrThrow({
        where: {
          companyId: company.id,
          type: 'quote.send_requested',
          payload: { path: ['quoteId'], equals: fresh.id },
        },
      });
      assert.deepEqual(
        (await send(first.id)).attachments.map((file) => file.filename),
        ['measurements.pdf'],
      );
      assert.equal(
        (await db.note.findUniqueOrThrow({ where: { id: note.id } })).linked,
        false,
        'not shown on later work',
      );
      // An approved quote edited afterwards goes for approval again with the same choice of attachments.
      await ok('POST', `/quotes/${fresh.id}/transition`, { action: 'approve' });
      await ok('PATCH', `/quotes/${fresh.id}`, {
        clientId: client.id,
        title: fresh.title,
        lineItems: [{ ...lines[0], quantity: 2 }],
        acknowledgeApprovalChange: true,
      });
      await ok('POST', `/quotes/${fresh.id}/transition`, {
        action: 'request_reapproval',
        attachPdf: true,
        attachmentIds: [upload],
      });
      const events = await db.outboxEvent.findMany({
        where: {
          companyId: company.id,
          type: 'quote.send_requested',
          payload: { path: ['quoteId'], equals: fresh.id },
        },
        orderBy: { createdAt: 'asc' },
      });
      assert.equal(events.length, 2);
      assert.deepEqual([events[1].payload.attachPdf, events[1].payload.attachmentIds], [true, [upload]]);
      assert.deepEqual(
        (await send(events[1].id)).attachments.map((file) => file.filename),
        [`quote-${fresh.number}.pdf`, 'measurements.pdf'],
      );
    },
  );
});
