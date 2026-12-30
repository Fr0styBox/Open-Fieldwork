import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Shared-bucket storage (docs/features/storage.md): every object under S3_KEY_PREFIX in a shared bucket, bucket management off.
// Runs against the local S3-compatible store with its static keys; a raw client without the prefix checks where the
// objects really are. (AWS S3 and the instance role are covered by unit tests and the readiness checklist, not here.)
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const {
  S3Client,
  HeadBucketCommand,
  CreateBucketCommand,
  PutObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  GetObjectCommand,
} = require('@aws-sdk/client-s3');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
const db = new PrismaService(),
  suffix = randomUUID().replaceAll('-', '').slice(0, 10);
const prefix = `open-fieldwork-it-${suffix}/`,
  outsideKey = `other-app-${suffix}/sentinel.txt`;
const password = `Prefix-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
const bucket = process.env.S3_BUCKET || 'open-fieldwork';
const raw = new S3Client({
  endpoint: process.env.S3_ENDPOINT,
  region: process.env.S3_REGION || 'us-east-1',
  forcePathStyle: true,
  credentials: { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY },
});
const savedEnv = {
  S3_KEY_PREFIX: process.env.S3_KEY_PREFIX,
  S3_MANAGE_BUCKET: process.env.S3_MANAGE_BUCKET,
  UPLOAD_CLEANUP: process.env.UPLOAD_CLEANUP,
};
let server,
  logs = '',
  company,
  cookie,
  client;
const exists = async (key) => {
  try {
    await raw.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch (error) {
    if (error.$metadata?.httpStatusCode === 404) return false;
    throw error;
  }
};
async function api(method, path, body) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  assert.ok(response.ok, `${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
  return data;
}
function startApi(env) {
  const child = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  return { child, output: () => output };
}

before(async () => {
  try {
    await raw.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (error) {
    if (error.$metadata?.httpStatusCode !== 404) throw error;
    await raw.send(new CreateBucketCommand({ Bucket: bucket }));
  }
  await raw.send(
    new PutObjectCommand({ Bucket: bucket, Key: outsideKey, Body: 'another application', ContentType: 'text/plain' }),
  );
  company = await db.company.create({
    data: { name: `Storage prefix verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const admin = await db.user.create({
    data: {
      name: 'prefix-admin',
      role: 'ADMIN',
      companyId: company.id,
      active: true,
      passwordHash: await hashPassword(password),
      email: `prefix-admin-${suffix}@example.invalid`,
    },
  });
  ({ child: server } = startApi({ S3_KEY_PREFIX: prefix, S3_MANAGE_BUCKET: 'false', UPLOAD_CLEANUP: 'on' }));
  server.stdout.on('data', (chunk) => {
    logs += chunk;
  });
  server.stderr.on('data', (chunk) => {
    logs += chunk;
  });
  let ready = false;
  for (let attempt = 0; attempt < 240 && !ready; attempt++) {
    if (server.exitCode !== null) throw new Error(`API exited: ${logs}`);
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
  cookie = login.headers.get('set-cookie').split(';')[0];
  client = await api('POST', '/clients', { name: `Prefix client ${suffix}` });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  for (const [key, value] of Object.entries(savedEnv))
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  // Remove this run's objects only: everything under its prefix, and its sentinel.
  const listed = await raw.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }));
  for (const object of listed.Contents ?? [])
    await raw.send(new DeleteObjectCommand({ Bucket: bucket, Key: object.Key }));
  await raw.send(new DeleteObjectCommand({ Bucket: bucket, Key: outsideKey }));
  await db.$disconnect();
});

test('storage prefix: uploads, downloads and removals stay under S3_KEY_PREFIX; the database keeps logical keys', async (t) => {
  let attachment, objectKey;
  const body = `Site plan for ${suffix}\n`;
  await t.test('a browser upload through the signed address lands under the prefix', async () => {
    const begun = await api('POST', `/clients/${client.id}/attachments`, {
      fileName: 'plan.txt',
      contentType: 'text/plain',
      size: Buffer.byteLength(body),
    });
    const url = new URL(begun.uploadUrl);
    assert.ok(url.pathname.startsWith(`/${bucket}/${prefix}${company.id}/clients/${client.id}/`), url.pathname);
    const put = await fetch(begun.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body });
    assert.equal(put.status, 200);
    assert.equal((await api('POST', `/attachments/${begun.id}/complete`, {})).status, 'READY');
    attachment = await db.attachment.findUniqueOrThrow({ where: { id: begun.id } });
    objectKey = attachment.objectKey;
    assert.ok(
      objectKey.startsWith(`${company.id}/clients/`) && !objectKey.startsWith(prefix),
      'the database keeps the logical key',
    );
    assert.equal(await exists(prefix + objectKey), true, 'the object is under the prefix');
    assert.equal(await exists(objectKey), false, 'and nowhere else');
  });

  await t.test('a download through the signed address reads the object under the prefix', async () => {
    const { url } = await api('GET', `/attachments/${attachment.id}/download`);
    assert.ok(new URL(url).pathname.startsWith(`/${bucket}/${prefix}`));
    assert.equal(await (await fetch(url)).text(), body);
  });

  await t.test("the API's own reads and removals use the prefix and cannot reach other objects", async () => {
    Object.assign(process.env, { S3_KEY_PREFIX: prefix, S3_MANAGE_BUCKET: 'false', UPLOAD_CLEANUP: 'on' });
    const { StorageService } = require('../../apps/api/dist/storage/storage.module.js');
    const storage = new StorageService();
    const read = await storage.s3().send(new GetObjectCommand({ Bucket: storage.bucket, Key: objectKey }));
    assert.equal(await read.Body.transformToString(), body);
    // A key that tries to climb out of the prefix is refused before any request.
    assert.equal(await storage.discard([`../${outsideKey}`, `/${outsideKey}`]), 0);
    await assert.rejects(
      storage.s3().send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: `../${outsideKey}` })),
      /Invalid storage key/,
    );
    // The other application's key names a different object once prefixed: deleting it leaves the real one alone.
    await storage.s3().send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: outsideKey }));
    assert.equal(await exists(outsideKey), true, 'the object outside the prefix is untouched');
    assert.equal(await storage.discard([objectKey]), 1);
    assert.equal(await exists(prefix + objectKey), false, 'the Open Fieldwork object is removed');
    assert.equal(await exists(outsideKey), true);
  });

  await t.test('a shared-bucket prefix with bucket management on stops the API at start', async () => {
    const bad = startApi({ S3_KEY_PREFIX: prefix, S3_MANAGE_BUCKET: 'true', PORT: '4291' });
    const code = await new Promise((resolve) => bad.child.once('exit', resolve));
    assert.notEqual(code, 0);
    assert.match(bad.output(), /S3_MANAGE_BUCKET must be false with S3_KEY_PREFIX/);
    const half = startApi({ S3_SECRET_KEY: '', PORT: '4291' });
    assert.notEqual(await new Promise((resolve) => half.child.once('exit', resolve)), 0);
    assert.match(half.output(), /Set both S3_ACCESS_KEY and S3_SECRET_KEY, or neither/);
  });
});
