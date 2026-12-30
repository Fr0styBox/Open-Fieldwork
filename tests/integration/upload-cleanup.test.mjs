import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// With UPLOAD_CLEANUP=on, an unfinished upload expires after the TTL and
// a completed sealed upload keeps only its sealed copy.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const { StorageService } = require('../../apps/api/dist/storage/storage.module.js');
const { UploadCleanupService } = require('../../apps/api/dist/storage/upload-cleanup.js');
const { HeadObjectCommand } = require('@aws-sdk/client-s3');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Cleanup-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
const HOUR = 3_600_000,
  DAY = 24 * HOUR;
let server,
  logs = '',
  company,
  adminCookie,
  client,
  storage,
  cleanup;
const saved = { cleanup: process.env.UPLOAD_CLEANUP, ttl: process.env.UPLOAD_PENDING_TTL_HOURS };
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
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
async function put(url, body, type = 'image/png') {
  const response = await fetch(url, { method: 'PUT', headers: { 'Content-Type': type }, body });
  assert.equal(response.status, 200);
}
/** Whether storage still holds the object (HEAD 200) or not (404). */
async function stored(key) {
  try {
    await storage.s3().send(new HeadObjectCommand({ Bucket: storage.bucket, Key: key }));
    return true;
  } catch (error) {
    if (error.$metadata?.httpStatusCode === 404) return false;
    throw error;
  }
}
const ago = (hours) => new Date(Date.now() - hours * HOUR);

