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
const password = `Offline-sync-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  fieldCookie,
  users,
  job,
  instance;
async function api(method, path, body, cookie = fieldCookie) {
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
async function ok(method, path, body, cookie = fieldCookie) {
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
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

before(async () => {
  company = await db.company.create({
    data: { name: `Offline sync verification ${suffix}`, timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  users = { admin: await user('os-admin', 'ADMIN'), field: await user('os-field', 'FIELD') };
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
    if (server.exitCode !== null) throw new Error(`Offline sync API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Offline sync API readiness failed: ${logs}`);
  [adminCookie, fieldCookie] = await Promise.all([users.admin, users.field].map(login));
  await ok(
    'POST',
    '/checklist-templates',
    {
      name: `Roof check ${suffix}`,
      autoAttachJobs: true,
      autoAttachAssessments: false,
      sections: [
        {
          id: 'roof',
          title: 'Roof',
          fields: [
            { id: 'condition', type: 'SHORT_TEXT', label: 'Condition', required: true },
            { id: 'photos', type: 'IMAGE', label: 'Photos', required: false },
          ],
        },
      ],
    },
    adminCookie,
  );
  const client = await ok(
    'POST',
    '/clients',
    { name: `Offline client ${suffix}`, email: `client-${suffix}@example.invalid` },
    adminCookie,
  );
  job = await ok(
    'POST',
    '/jobs',
    { clientId: client.id, title: 'Gutter repair', lineItems: [{ name: 'Repair', quantity: 1, unitPriceCents: 2500 }] },
    adminCookie,
  );
  const visit = await ok(
    'POST',
    `/jobs/${job.id}/visits`,
    { startAt: '2040-02-01T04:30:00.000Z', endAt: '2040-02-01T05:30:00.000Z', assignedUserIds: [users.field.id] },
    adminCookie,
  );
  [instance] = await ok('GET', `/visits/${visit.id}/checklists`);
  assert.ok(instance, 'the visit has the roof checklist');
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

// Notes, files and checklist answers made offline sync later, once each (docs/features/offline.md).
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const iso = (value) => new Date(value).toISOString();

test('offline notes, files and checklists', async (t) => {
  await t.test('a note written offline syncs once, shows when it was written and names its author', async () => {
    const key = randomUUID(),
      writtenAt = ago(45);
    const note = await ok('POST', `/jobs/${job.id}/notes`, {
      body: 'Downpipe cracked at the corner',
      idempotencyKey: key,
      clientAt: writtenAt,
    });
    assert.equal(iso(note.createdAt), iso(writtenAt), 'the note shows when it was written on the device');
    assert.equal(note.fingerprint, undefined);
    assert.equal(note.idempotencyKey, undefined);
    const again = await ok('POST', `/jobs/${job.id}/notes`, {
      body: 'Downpipe cracked at the corner',
      idempotencyKey: key,
      clientAt: writtenAt,
    });
    assert.equal(again.id, note.id, 'syncing the same note twice keeps one note');
    const other = await api('POST', `/jobs/${job.id}/notes`, {
      body: 'Something else',
      idempotencyKey: key,
      clientAt: writtenAt,
    });
    assert.deepEqual([other.status, other.data.message], [409, 'Idempotency key already used for a different note']);
    const ahead = await ok('POST', `/jobs/${job.id}/notes`, {
      body: 'Clock far ahead',
      idempotencyKey: randomUUID(),
      clientAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    const old = await ok('POST', `/jobs/${job.id}/notes`, {
      body: 'Written long ago',
      idempotencyKey: randomUUID(),
      clientAt: ago(8 * 24 * 60),
    });
    for (const row of [ahead, old])
      assert.ok(
        Math.abs(new Date(row.createdAt).getTime() - Date.now()) < 60_000,
        'an implausible device time falls back to the server time; the note is kept',
      );
    const online = await ok('POST', `/jobs/${job.id}/notes`, { body: 'Written online' });
    assert.ok(Math.abs(new Date(online.createdAt).getTime() - Date.now()) < 60_000);
    assert.equal(await db.note.count({ where: { jobId: job.id } }), 4);
    const audit = await db.auditLog.findFirst({ where: { companyId: company.id, entityId: note.id } });
    assert.deepEqual(
      [audit.action, audit.metadata.recordedOffline, audit.metadata.clientAt],
      ['note.created', true, writtenAt],
    );
    const onlineAudit = await db.auditLog.findFirst({ where: { companyId: company.id, entityId: online.id } });
    assert.equal(onlineAudit.metadata, null, 'online notes are not marked');
    const detail = await ok('GET', `/jobs/${job.id}`);
    const shown = detail.notes.find((row) => row.id === note.id);
    assert.deepEqual([shown.author.name, shown.fingerprint, shown.idempotencyKey], ['os-field', undefined, undefined]);
    assert.equal(detail.notes.at(-1).id, note.id, 'the offline note sorts by when it was written');
  });

  await t.test('a file kept offline asks for its upload once and survives an interrupted upload', async () => {
    const key = randomUUID(),
      file = { fileName: 'gutter.png', contentType: 'image/png', size: pixel.length, idempotencyKey: key };
    const first = await ok('POST', `/jobs/${job.id}/attachments`, file);
    assert.deepEqual([first.status, typeof first.uploadUrl], ['PENDING', 'string']);
    // The connection dropped before the file was sent: the retry gets the same attachment and a new upload address.
    const retry = await ok('POST', `/jobs/${job.id}/attachments`, file);
    assert.deepEqual([retry.id, retry.status, typeof retry.uploadUrl], [first.id, 'PENDING', 'string']);
    assert.equal(
      (await api('POST', `/attachments/${first.id}/complete`)).status,
      400,
      'an upload that never arrived cannot complete',
    );
    const put = await fetch(retry.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: pixel });
    assert.equal(put.status, 200);
    // Two tabs (or devices) syncing the same upload complete it at once: it is ready, and audited, once.
    const completions = await Promise.all([1, 2].map(() => ok('POST', `/attachments/${first.id}/complete`)));
    assert.deepEqual(
      completions.map((row) => row.status),
      ['READY', 'READY'],
    );
    assert.equal(
      await db.auditLog.count({ where: { companyId: company.id, action: 'attachment.uploaded', entityId: first.id } }),
      1,
    );
    const done = await ok('POST', `/jobs/${job.id}/attachments`, file);
    assert.deepEqual(
      [done.id, done.status, done.uploadUrl],
      [first.id, 'READY', null],
      'a finished upload is not asked for again',
    );
    const reused = await api('POST', `/jobs/${job.id}/attachments`, { ...file, fileName: 'other.png' });
    assert.deepEqual(
      [reused.status, reused.data.message],
      [409, 'Idempotency key already used for a different upload'],
    );
    const files = await ok('GET', `/jobs/${job.id}/attachments`);
    assert.deepEqual(
      files.map((row) => row.fileName),
      ['gutter.png'],
      'one file',
    );
    assert.equal(await db.attachment.count({ where: { jobId: job.id } }), 1);
  });

  await t.test(
    'checklist images and answers saved offline sync in order; a checklist changed elsewhere is refused',
    async () => {
      const assetKey = randomUUID(),
        image = {
          fieldId: 'photos',
          fileName: 'roof.png',
          contentType: 'image/png',
          size: pixel.length,
          idempotencyKey: assetKey,
        };
      const asset = await ok('POST', `/checklist-instances/${instance.id}/assets`, image);
      const assetRetry = await ok('POST', `/checklist-instances/${instance.id}/assets`, image);
      assert.deepEqual([assetRetry.id, assetRetry.status], [asset.id, 'PENDING']);
      assert.equal(
        (await fetch(assetRetry.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: pixel }))
          .status,
        200,
      );
      assert.equal((await ok('POST', `/checklist-assets/${asset.id}/complete`)).status, 'READY');
      assert.deepEqual(
        await ok('POST', `/checklist-instances/${instance.id}/assets`, image).then((row) => [
          row.id,
          row.status,
          row.uploadUrl,
        ]),
        [asset.id, 'READY', null],
      );
      const otherImage = await api('POST', `/checklist-instances/${instance.id}/assets`, {
        ...image,
        size: pixel.length + 1,
      });
      assert.equal(otherImage.status, 409);
      // Two saves made offline: the second was saved on top of the first, so it carries the next version.
      const firstKey = randomUUID(),
        firstAt = ago(20);
      const firstSave = {
        version: instance.version,
        idempotencyKey: firstKey,
        clientAt: firstAt,
        answers: { condition: 'Moss on north side', photos: { assetIds: [asset.id] } },
      };
      const saved = await ok('POST', `/checklist-instances/${instance.id}/save`, firstSave);
      assert.equal(saved.version, instance.version + 1);
      const second = await ok('POST', `/checklist-instances/${instance.id}/save`, {
        version: instance.version + 1,
        idempotencyKey: randomUUID(),
        clientAt: ago(15),
        answers: { condition: 'Moss on north side; cleared', photos: { assetIds: [asset.id] } },
      });
      assert.equal(second.version, instance.version + 2);
      const replay = await ok('POST', `/checklist-instances/${instance.id}/save`, firstSave);
      assert.equal(replay.version, instance.version + 1, 'a repeated sync returns the first save');
      const history = await ok('GET', `/checklist-instances/${instance.id}/history`);
      assert.equal(history.items.length, 2, 'two saves, no duplicates');
      const audit = await db.auditLog.findMany({
        where: { companyId: company.id, action: 'checklist.saved', entityId: instance.id },
        orderBy: { createdAt: 'asc' },
      });
      assert.deepEqual(
        audit.map((row) => [row.metadata.recordedOffline, row.metadata.version]),
        [
          [true, instance.version + 1],
          [true, instance.version + 2],
        ],
      );
      // Someone else saved meanwhile: a save made offline on the old version is refused rather than overwriting theirs.
      await ok(
        'POST',
        `/checklist-instances/${instance.id}/save`,
        { version: instance.version + 2, idempotencyKey: randomUUID(), answers: { condition: 'Office correction' } },
        adminCookie,
      );
      const stale = await api('POST', `/checklist-instances/${instance.id}/save`, {
        version: instance.version + 2,
        idempotencyKey: randomUUID(),
        clientAt: ago(5),
        answers: { condition: 'Field update' },
      });
      assert.deepEqual([stale.status, stale.data.message], [409, 'Checklist changed; refresh before saving']);
      assert.equal((await ok('GET', `/checklist-instances/${instance.id}`)).answers.condition, 'Office correction');
    },
  );
});
