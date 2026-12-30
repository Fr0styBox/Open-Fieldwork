import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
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
const password = `Form-branding-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  plain,
  cookie,
  plainCookie;
async function api(method, path, body, session = cookie) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(session ? { Cookie: session } : {}) },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, session = cookie) {
  const result = await api(method, path, body, session);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 300)}`,
  );
  return result.data;
}
/** A real 4×2 RGB PNG, so the server can decode it. */
function png(width = 4, height = 2) {
  const row = width * 3 + 1,
    raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set([47, 107, 79], y * row + 1 + x * 3);
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const bytesOf = async (path) => {
  const response = await fetch(base + path, { headers: { Origin: origin } });
  return {
    status: response.status,
    type: response.headers.get('content-type'),
    cache: response.headers.get('cache-control'),
    bytes: Buffer.from(await response.arrayBuffer()),
  };
};

before(async () => {
  company = await db.company.create({
    data: { name: `Form branding ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  plain = await db.company.create({
    data: { name: `Plain forms ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const admin = await db.user.create({
    data: {
      name: 'fb-admin',
      role: 'ADMIN',
      companyId: company.id,
      passwordHash,
      email: `fb-admin-${suffix}@example.invalid`,
    },
  });
  const plainAdmin = await db.user.create({
    data: {
      name: 'fb-plain',
      role: 'ADMIN',
      companyId: plain.id,
      passwordHash,
      email: `fb-plain-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Form branding API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Form branding API readiness failed: ${logs}`);
  const login = async (user) => {
    const response = await fetch(base + '/auth/login', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password }),
    });
    assert.equal(response.status, 201);
    return response.headers.get('set-cookie').split(';')[0];
  };
  cookie = await login(admin);
  plainCookie = await login(plainAdmin);
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
  }
  await db.$disconnect();
});

test('request forms: the company logo and brand color on the public form', async (t) => {
  const form = await ok('POST', '/request-forms', {
    title: `Branded ${suffix}`,
    pages: false,
    active: true,
    isDefault: true,
    sections: [],
  });
  const plainForm = await ok(
    'POST',
    '/request-forms',
    { title: `Plain ${suffix}`, pages: false, active: true, isDefault: true, sections: [] },
    plainCookie,
  );
  const logo = png();

  await t.test('without a logo or colors the form says so and the logo route is 404', async () => {
    const shown = await ok('GET', `/public/request-forms/${form.slug}`, undefined, null);
    assert.deepEqual(shown.company, { name: company.name, logo: false, brandColor: null });
    assert.equal((await bytesOf(`/public/request-forms/${form.slug}/logo`)).status, 404);
  });

  await t.test("a published form shows its company's logo and main color to anyone with the link", async () => {
    await ok('PATCH', '/settings', { brandColor: '#1D4ED8' });
    const intent = await ok('POST', '/settings/logo', {
      fileName: 'logo.png',
      contentType: 'image/png',
      size: logo.length,
    });
    assert.equal(
      (await fetch(intent.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: logo })).status,
      200,
    );
    await ok('POST', `/settings/logo/${intent.id}/complete`, {});
    const shown = await ok('GET', `/public/request-forms/${form.slug}`, undefined, null);
    assert.deepEqual(shown.company, { name: company.name, logo: true, brandColor: '#1D4ED8' });
    const served = await bytesOf(`/public/request-forms/${form.slug}/logo`);
    assert.deepEqual([served.status, served.type, served.cache], [200, 'image/png', 'no-store']);
    assert.ok(served.bytes.equals(logo), 'the uploaded logo, byte for byte');
    assert.deepEqual(
      (await ok('GET', `/public/request-forms/${plainForm.slug}`, undefined, null)).company,
      { name: plain.name, logo: false, brandColor: null },
      "another company's form shows its own (none)",
    );
    assert.equal((await bytesOf(`/public/request-forms/${plainForm.slug}/logo`)).status, 404);
  });

  await t.test('an unpublished, unknown or malformed form shows no logo; a removed logo is gone', async () => {
    await ok('PATCH', `/request-forms/${form.id}`, {
      title: `Branded ${suffix}`,
      pages: false,
      active: false,
      isDefault: true,
      sections: [],
    });
    for (const slug of [form.slug, 'abcdefghij12', 'BAD!'])
      assert.equal((await bytesOf(`/public/request-forms/${slug}/logo`)).status, 404, slug);
    await ok('PATCH', `/request-forms/${form.id}`, {
      title: `Branded ${suffix}`,
      pages: false,
      active: true,
      isDefault: true,
      sections: [],
    });
    await ok('DELETE', '/settings/logo', {});
    assert.equal((await ok('GET', `/public/request-forms/${form.slug}`, undefined, null)).company.logo, false);
    assert.equal((await bytesOf(`/public/request-forms/${form.slug}/logo`)).status, 404);
  });
});
