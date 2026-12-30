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
const password = `Link-tracking-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  admin,
  cookie,
  form,
  sender = 0;
async function api(method, path, body, session = cookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      ...(session ? { Cookie: session } : {}),
      ...headers,
    },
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
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 400)}`,
  );
  return result.data;
}
const contact = (name) => ({
  firstName: name,
  lastName: suffix,
  email: `${name.toLowerCase()}-${suffix}@example.invalid`,
  phone: '',
  address: `${name} Lane`,
  city: 'Pune',
  postalCode: '411001',
});
// Each submission comes from its own address, so the per-sender limit never applies.
const submit = (name, extra = {}) =>
  api(
    'POST',
    `/public/request-forms/${form.slug}/submissions`,
    { contact: contact(name), consent: true, answers: {}, idempotencyKey: randomUUID(), ...extra },
    null,
    { 'X-Forwarded-For': `10.9.0.${++sender}` },
  );
const clientNamed = (name) =>
  db.client.findFirstOrThrow({
    where: { companyId: company.id, email: `${name.toLowerCase()}-${suffix}@example.invalid` },
    include: { leadSource: true },
  });

before(async () => {
  company = await db.company.create({
    data: { name: `Link tracking verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  admin = await db.user.create({
    data: {
      name: 'lt-admin',
      role: 'ADMIN',
      companyId: company.id,
      passwordHash: await hashPassword(password),
      email: `lt-admin-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Link tracking API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Link tracking API readiness failed: ${logs}`);
  const login = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: admin.email, password }),
  });
  assert.equal(login.status, 201);
  cookie = login.headers.get('set-cookie').split(';')[0];
  form = await ok('POST', '/request-forms', {
    title: `Lawn care ${suffix}`,
    pages: false,
    active: true,
    isDefault: true,
    sections: [
      {
        id: 'more',
        title: 'About you',
        questions: [{ id: 'heard', type: 'LEAD_SOURCE', label: 'How did you hear about us?', required: false }],
      },
    ],
  });
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
  }
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: company.id, status: 'PENDING' },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

// Docs/features/request-forms.md#link-tags.
test('requests: UTM tags on request and booking links', async (t) => {
  const facebook = await ok('POST', '/lead-sources', { name: 'Facebook' });
  const retired = await ok('POST', '/lead-sources', { name: `Old flyer ${suffix}` });
  await ok('PATCH', `/lead-sources/${retired.id}`, { active: false });
  const referral = await ok('POST', '/lead-sources', { name: `Referral ${suffix}` });

  await t.test('a new client keeps the link tags and takes its lead source from utm_source', async () => {
    assert.equal(
      (
        await submit('Asha', {
          tracking: {
            source: 'facebook',
            medium: ' paid ',
            campaign: 'summer_sale',
            term: 'spring cleanup',
            content: 'blue_banner',
          },
        })
      ).status,
      201,
    );
    const asha = await clientNamed('Asha');
    assert.deepEqual(
      [asha.leadSourceId, asha.utmSource, asha.utmMedium, asha.utmCampaign, asha.utmTerm, asha.utmContent],
      [facebook.id, 'facebook', 'paid', 'summer_sale', 'spring cleanup', 'blue_banner'],
      'an existing source, matched ignoring case; tags trimmed',
    );
    assert.equal((await submit('Bina', { tracking: { source: `Website ${suffix}` } })).status, 201);
    const bina = await clientNamed('Bina');
    assert.equal(bina.leadSource?.name, `Website ${suffix}`, 'an unknown source is created');
    assert.equal(bina.leadSource?.active, true);
    const request = await db.serviceRequest.findFirstOrThrow({ where: { clientId: bina.id } });
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, entityId: request.id, action: 'request.submitted_online' },
    });
    assert.deepEqual(
      [audit.metadata.tracking, audit.metadata.leadSourceFromLink?.created],
      [{ source: `Website ${suffix}` }, true],
    );
  });

  await t.test('an answered question, an inactive source, an existing client and empty or invalid tags', async () => {
    await submit('Chen', { tracking: { source: 'facebook' }, answers: { heard: referral.id } });
    const chen = await clientNamed('Chen');
    assert.deepEqual(
      [chen.leadSourceId, chen.utmSource],
      [referral.id, 'facebook'],
      "the client's own answer wins; the tag is kept",
    );
    await submit('Dana', { tracking: { source: `old FLYER ${suffix}`, campaign: 'autumn' } });
    const dana = await clientNamed('Dana');
    assert.deepEqual(
      [dana.leadSourceId, dana.utmSource, dana.utmCampaign],
      [null, `old FLYER ${suffix}`, 'autumn'],
      'an inactive source is not used',
    );
    await submit('Asha', { tracking: { source: 'google', medium: 'cpc' } });
    const again = await clientNamed('Asha');
    assert.deepEqual(
      [again.leadSourceId, again.utmSource, again.utmMedium],
      [facebook.id, 'facebook', 'paid'],
      'a returning client keeps its first tags and lead source',
    );
    await submit('Elan', { tracking: { source: '   ', medium: '' } });
    const elan = await clientNamed('Elan');
    assert.deepEqual([elan.leadSourceId, elan.utmSource, elan.utmMedium], [null, null, null], 'blank tags are no tags');
    for (const tracking of [{ source: 'x'.repeat(201) }, { gclid: 'abc' }, 'facebook'])
      assert.equal((await submit('Fay', { tracking })).status, 400, JSON.stringify(tracking).slice(0, 30));
    assert.equal(
      await db.client.count({ where: { companyId: company.id, email: `fay-${suffix}@example.invalid` } }),
      0,
    );
    assert.equal(
      await db.leadSource.count({ where: { companyId: company.id, normalizedName: 'google' } }),
      0,
      'no source is created for a returning client',
    );
  });

  await t.test('the clients report offers the UTM columns, and its CSV exports them', async () => {
    const report = await ok('GET', '/reports/clients');
    assert.deepEqual(
      report.columns.slice(2, 7).map((column) => column.label),
      ['Lead source', 'UTM source', 'UTM medium', 'UTM campaign', 'UTM content'],
    );
    const asha = report.rows.find((row) => row.clientName === `Asha ${suffix}`);
    assert.deepEqual(
      [asha.leadSource, asha.utmSource, asha.utmMedium, asha.utmCampaign, asha.utmContent],
      ['Facebook', 'facebook', 'paid', 'summer_sale', 'blue_banner'],
    );
    const csv = await api('GET', '/reports/clients/csv?columns=leadSource,utmSource,utmMedium,utmCampaign,utmContent');
    assert.match(csv.data, /"Client","Lead source","UTM source","UTM medium","UTM campaign","UTM content"/);
    assert.match(csv.data, new RegExp(`"Asha ${suffix}","Facebook","facebook","paid","summer_sale","blue_banner"`));
  });

  await t.test('a merge gives a primary without tags the secondary’s, together', async () => {
    const plain = await ok('POST', '/clients', { name: `Plain ${suffix}`, email: `plain-${suffix}@example.invalid` });
    const dana = await clientNamed('Dana');
    const preview = await ok('GET', `/clients/${plain.id}/merge-preview?secondaryClientId=${dana.id}`);
    assert.deepEqual(preview.fills, ['utmSource', 'utmCampaign']);
    await ok('POST', `/clients/${plain.id}/merge`, { secondaryClientId: dana.id });
    const merged = await db.client.findUniqueOrThrow({ where: { id: plain.id } });
    assert.deepEqual([merged.utmSource, merged.utmCampaign, merged.utmMedium], [`old FLYER ${suffix}`, 'autumn', null]);
  });
});