before(async () => {
  // The suite's own process removes objects through the same service, so it uses the server's settings.
  Object.assign(process.env, { UPLOAD_CLEANUP: 'on', UPLOAD_PENDING_TTL_HOURS: '48' });
  company = await db.company.create({
    data: { name: `Cleanup verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const admin = await db.user.create({
    data: {
      name: 'cleanup-admin',
      role: 'ADMIN',
      companyId: company.id,
      active: true,
      passwordHash: await hashPassword(password),
      email: `cleanup-admin-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Cleanup API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Cleanup API readiness failed: ${logs}`);
  const login = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: admin.email, password }),
  });
  assert.equal(login.status, 201);
  adminCookie = login.headers.get('set-cookie').split(';')[0];
  client = await ok('POST', '/clients', {
    name: `Cleanup client ${suffix}`,
    email: `cleanup-${suffix}@example.invalid`,
  });
  storage = new StorageService();
  cleanup = new UploadCleanupService(db, storage);
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  for (const [key, value] of [
    ['UPLOAD_CLEANUP', saved.cleanup],
    ['UPLOAD_PENDING_TTL_HOURS', saved.ttl],
  ])
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: company.id, status: 'PENDING' },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

test('upload cleanup: sealed uploads keep one file; unfinished uploads expire', async (t) => {
  await t.test(
    'completing a logo, an item image, a receipt and a checklist image removes the raw upload and keeps the sealed copy',
    async () => {
      const logo = await ok('POST', '/settings/logo', {
        fileName: 'logo.png',
        contentType: 'image/png',
        size: pixel.length,
      });
      await put(logo.uploadUrl, pixel);
      await ok('POST', `/settings/logo/${logo.id}/complete`, {});
      const image = await ok('POST', '/item-images', {
        fileName: 'item.png',
        contentType: 'image/png',
        size: pixel.length,
      });
      await put(image.uploadUrl, pixel);
      await ok('POST', `/item-images/${image.id}/complete`, {});
      const expense = await ok('POST', '/expenses', {
        name: `Fuel ${suffix}`,
        amountCents: 1500,
        expenseDate: '2026-10-01',
        idempotencyKey: randomUUID(),
      });
      const receipt = await ok('POST', `/expenses/${expense.id}/receipts`, {
        version: expense.version,
        fileName: 'receipt.png',
        contentType: 'image/png',
        size: pixel.length,
      });
      await put(receipt.uploadUrl, pixel);
      await ok('POST', `/expense-receipts/${receipt.id}/complete`, {});
      const job = await ok('POST', '/jobs', {
        clientId: client.id,
        title: `Cleanup job ${suffix}`,
        lineItems: [{ name: 'Check', quantity: 1, unitPriceCents: 1000 }],
      });
      const template = await ok('POST', '/checklist-templates', {
        name: `Cleanup form ${suffix}`,
        description: 'Synthetic',
        autoAttachJobs: false,
        autoAttachAssessments: false,
        sections: [
          { id: 'main', title: 'Main', fields: [{ id: 'photo', type: 'IMAGE', label: 'Photo', required: false }] },
        ],
      });
      const visit = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: '2040-03-05T04:30:00.000Z',
        endAt: '2040-03-05T05:30:00.000Z',
        assignedUserIds: [],
      });
      await ok('POST', `/jobs/${job.id}/checklists`, { templateId: template.id });
      const instance = (await ok('GET', `/visits/${visit.id}/checklists`))[0];
      const asset = await ok('POST', `/checklist-instances/${instance.id}/assets`, {
        fieldId: 'photo',
        fileName: 'photo.png',
        contentType: 'image/png',
        size: pixel.length,
      });
      await put(asset.uploadUrl, pixel);
      await ok('POST', `/checklist-assets/${asset.id}/complete`, {});
      const rows = [
        await db.companyLogo.findUniqueOrThrow({ where: { id: logo.id } }),
        await db.itemImage.findUniqueOrThrow({ where: { id: image.id } }),
        await db.expenseReceipt.findUniqueOrThrow({ where: { id: receipt.id } }),
        await db.checklistAsset.findUniqueOrThrow({ where: { id: asset.id } }),
      ];
      for (const row of rows) {
        assert.equal(row.status, 'READY');
        assert.deepEqual(
          [await stored(row.objectKey), await stored(row.sealedKey)],
          [false, true],
          `${row.objectKey}: only the sealed copy is kept`,
        );
      }
      const served = await fetch(`${base}/item-images/${image.id}`, {
        headers: { Origin: origin, Cookie: adminCookie },
      });
      assert.deepEqual(
        [served.status, Buffer.from(await served.arrayBuffer()).equals(pixel)],
        [200, true],
        'the sealed image is still served',
      );
      // Completing again finds the sealed upload and removes nothing.
      await ok('POST', `/item-images/${image.id}/complete`, {});
      assert.equal(await stored(rows[1].sealedKey), true);
    },
  );

  const old = {},
    recent = {};
  await t.test(
    'unfinished uploads older than the TTL are removed with their bytes and audited; newer ones and finished ones stay',
    async () => {
      // Uploads that never finished: some sent their bytes, some did not.
      const file = await ok('POST', `/clients/${client.id}/attachments`, {
        fileName: 'plan.pdf',
        contentType: 'application/pdf',
        size: 40,
      });
      await put(file.uploadUrl, Buffer.alloc(40, 37), 'application/pdf');
      const logo = await ok('POST', '/settings/logo', {
        fileName: 'never.png',
        contentType: 'image/png',
        size: pixel.length,
      });
      const image = await ok('POST', '/item-images', {
        fileName: 'never.png',
        contentType: 'image/png',
        size: pixel.length,
      });
      await put(image.uploadUrl, pixel);
      const expense = await ok('POST', '/expenses', {
        name: `Parts ${suffix}`,
        amountCents: 900,
        expenseDate: '2026-10-02',
        idempotencyKey: randomUUID(),
      });
      const receipt = await ok('POST', `/expenses/${expense.id}/receipts`, {
        version: expense.version,
        fileName: 'never.png',
        contentType: 'image/png',
        size: pixel.length,
      });
      const removedReceipt = await ok('POST', `/expenses/${expense.id}/receipts`, {
        version: receipt.expenseVersion,
        fileName: 'removed.png',
        contentType: 'image/png',
        size: pixel.length,
      });
      await ok('DELETE', `/expense-receipts/${removedReceipt.id}`, {
        version: removedReceipt.expenseVersion,
        reason: 'Wrong photo',
      });
      Object.assign(old, { file, logo, image, receipt, removedReceipt });
      const day = new Date(ago(72));
      await db.attachment.update({ where: { id: file.id }, data: { createdAt: day } });
      await db.companyLogo.update({ where: { id: logo.id }, data: { createdAt: day } });
      await db.itemImage.update({ where: { id: image.id }, data: { createdAt: day } });
      await db.expenseReceipt.updateMany({
        where: { id: { in: [receipt.id, removedReceipt.id] } },
        data: { createdAt: day },
      });
      // One still within the TTL.
      recent.file = await ok('POST', `/clients/${client.id}/attachments`, {
        fileName: 'today.pdf',
        contentType: 'application/pdf',
        size: 40,
      });
      await db.attachment.update({ where: { id: recent.file.id }, data: { createdAt: ago(47) } });
      const keys = {
        file: (await db.attachment.findUniqueOrThrow({ where: { id: file.id } })).objectKey,
        image: (await db.itemImage.findUniqueOrThrow({ where: { id: image.id } })).objectKey,
      };
      assert.deepEqual(
        [await stored(keys.file), await stored(keys.image)],
        [true, true],
        'their bytes reached storage',
      );

      const expired = await cleanup.sweepOnce(new Date(), true, company.id);
      assert.deepEqual(
        expired,
        { attachment: 1, checklistAsset: 0, expenseReceipt: 1, itemImage: 1, companyLogo: 1, requestFormImage: 0 },
        'only the four old unfinished uploads of this company',
      );
      assert.equal(await db.attachment.findUnique({ where: { id: file.id } }), null);
      assert.equal(await db.companyLogo.findUnique({ where: { id: logo.id } }), null);
      assert.equal(await db.itemImage.findUnique({ where: { id: image.id } }), null);
      assert.equal(await db.expenseReceipt.findUnique({ where: { id: receipt.id } }), null);
      assert.deepEqual([await stored(keys.file), await stored(keys.image)], [false, false], 'the bytes went with them');
      assert.ok(await db.attachment.findUnique({ where: { id: recent.file.id } }), 'an upload within the TTL stays');
      assert.ok(
        (await db.expenseReceipt.findUnique({ where: { id: removedReceipt.id } })).deletedAt,
        'a receipt removed with a reason keeps its record',
      );
      assert.equal(
        await db.companyLogo.count({ where: { companyId: company.id, status: 'READY' } }),
        1,
        'the sealed logo stays',
      );
      const audits = await db.auditLog.findMany({
        where: { companyId: company.id, action: 'upload.pending_expired' },
        orderBy: { createdAt: 'asc' },
      });
      assert.deepEqual(
        new Set(audits.map((audit) => `${audit.entityType}:${audit.metadata.kind}`)),
        new Set(['attachment:attachment', 'company:companyLogo', 'item_image:itemImage', 'expense:expenseReceipt']),
      );
      assert.ok(
        audits.every((audit) => audit.actorId === null && audit.metadata.fileName && audit.metadata.requestedAt),
        'an automatic action with the file name and when it was requested',
      );
      assert.equal(audits.find((audit) => audit.metadata.kind === 'expenseReceipt').entityId, expense.id);
    },
  );

  await t.test('an expired upload can no longer be completed; the hourly gate skips a second pass', async () => {
    assert.equal((await api('POST', `/attachments/${old.file.id}/complete`, {})).status, 404);
    assert.equal((await api('POST', `/item-images/${old.image.id}/complete`, {})).status, 404);
    await db.attachment.update({ where: { id: recent.file.id }, data: { createdAt: ago(72) } });
    const skipped = await cleanup.sweepOnce(new Date(), false, company.id);
    assert.deepEqual(Object.values(skipped), [0, 0, 0, 0, 0, 0], 'within the hour nothing runs');
    assert.ok(await db.attachment.findUnique({ where: { id: recent.file.id } }));
  });

  await t.test('a job held only by an unfinished file can be deleted once the file expires', async () => {
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      title: `Short job ${suffix}`,
      lineItems: [{ name: 'Visit', quantity: 1, unitPriceCents: 500 }],
    });
    const file = await ok('POST', `/jobs/${job.id}/attachments`, {
      fileName: 'site.png',
      contentType: 'image/png',
      size: pixel.length,
    });
    const blocked = await api('DELETE', `/jobs/${job.id}`, {});
    assert.equal(blocked.status, 409, JSON.stringify(blocked.data));
    await db.attachment.update({ where: { id: file.id }, data: { createdAt: ago(49) } });
    await cleanup.sweepOnce(new Date(Date.now() + 2 * HOUR), true, company.id);
    assert.equal(await db.attachment.findUnique({ where: { id: file.id } }), null);
    assert.equal((await api('DELETE', `/jobs/${job.id}`, {})).status, 200);
  });

  await t.test('with UPLOAD_CLEANUP off nothing is removed', async () => {
    process.env.UPLOAD_CLEANUP = 'off';
    try {
      const file = await ok('POST', `/clients/${client.id}/attachments`, {
        fileName: 'kept.pdf',
        contentType: 'application/pdf',
        size: 40,
      });
      await db.attachment.update({ where: { id: file.id }, data: { createdAt: new Date(Date.now() - 30 * DAY) } });
      assert.deepEqual(Object.values(await cleanup.sweepOnce(new Date(), true, company.id)), [0, 0, 0, 0, 0, 0]);
      assert.ok(await db.attachment.findUnique({ where: { id: file.id } }));
    } finally {
      process.env.UPLOAD_CLEANUP = 'on';
    }
  });
});
