import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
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
const password = `Branding-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  users,
  client,
  token;
async function api(method, path, body, cookie = adminCookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.arrayBuffer();
  const text = Buffer.from(raw).toString('utf8');
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data, type: response.headers.get('content-type'), bytes: raw.byteLength };
}
async function ok(method, path, body, cookie = adminCookie) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
  );
  return result.data;
}
const portal = (method, path, body) => api(method, path, body, null, { 'x-portal-token': token });
async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}
const line = (unitPriceCents = 10000, extra = {}) => ({
  name: 'Garden clean-up',
  quantity: 2,
  unitPriceCents,
  ...extra,
});
const newQuote = (extra) =>
  ok('POST', '/quotes', {
    clientId: client.id,
    title: `INTERNAL QUOTE ${randomUUID().slice(0, 6)}`,
    lineItems: [line()],
    ...extra,
  });
const approve = async (id) => {
  await ok('POST', `/quotes/${id}/transition`, { action: 'send' });
  return ok('POST', `/quotes/${id}/transition`, { action: 'approve' });
};
const shown = { showQuantities: true, showUnitPrices: true, showLineTotals: true, showTotals: true };
const details = (quote) => ({
  salespersonId: quote.salespersonId,
  clientMessage: quote.clientMessage,
  disclaimer: quote.disclaimer,
  showQuantities: quote.showQuantities,
  showUnitPrices: quote.showUnitPrices,
  showLineTotals: quote.showLineTotals,
  showTotals: quote.showTotals,
});

before(async () => {
  company = await db.company.create({
    data: { name: `Branding verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Branding isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('br-admin', 'ADMIN'),
    user('br-office', 'OFFICE'),
    user('br-field', 'FIELD'),
    user('br-outsider', 'ADMIN', foreign.id),
    user('br-departed', 'OFFICE', company.id, false),
  ]);
  users = { admin, office, field, outsider, departed };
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
    if (server.exitCode !== null) throw new Error(`Branding API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Branding API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Branding client ${suffix}`,
    email: `br-${suffix}@example.invalid`,
    phone: '+91 90000 11111',
  });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: company.id, status: 'PENDING' },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

/** A real width×height RGB PNG, so the server can decode it. */
function png(width, height, rgb = [47, 107, 79]) {
  const row = width * 3 + 1,
    raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set(rgb, y * row + 1 + x * 3);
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
async function upload(bytes, contentType = 'image/png', cookie = adminCookie, declared = bytes.length) {
  const intent = await api(
    'POST',
    '/settings/logo',
    { fileName: contentType === 'image/png' ? 'logo.png' : 'logo.jpg', contentType, size: declared },
    cookie,
  );
  if (intent.status !== 201) return intent;
  const put = await fetch(intent.data.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: bytes,
  });
  assert.equal(put.status, 200);
  return api('POST', `/settings/logo/${intent.data.id}/complete`, {}, cookie);
}
const bytesOf = async (path, headers = {}) => {
  const response = await fetch(base + path, { headers: { Origin: origin, ...headers } });
  return {
    status: response.status,
    type: response.headers.get('content-type'),
    bytes: Buffer.from(await response.arrayBuffer()),
  };
};

