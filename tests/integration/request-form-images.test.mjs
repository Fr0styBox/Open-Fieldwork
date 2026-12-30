import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Images a client uploads on a public request form
// (docs/features/request-forms.md "Images").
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
const password = `Request-images-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const saved = { cleanup: process.env.UPLOAD_CLEANUP, ttl: process.env.UPLOAD_PENDING_TTL_HOURS };
let server,
  logs = '',
  company,
  foreign,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  form,
  other,
  storage;
async function api(method, path, body, cookie = adminCookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, cookie = adminCookie) {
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
const stored = async (key) => {
  try {
    await storage.s3().send(new HeadObjectCommand({ Bucket: storage.bucket, Key: key }));
    return true;
  } catch {
    return false;
  }
};
const pub = (slug, path, body, sender = `198.51.100.${Math.floor(Math.random() * 200) + 1}`) =>
  api('POST', `/public/request-forms/${slug}/${path}`, body, null, { 'X-Forwarded-For': sender });
const contact = () => ({
  firstName: 'Meera',
  lastName: 'Iyer',
  email: `meera-${suffix}@example.invalid`,
  phone: '',
  address: '9 Synthetic Road',
  city: 'Kochi',
  postalCode: '682001',
});
const submit = (slug, answers, sender) =>
  pub(slug, 'submissions', { contact: contact(), consent: false, answers, idempotencyKey: randomUUID() }, sender);
/** Start, send and finish one image: the full browser flow. */
async function upload(slug, questionId = 'site', bytes = pixel, fileName = 'yard.png', finish = true) {
  const started = await pub(slug, 'images', { questionId, fileName, contentType: 'image/png', size: bytes.length });
  assert.equal(started.status, 201, JSON.stringify(started.data));
  assert.equal(
    (await fetch(started.data.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: bytes }))
      .status,
    200,
  );
  if (finish)
    assert.equal((await pub(slug, `images/${started.data.id}/complete`, { token: started.data.token })).status, 201);
  return started.data;
}

before(async () => {
  company = await db.company.create({
    data: { name: `Request images verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreign = await db.company.create({ data: { name: `Request images isolation ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, outsider] = await Promise.all([
    user('ri-admin', 'ADMIN'),
    user('ri-office', 'OFFICE'),
    user('ri-field', 'FIELD'),
    user('ri-outsider', 'ADMIN', foreign.id),
  ]);
  // The API discards raw uploads after sealing only with cleanup on (as in deployment).
  Object.assign(process.env, { UPLOAD_CLEANUP: 'on', UPLOAD_PENDING_TTL_HOURS: '48' });
  storage = new StorageService();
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
    if (server.exitCode !== null) throw new Error(`Request images API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Request images API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  const sections = [
    {
      id: 'details',
      title: 'Service details',
      questions: [
        { id: 'describe', type: 'LONG', label: 'What needs doing?', required: false },
        { id: 'site', type: 'IMAGE', label: 'Photos of the area', required: true },
      ],
    },
  ];
  form = await ok('POST', '/request-forms', {
    title: `Garden photos ${suffix}`,
    pages: false,
    active: true,
    isDefault: false,
    sections,
  });
  other = await ok('POST', '/request-forms', {
    title: `Other photos ${suffix}`,
    pages: false,
    active: true,
    isDefault: false,
    sections: [
      { id: 'more', title: 'More', questions: [{ id: 'site', type: 'IMAGE', label: 'Photos', required: false }] },
    ],
  });
});
after(async () => {
  for (const [key, value] of [
    ['UPLOAD_CLEANUP', saved.cleanup],
    ['UPLOAD_PENDING_TTL_HOURS', saved.ttl],
  ])
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  for (const row of [company, foreign])
    if (row)
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
  await db.$disconnect();
});

test('request form images', async (t) => {
  let first, request;
  await t.test('an image question is part of a form, and its uploads are checked before they start', async () => {
    assert.equal(form.sections[0].questions[1].type, 'IMAGE');
    const bad = await ok('POST', '/request-forms', {
      title: `Bad ${suffix}`,
      pages: false,
      active: false,
      isDefault: false,
      sections: [
        { id: 'x1xx', title: 'X', questions: [{ id: 'pics', type: 'IMAGE', label: 'Pics', required: false }] },
      ],
    });
    assert.equal(bad.sections[0].questions[0].type, 'IMAGE');
    const begin = (body) =>
      pub(form.slug, 'images', {
        questionId: 'site',
        fileName: 'yard.png',
        contentType: 'image/png',
        size: 1000,
        ...body,
      });
    assert.equal((await begin({ questionId: 'nope' })).status, 400, 'an unknown question');
    assert.equal((await begin({ questionId: 'describe' })).status, 400, 'not an image question');
    assert.equal((await begin({ contentType: 'image/gif', fileName: 'yard.gif' })).status, 400, 'GIF is not taken');
    assert.equal(
      (await begin({ contentType: 'image/heic', fileName: 'yard.heic' })).status,
      400,
      'HEIC is not read yet',
    );
    assert.equal((await begin({ size: 10 * 1024 * 1024 + 1 })).status, 400, 'over 10 MB');
    assert.equal((await begin({ fileName: '../yard.png' })).status, 400, 'a path in the name');
    assert.equal((await begin({ extra: true })).status, 400, 'unknown keys');
    assert.equal(
      (
        await pub('notaformslug00', 'images', {
          questionId: 'site',
          fileName: 'yard.png',
          contentType: 'image/png',
          size: 1000,
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await pub(bad.slug, 'images', {
          questionId: 'pics',
          fileName: 'yard.png',
          contentType: 'image/png',
          size: 1000,
        })
      ).status,
      404,
      'an unpublished form',
    );
    const withoutOrigin = await fetch(`${base}/public/request-forms/${form.slug}/images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId: 'site', fileName: 'yard.png', contentType: 'image/png', size: 1000 }),
    });
    assert.equal(withoutOrigin.status, 403, 'only from the web app');
  });

  await t.test('an upload is finished with its token: the bytes are checked and sealed', async () => {
    first = await upload(form.slug, 'site', pixel, 'yard.png', false);
    assert.match(first.token, /^[a-f0-9]{64}$/);
    assert.equal(first.expiresInSeconds, 300);
    const row = await db.requestFormImage.findUniqueOrThrow({ where: { id: first.id } });
    assert.deepEqual(
      [row.status, row.formId, row.companyId, row.questionId, row.requestId],
      ['PENDING', form.id, company.id, 'site', null],
    );
    assert.equal(
      row.tokenHash,
      createHash('sha256').update(first.token).digest('hex'),
      'only the hash of the token is kept',
    );
    assert.equal(
      (await pub(form.slug, `images/${first.id}/complete`, { token: 'b'.repeat(64) })).status,
      404,
      'a wrong token reads as missing',
    );
    assert.equal(
      (await pub(other.slug, `images/${first.id}/complete`, { token: first.token })).status,
      404,
      'through another form',
    );
    const done = await pub(form.slug, `images/${first.id}/complete`, { token: first.token });
    assert.deepEqual([done.status, done.data.status, done.data.width, done.data.height], [201, 'READY', 1, 1]);
    assert.deepEqual(
      (await pub(form.slug, `images/${first.id}/complete`, { token: first.token })).data.status,
      'READY',
      'finishing again is harmless',
    );
    const sealed = await db.requestFormImage.findUniqueOrThrow({ where: { id: first.id } });
    assert.equal(sealed.sha256, createHash('sha256').update(pixel).digest('hex'));
    assert.deepEqual(
      [await stored(sealed.sealedKey), await stored(sealed.objectKey)],
      [true, false],
      'only the sealed copy is kept',
    );
    // Bytes that are not a PNG are refused and the upload stays unfinished.
    const corrupt = await upload(form.slug, 'site', Buffer.alloc(pixel.length, 65), 'corrupt.png', false);
    assert.equal((await pub(form.slug, `images/${corrupt.id}/complete`, { token: corrupt.token })).status, 400);
    assert.equal((await db.requestFormImage.findUniqueOrThrow({ where: { id: corrupt.id } })).status, 'PENDING');
  });

  await t.test('the submission sends its images; the request claims each once', async () => {
    const second = await upload(form.slug);
    assert.equal((await submit(form.slug, {})).data.answers.site, 'This question is required');
    const unfinished = await upload(form.slug, 'site', pixel, 'later.png', false);
    const wrong = await submit(form.slug, { site: [{ id: unfinished.id, token: unfinished.token }] });
    assert.deepEqual(
      [wrong.status, wrong.data.answers.site],
      [400, 'An image has not finished uploading; wait for it or remove it'],
    );
    assert.equal(
      (await submit(form.slug, { site: [{ id: first.id, token: 'c'.repeat(64) }] })).data.answers.site,
      'An image was not found; add it again',
      'a wrong token',
    );
    const elsewhere = await upload(other.slug);
    assert.equal(
      (await submit(form.slug, { site: [{ id: elsewhere.id, token: elsewhere.token }] })).data.answers.site,
      'An image was not found; add it again',
      "another form's image",
    );
    assert.equal(
      (
        await submit(form.slug, {
          site: [
            { id: first.id, token: first.token },
            { id: first.id, token: first.token },
          ],
        })
      ).data.answers.site,
      'Add up to 10 images',
      'the same image twice',
    );
    assert.equal(
      await db.serviceRequest.count({ where: { formId: form.id } }),
      0,
      'nothing was created by the refusals',
    );
    const sent = await submit(form.slug, {
      describe: 'Trim the hedge',
      site: [
        { id: first.id, token: first.token },
        { id: second.id, token: second.token },
      ],
    });
    assert.equal(sent.status, 201, JSON.stringify(sent.data));
    request = await db.serviceRequest.findFirstOrThrow({
      where: { formId: form.id },
      select: { id: true, answers: true },
    });
    assert.deepEqual(
      request.answers.find((answer) => answer.questionId === 'site'),
      {
        questionId: 'site',
        section: 'Service details',
        label: 'Photos of the area',
        type: 'IMAGE',
        value: {
          images: [
            { id: first.id, fileName: 'yard.png' },
            { id: second.id, fileName: 'yard.png' },
          ],
        },
      },
    );
    const claimed = await db.requestFormImage.findMany({ where: { id: { in: [first.id, second.id] } } });
    assert.ok(
      claimed.every((row) => row.requestId === request.id && row.claimedAt),
      'both claimed by the request',
    );
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'request.submitted_online', entityId: request.id },
    });
    assert.equal(audit.metadata.images, 2);
    const again = await submit(form.slug, { site: [{ id: first.id, token: first.token }] });
    assert.deepEqual(
      [again.status, again.data.answers.site],
      [400, 'An image was already sent with a request; add it again'],
    );
    assert.equal(await db.serviceRequest.count({ where: { formId: form.id } }), 1);
  });

  await t.test('staff open a request image through a one-minute link; others cannot', async () => {
    const link = await ok('GET', `/requests/${request.id}/form-images/${first.id}`);
    assert.equal(link.expiresInSeconds, 60);
    const image = await fetch(link.url);
    assert.deepEqual([image.status, image.headers.get('content-type')], [200, 'image/png']);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), pixel, 'the sealed bytes');
    assert.equal(
      (await api('GET', `/requests/${request.id}/form-images/${first.id}`, undefined, officeCookie)).status,
      200,
      'an office user with requests',
    );
    assert.equal(
      (await api('GET', `/requests/${request.id}/form-images/${first.id}`, undefined, fieldCookie)).status,
      403,
    );
    assert.equal(
      (await api('GET', `/requests/${request.id}/form-images/${first.id}`, undefined, foreignCookie)).status,
      404,
    );
    assert.equal((await api('GET', `/requests/${request.id}/form-images/${first.id}`, undefined, null)).status, 401);
    const plain = await ok('POST', '/requests', {
      clientId: (await db.serviceRequest.findUniqueOrThrow({ where: { id: request.id } })).clientId,
      title: 'Phoned in',
    });
    assert.equal(
      (await api('GET', `/requests/${plain.id}/form-images/${first.id}`)).status,
      404,
      'only through its own request',
    );
    const page = await ok('GET', `/requests/${request.id}`);
    assert.deepEqual(
      page.answers.find((answer) => answer.type === 'IMAGE').value.images.map((row) => row.id),
      [
        first.id,
        (await db.requestFormImage.findFirstOrThrow({ where: { requestId: request.id, id: { not: first.id } } })).id,
      ],
    );
  });

  await t.test('the upload sweep removes unfinished and unclaimed images, never claimed ones', async () => {
    const unclaimed = await upload(form.slug, 'site', pixel, 'abandoned.png');
    const rows = await db.requestFormImage.findMany({
      where: { companyId: company.id },
      select: { id: true, status: true, requestId: true, objectKey: true, sealedKey: true },
    });
    const cleanup = new UploadCleanupService(db, storage);
    // Two days and an hour from now, every image of this company is older than the 48-hour TTL.
    const expired = await cleanup.sweepOnce(new Date(Date.now() + 49 * 3_600_000), true, company.id);
    const kept = await db.requestFormImage.findMany({ where: { companyId: company.id }, select: { id: true } });
    assert.deepEqual(
      kept.map((row) => row.id).sort(),
      rows
        .filter((row) => row.requestId)
        .map((row) => row.id)
        .sort(),
      'only the claimed images stay',
    );
    assert.equal(expired.requestFormImage, rows.filter((row) => !row.requestId).length);
    const abandoned = rows.find((row) => row.id === unclaimed.id);
    assert.deepEqual(
      [await stored(abandoned.sealedKey), await stored(rows.find((row) => row.requestId).sealedKey)],
      [false, true],
      "an unclaimed image's sealed copy goes; a claimed one stays",
    );
    const audits = await db.auditLog.findMany({
      where: { companyId: company.id, action: 'upload.pending_expired', entityType: 'request_form_image' },
    });
    assert.equal(audits.length, expired.requestFormImage);
    assert.ok(
      audits.some((audit) => audit.entityId === unclaimed.id && audit.metadata.unclaimed === true),
      'a sealed image never sent is marked unclaimed',
    );
    assert.equal(
      (await pub(form.slug, `images/${unclaimed.id}/complete`, { token: unclaimed.token })).status,
      404,
      'a swept image is gone',
    );
  });
});
