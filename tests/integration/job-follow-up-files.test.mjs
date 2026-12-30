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
const password = `Follow-up-files-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
let server,
  logs = '',
  company,
  other,
  users = {},
  cookies = {},
  worker,
  client,
  job;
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
async function deliver(outboxId) {
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
  await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime()) + 1000), outboxId);
  const after = await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
  assert.equal(after.status, 'DELIVERED_LOCAL', JSON.stringify(after.lastError));
  return delivered.at(-1);
}

before(async () => {
  company = await db.company.create({
    data: { name: `Follow-up files ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({ data: { name: `Follow-up files isolation ${suffix}` } });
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
        email: `${key}-fuf-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Follow-up files API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Follow-up files API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
  process.env.MAIL_MODE = 'local';
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  const { DocumentsService } = require('../../apps/api/dist/documents/documents.service.js');
  const { EmailAttachmentsService } = require('../../apps/api/dist/documents/email-attachments.js');
  const { StorageService } = require('../../apps/api/dist/storage/storage.module.js');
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
    undefined,
    documents,
    undefined,
    undefined,
    undefined,
    new EmailAttachmentsService(db, documents, new StorageService()),
  );
  client = await ok('POST', '/clients', { name: `Kiran Rao ${suffix}`, email: `kiran-fuf-${suffix}@example.invalid` });
  job = await ok('POST', '/jobs', {
    clientId: client.id,
    title: `Patio ${suffix}`,
    lineItems: [{ name: 'Patio wash', quantity: 1, unitPriceCents: 6000 }],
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

test('files on job follow-up emails', async (t) => {
  let after, gate, gateNote, plain;
  await t.test(
    "the follow-up dialog is offered the job's note files and those linked to jobs, without a PDF",
    async () => {
      const jobNote = await ok('POST', '/notes', { entityType: 'JOB', entityId: job.id, body: 'After photos' });
      after = await attach(jobNote.id, 'after.png', 'image/png', pixel);
      const linked = await ok('POST', '/notes', {
        entityType: 'CLIENT',
        entityId: client.id,
        body: 'Gate code card',
        linkedTo: ['JOB'],
      });
      gate = await attach(linked.id, 'gate.png', 'image/png', pixel);
      gateNote = linked.id;
      const unlinked = await ok('POST', '/notes', {
        entityType: 'CLIENT',
        entityId: client.id,
        body: 'Quote-only client note',
        linkedTo: ['QUOTE'],
      });
      plain = await attach(unlinked.id, 'private.png', 'image/png', pixel);
      const offered = await ok('GET', `/email-attachments?kind=JOB&id=${job.id}`);
      assert.deepEqual([offered.pdfBytes, offered.canAddFiles, offered.limitBytes], [null, true, 10 * 1024 * 1024]);
      assert.deepEqual(
        offered.files.map((file) => [file.fileName, file.linked]).sort(),
        [
          ['after.png', false],
          ['gate.png', true],
        ],
        'a client note linked to quotes only is not offered',
      );
      assert.equal(
        (await api('GET', `/email-attachments?kind=JOB&id=${job.id}`, undefined, cookies.field)).status,
        403,
        'field users',
      );
      assert.equal(
        (await api('GET', `/email-attachments?kind=JOB&id=${job.id}`, undefined, cookies.outsider)).status,
        404,
        'another company',
      );
    },
  );

  await t.test('a follow-up carries the chosen files, which become client-facing', async () => {
    assert.equal(
      (await api('POST', `/jobs/${job.id}/follow-ups`, { survey: false, attachmentIds: [plain] })).status,
      400,
      'not offered for this job',
    );
    assert.equal(
      (await api('POST', `/jobs/${job.id}/follow-ups`, { survey: false, attachmentIds: [after, after] })).status,
      400,
      'each file once',
    );
    const sent = await ok('POST', `/jobs/${job.id}/follow-ups`, { survey: true, attachmentIds: [after, gate] });
    const queued = await db.outboxEvent.findUniqueOrThrow({ where: { id: sent.outboxId } });
    assert.deepEqual(queued.payload.attachmentIds, [after, gate]);
    assert.ok(
      (await db.attachment.findUniqueOrThrow({ where: { id: after } })).sentToClientAt,
      'client-facing once sent',
    );
    const message = await deliver(sent.outboxId);
    assert.deepEqual(
      message.attachments.map((file) => [file.filename, file.contentType, file.content.length]),
      [
        ['after.png', 'image/png', pixel.length],
        ['gate.png', 'image/png', pixel.length],
      ],
    );
    assert.match(
      message.text,
      /\/feedback\/[A-Za-z0-9_-]{43}\n2 files are attached\.$/,
      'the survey link, then the files line',
    );
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'job.follow_up_queued', entityId: job.id },
      orderBy: { createdAt: 'desc' },
    });
    assert.deepEqual(
      audit.metadata.attachments.map((file) => file.fileName),
      ['after.png', 'gate.png'],
    );
  });

  await t.test('a file removed from its note before the email goes is left out', async () => {
    const sent = await ok('POST', `/jobs/${job.id}/follow-ups`, { survey: false, attachmentIds: [after, gate] });
    await ok('DELETE', `/notes/${gateNote}/attachments/${gate}`, {});
    const message = await deliver(sent.outboxId);
    assert.deepEqual(
      message.attachments.map((file) => file.filename),
      ['after.png'],
    );
    assert.match(message.text, /1 file is attached\.$/);
    const none = await ok('POST', `/jobs/${job.id}/follow-ups`, { survey: false });
    assert.equal((await deliver(none.outboxId)).attachments, undefined, 'no files, no attachments');
  });
});