test('company branding: colors, PDF header choices and the logo', async (t) => {
  await t.test('administrators set brand colors and PDF header choices; colors are normalized', async () => {
    const saved = await ok('PATCH', '/settings', {
      brandColor: '2f6b4f',
      accentColor: '#f2b705',
      logoSize: 'LARGE',
      pdfShowCompanyPhone: false,
      pdfShowClientPhone: false,
    });
    assert.deepEqual(
      [
        saved.brandColor,
        saved.accentColor,
        saved.documentHeaderColor,
        saved.logoSize,
        saved.pdfShowCompanyPhone,
        saved.pdfShowCompanyEmail,
        saved.pdfShowWebsite,
        saved.pdfShowClientPhone,
        saved.logo,
      ],
      ['#2F6B4F', '#F2B705', null, 'LARGE', false, true, true, false, null],
    );
    assert.equal((await api('PATCH', '/settings', { brandColor: 'green' })).status, 400);
    assert.equal((await api('PATCH', '/settings', { logoSize: 'HUGE' })).status, 400);
    assert.equal(
      (await api('PATCH', '/settings', { brandColor: '#000000' }, officeCookie)).status,
      403,
      'administrators only',
    );
    const read = await ok('GET', '/settings', undefined, officeCookie);
    assert.deepEqual([read.brandColor, read.logoSize], ['#2F6B4F', 'LARGE']);
  });

  let first;
  await t.test('a PNG logo is uploaded, checked, sealed and served; anyone signed in sees it', async () => {
    const bytes = png(64, 24);
    const result = await upload(bytes);
    assert.equal(result.status, 201, JSON.stringify(result.data));
    first = result.data.logo;
    assert.deepEqual([first.width, first.height, first.contentType, first.fileName], [64, 24, 'image/png', 'logo.png']);
    const stored = await db.companyLogo.findUniqueOrThrow({ where: { id: first.id } });
    assert.deepEqual(
      [stored.status, stored.sha256, stored.sealedKey.includes('/branding/sealed/')],
      ['READY', createHash('sha256').update(bytes).digest('hex'), true],
    );
    for (const cookie of [adminCookie, officeCookie, fieldCookie]) {
      const served = await bytesOf('/settings/logo', { Cookie: cookie });
      assert.deepEqual([served.status, served.type, served.bytes.equals(bytes)], [200, 'image/png', true]);
    }
    assert.equal((await bytesOf('/settings/logo')).status, 401);
    assert.equal(
      (await bytesOf('/settings/logo', { Cookie: foreignCookie })).status,
      404,
      'another company has no logo',
    );
    assert.equal((await ok('GET', '/settings')).logo.id, first.id);
  });

  await t.test('uploads must be real PNG or JPEG images of at most 5 MB, from administrators', async () => {
    assert.equal(
      (await api('POST', '/settings/logo', { fileName: 'logo.gif', contentType: 'image/gif', size: 10 })).status,
      400,
    );
    assert.equal(
      (
        await api('POST', '/settings/logo', {
          fileName: 'logo.png',
          contentType: 'image/png',
          size: 5 * 1024 * 1024 + 1,
        })
      ).status,
      400,
    );
    assert.equal(
      (await api('POST', '/settings/logo', { fileName: 'logo.png', contentType: 'image/png', size: 100 }, officeCookie))
        .status,
      403,
    );
    const fake = await upload(Buffer.from('not really a PNG image at all'));
    assert.equal(fake.status, 400, 'bytes that are not a PNG are refused');
    const declaredJpeg = await upload(png(8, 8), 'image/jpeg');
    assert.equal(declaredJpeg.status, 400, 'a PNG declared as JPEG is refused');
    assert.equal((await ok('GET', '/settings')).logo.id, first.id, 'a failed upload keeps the current logo');
  });

  await t.test('PDFs and statements carry the logo; replacing and removing keep the history', async () => {
    const quote = await newQuote({ lineItems: [line()] });
    const branded = await api('GET', `/quotes/${quote.id}/pdf`);
    assert.equal(branded.type, 'application/pdf');
    assert.match(branded.data, /\/Subtype \/Image/, 'the quote PDF embeds the logo');
    const statement = await api('GET', `/clients/${client.id}/statement/pdf`);
    assert.match(statement.data, /\/Subtype \/Image/, 'the statement PDF embeds the logo');
    const second = await upload(png(30, 30, [242, 183, 5]));
    assert.equal(second.status, 201);
    assert.notEqual(second.data.logo.id, first.id);
    assert.equal((await ok('DELETE', '/settings/logo', {})).logo, null);
    assert.equal((await bytesOf('/settings/logo', { Cookie: adminCookie })).status, 404);
    const plain = await api('GET', `/quotes/${quote.id}/pdf`);
    assert.doesNotMatch(plain.data, /\/Subtype \/Image/, 'without a logo the company name heads the PDF');
    assert.equal(
      await db.companyLogo.count({ where: { companyId: company.id, status: 'READY' } }),
      2,
      'sealed logos stay as history',
    );
    const actions = (
      await db.auditLog.findMany({
        where: { companyId: company.id, action: { startsWith: 'settings.logo_' } },
        select: { action: true },
      })
    ).map((row) => row.action);
    assert.deepEqual(
      [
        actions.filter((action) => action === 'settings.logo_updated').length,
        actions.includes('settings.logo_removed'),
      ],
      [2, true],
    );
    await upload(png(64, 24));
  });

  // An email gets the logo for its
  // HTML part (communications/email-html.ts renders it in the mail adapter); without a logo it stays text only.
  await t.test(
    'client emails carry the company logo for their HTML part; without a logo they are text only',
    async () => {
      const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
      const { DocumentsService } = require('../../apps/api/dist/documents/documents.service.js');
      const { BrandingService } = require('../../apps/api/dist/documents/branding.service.js');
      const { StorageService } = require('../../apps/api/dist/storage/storage.module.js');
      const delivered = [];
      const worker = new CommunicationsService(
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
        new DocumentsService(db, new BrandingService(db, new StorageService())),
      );
      const send = async () => {
        const queued = await ok('POST', `/clients/${client.id}/portal-login-email`, {});
        const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: queued.eventId } });
        assert.equal(await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), event.id), true);
        return delivered.at(-1);
      };
      const branded = await send();
      const logo = await bytesOf('/settings/logo', { Cookie: adminCookie });
      assert.deepEqual(
        [
          branded.branding.companyName,
          branded.branding.logo.contentType,
          branded.branding.logo.content.equals(logo.bytes),
        ],
        [company.name, 'image/png', true],
      );
      assert.match(branded.text, new RegExp(`^Hi Branding client ${suffix},`), 'the text part is unchanged');
      assert.equal(branded.attachments, undefined, 'the logo is not a file attachment of the message');
      assert.equal((await ok('DELETE', '/settings/logo', {})).logo, null);
      assert.equal((await send()).branding, undefined, 'without a logo the email is text only');
      await upload(png(64, 24));
    },
  );

  await t.test('the client portal shows the logo and brand colors', async () => {
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    token = new URL(link.url).hash.replace('#token=', '');
    const overview = await portal('GET', '/portal');
    assert.deepEqual(
      [
        overview.data.company.hasLogo,
        overview.data.company.brandColor,
        overview.data.company.accentColor,
        'logoId' in overview.data.company,
      ],
      [true, '#2F6B4F', '#F2B705', false],
    );
    const logo = await bytesOf('/portal/logo', { 'x-portal-token': token });
    assert.deepEqual([logo.status, logo.type], [200, 'image/png']);
    assert.equal((await bytesOf('/portal/logo')).status, 401);
    await ok('DELETE', '/settings/logo', {});
    assert.equal((await bytesOf('/portal/logo', { 'x-portal-token': token })).status, 404);
    assert.equal((await portal('GET', '/portal')).data.company.hasLogo, false);
  });
});
