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
const password = `Note-export-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const lines = [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 9000 }];
let server,
  logs = '',
  company,
  other,
  users = {},
  cookies = {},
  worker,
  client,
  job,
  otherJob;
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
async function attach(noteId, fileName, type = 'image/png', body = pixel) {
  const intent = await ok('POST', `/notes/${noteId}/attachments`, { fileName, contentType: type, size: body.length });
  const put = await fetch(intent.uploadUrl, { method: 'PUT', headers: { 'Content-Type': type }, body });
  assert.equal(put.status, 200);
  await ok('POST', `/attachments/${intent.id}/complete`, {});
  return intent.id;
}
/** A note on the record with these files (names), through the API like the web. */
async function noteWith(entityType, entityId, count, body = `Photos ${suffix}`) {
  const note = await ok('POST', '/notes', { entityType, entityId, body });
  const ids = [];
  for (let index = 1; index <= count; index++) ids.push(await attach(note.id, `photo-${index}.png`));
  return { ...note, fileIds: ids };
}
/** The names and bytes in a stored ZIP, read from its central directory. */
function unzip(zip) {
  const endAt = zip.length - 22;
  assert.equal(zip.readUInt32LE(endAt), 0x06054b50);
  const count = zip.readUInt16LE(endAt + 10);
  let at = zip.readUInt32LE(endAt + 16);
  const files = [];
  for (let index = 0; index < count; index++) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50);
    const size = zip.readUInt32LE(at + 24),
      nameLength = zip.readUInt16LE(at + 28),
      local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const dataAt = local + 30 + zip.readUInt16LE(local + 26);
    files.push({ name, data: zip.subarray(dataAt, dataAt + size) });
    at += 46 + nameLength;
  }
  return files;
}
async function deliver(outboxId) {
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
  const before = delivered.length;
  await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), outboxId);
  return {
    message: delivered.length > before ? delivered.at(-1) : null,
    event: await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } }),
  };
}

before(async () => {
  company = await db.company.create({
    data: { name: `Note export ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({ data: { name: `Note export isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  for (const [key, role, companyId] of [
    ['admin', 'ADMIN'],
    ['office', 'OFFICE'],
    ['field', 'FIELD'],
    ['outsider', 'ADMIN', other.id],
  ])
    users[key] = await db.user.create({
      data: {
        name: `${key} ${suffix}`,
        role,
        companyId: companyId ?? company.id,
        passwordHash,
        email: `${key}-export-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Note export API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Note export API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  const { DocumentsService } = require('../../apps/api/dist/documents/documents.service.js');
  const { EmailAttachmentsService } = require('../../apps/api/dist/documents/email-attachments.js');
  const { StorageService } = require('../../apps/api/dist/storage/storage.module.js');
  const { localPdfAttachments } = require('../../apps/api/dist/communications/local-mail.adapter.js');
  process.env.MAIL_MODE = 'local';
  const documents = new DocumentsService(db);
  // The local mail adapter's attachment rules run on every captured message, as they would before Mailpit.
  worker = new CommunicationsService(
    db,
    {
      config: { enabled: true },
      deliver: async (message) => {
        localPdfAttachments(message.attachments);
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
  client = await ok('POST', '/clients', {
    name: `Export client ${suffix}`,
    email: `export-client-${suffix}@example.invalid`,
  });
  job = await ok('POST', '/jobs', { clientId: client.id, title: `Export job ${suffix}`, lineItems: lines });
  await ok('POST', `/jobs/${job.id}/visits`, { date: '2042-07-01', assignedUserIds: [users.field.id] });
  otherJob = await ok('POST', '/jobs', { clientId: client.id, title: `Unassigned job ${suffix}`, lineItems: lines });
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

test("Export files: a note's files emailed as a ZIP to the person who asked", async (t) => {
  await t.test('a note with five or more files is emailed to the sign-in address as one ZIP', async () => {
    const note = await noteWith('JOB', job.id, 4, `Gate and hedge photos ${suffix}`);
    const few = await api('POST', `/notes/${note.id}/export`, {});
    assert.equal(few.status, 400);
    assert.match(few.data.message, /at least 5 files/);
    note.fileIds.push(await attach(note.id, 'photo-1.png'));
    const queued = await api('POST', `/notes/${note.id}/export`, {});
    assert.equal(queued.status, 202, JSON.stringify(queued.data));
    assert.deepEqual([queued.data.count, queued.data.to], [5, users.admin.email]);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'note.files_exported', entityId: note.id },
    });
    assert.deepEqual(
      [audit.metadata.entityType, audit.metadata.entityId, audit.metadata.count, audit.metadata.outboxId],
      ['JOB', job.id, 5, queued.data.outboxId],
    );
    const { message, event } = await deliver(queued.data.outboxId);
    assert.equal(event.status, 'DELIVERED_LOCAL', event.lastError ?? '');
    assert.deepEqual(message.to, [users.admin.email], 'only the person who asked');
    assert.equal(message.subject, `Files from a note on job #${job.number}`);
    assert.match(message.text, /5 files from your note on job #\d+ are attached as a ZIP/);
    assert.equal(message.attachments.length, 1);
    const [zip] = message.attachments;
    assert.deepEqual([zip.filename, zip.contentType], [`note-files-job-${job.number}.zip`, 'application/zip']);
    const files = unzip(zip.content);
    assert.deepEqual(
      files.map((file) => file.name),
      ['photo-1.png', 'photo-2.png', 'photo-3.png', 'photo-4.png', 'photo-1 (2).png'],
      'oldest first; a repeated name is told apart',
    );
    assert.ok(
      files.every((file) => file.data.equals(pixel)),
      'each file byte for byte',
    );
    // Nothing about the export reaches the client or changes the files.
    assert.equal(await db.attachment.count({ where: { id: { in: note.fileIds }, sentToClientAt: { not: null } } }), 0);
  });

  await t.test('files removed after the export was asked for are left out; a deleted note sends nothing', async () => {
    const note = await noteWith('CLIENT', client.id, 6, `Site survey ${suffix}`);
    const queued = await ok('POST', `/notes/${note.id}/export`, {});
    await ok('DELETE', `/notes/${note.id}/attachments/${note.fileIds[0]}`, {});
    // A file added after the export was asked for is not part of it.
    await attach(note.id, 'late.png');
    const { message } = await deliver(queued.outboxId);
    assert.deepEqual(
      unzip(message.attachments[0].content).map((file) => file.name),
      ['photo-2.png', 'photo-3.png', 'photo-4.png', 'photo-5.png', 'photo-6.png'],
    );
    assert.equal(message.subject, `Files from a note on client Export client ${suffix}`, 'which client');
    assert.match(message.text, /1 file was removed from the note since you asked and is left out/);
    const request = await ok('POST', '/requests', { clientId: client.id, title: `Hedges ${suffix}` });
    const onRequest = await noteWith('REQUEST', request.id, 5);
    const named = await deliver((await ok('POST', `/notes/${onRequest.id}/export`, {})).outboxId);
    assert.deepEqual(
      [named.message.subject, named.message.attachments[0].filename],
      [`Files from a note on request “Hedges ${suffix}”`, 'note-files-request.zip'],
      'a request by its title',
    );
    const gone = await ok('POST', `/notes/${note.id}/export`, {});
    await ok('DELETE', `/notes/${note.id}`, {});
    const { message: none, event } = await deliver(gone.outboxId);
    assert.equal(none, null);
    assert.deepEqual([event.status, event.lastError], ['NEEDS_CONFIGURATION', 'NOTE_FILES_UNAVAILABLE']);
    assert.equal((await api('POST', `/notes/${note.id}/export`, {})).status, 404, 'a deleted note cannot be exported');
  });

  await t.test('the ZIP is limited to the 10 MB of email attachments', async () => {
    const note = await noteWith('JOB', job.id, 4, `Large logs ${suffix}`);
    await attach(note.id, 'log.txt', 'text/plain', Buffer.alloc(10 * 1024 * 1024 - 300, 'a'));
    const refused = await api('POST', `/notes/${note.id}/export`, {});
    assert.equal(refused.status, 400);
    assert.match(
      refused.data.message,
      /limited to 10 MB; these come to 10\.1 MB/,
      'a total just over the limit reads as over it',
    );
    assert.match(refused.data.message, /Files and media/);
    assert.equal(
      await db.outboxEvent.count({
        where: {
          companyId: company.id,
          type: 'note.files_export_requested',
          payload: { path: ['noteId'], equals: note.id },
        },
      }),
      0,
    );
  });

  await t.test('whoever may open the files may export them, to their own address', async () => {
    const onJob = await noteWith('JOB', job.id, 5, `Crew photos ${suffix}`);
    const field = await api('POST', `/notes/${onJob.id}/export`, {}, cookies.field);
    assert.equal(field.status, 202, 'a field user on the job');
    assert.equal(field.data.to, users.field.email);
    const { message } = await deliver(field.data.outboxId);
    assert.deepEqual(message.to, [users.field.email]);
    const unassigned = await noteWith('JOB', otherJob.id, 5);
    assert.equal((await api('POST', `/notes/${unassigned.id}/export`, {}, cookies.field)).status, 404, 'not their job');
    const clientNote = await noteWith('CLIENT', client.id, 5);
    assert.equal(
      (await api('POST', `/notes/${clientNote.id}/export`, {}, cookies.field)).status,
      403,
      'field users open job notes only',
    );
    assert.equal(
      (await api('POST', `/notes/${clientNote.id}/export`, {}, cookies.office)).status,
      202,
      'an office user who sees client notes',
    );
    // "jobs and visits only": job notes, not client notes.
    await ok('PUT', `/users/${users.office.id}/permissions`, {
      permissions: {
        clients: 'VIEW',
        requests: 'VIEW',
        quotes: 'VIEW',
        jobs: 'VIEW',
        invoices: 'VIEW',
        schedule: 'VIEW_ALL',
        timesheets: 'OWN',
        showPricing: false,
        payments: false,
        jobCosting: false,
        reports: false,
        clientCommunications: false,
        filesAndMedia: false,
        notes: 'JOBS',
      },
    });
    assert.equal(
      (await api('POST', `/notes/${clientNote.id}/export`, {}, cookies.office)).status,
      403,
      'not without client notes',
    );
    assert.equal((await api('POST', `/notes/${onJob.id}/export`, {}, cookies.office)).status, 202, 'job notes still');
    assert.equal(
      (await api('POST', `/notes/${clientNote.id}/export`, {}, cookies.outsider)).status,
      404,
      'another company',
    );
    assert.equal(
      (await api('POST', `/notes/${clientNote.id}/export`, { to: 'someone@example.invalid' })).status,
      400,
      'the address cannot be chosen',
    );
  });

  await t.test('an export for someone deactivated before it goes out is not sent', async () => {
    const note = await noteWith('JOB', job.id, 5, `Before leaving ${suffix}`);
    const queued = await ok('POST', `/notes/${note.id}/export`, {}, cookies.field);
    await db.user.update({ where: { id: users.field.id }, data: { active: false } });
    const { message, event } = await deliver(queued.outboxId);
    assert.equal(message, null);
    assert.deepEqual([event.status, event.lastError], ['NEEDS_CONFIGURATION', 'USER_INACTIVE']);
  });
});
