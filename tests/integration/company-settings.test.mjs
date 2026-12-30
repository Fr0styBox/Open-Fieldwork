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
const password = `Company-settings-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie,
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
const week = {
  mon: { open: '08:00', close: '17:00' },
  tue: { open: '08:00', close: '17:00' },
  wed: { open: '08:00', close: '17:00' },
  thu: { open: '08:00', close: '17:00' },
  fri: { open: '08:00', close: '16:30' },
  sat: { open: '09:00', close: '13:00' },
  sun: null,
};

before(async () => {
  company = await db.company.create({
    data: {
      name: `Company settings verification ${suffix}`,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      address: '12 Synthetic Road, Pune',
      phone: '+91 20 5550 0100',
    },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field] = await Promise.all([
    user('cs-admin', 'ADMIN'),
    user('cs-office', 'OFFICE'),
    user('cs-field', 'FIELD'),
  ]);
  users = { admin, office, field };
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
    if (server.exitCode !== null) throw new Error(`Company settings API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Company settings API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie] = await Promise.all([admin, office, field].map(login));
  client = await ok('POST', '/clients', { name: `Settings client ${suffix}`, email: `cs-${suffix}@example.invalid` });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('company website, private address, business hours, tax registration and regional formats', async (t) => {
  await t.test("defaults keep today's behaviour and administrators save the new settings", async () => {
    const initial = await ok('GET', '/settings');
    assert.deepEqual(
      [
        initial.website,
        initial.keepAddressPrivate,
        initial.businessHours,
        initial.showBusinessHours,
        initial.taxRegistrationName,
        initial.dateFormat,
        initial.timeFormat,
      ],
      [null, false, null, false, null, null, null],
    );
    const saved = await ok('PATCH', '/settings', {
      website: ' https://greenway.example.invalid ',
      businessHours: week,
      showBusinessHours: true,
      taxRegistrationName: 'GSTIN',
      taxRegistrationNumber: '27ABCDE1234F1Z5',
      dateFormat: 'DMY',
      timeFormat: '24',
    });
    assert.deepEqual(
      [
        saved.website,
        saved.businessHours,
        saved.showBusinessHours,
        saved.taxRegistrationName,
        saved.taxRegistrationNumber,
        saved.dateFormat,
        saved.timeFormat,
      ],
      ['https://greenway.example.invalid', week, true, 'GSTIN', '27ABCDE1234F1Z5', 'DMY', '24'],
    );
    const me = await ok('GET', '/auth/me', undefined, officeCookie);
    const signedIn = me.user ?? me;
    assert.deepEqual([signedIn.company.dateFormat, signedIn.company.timeFormat], ['DMY', '24']);
    assert.equal(
      (await api('PATCH', '/settings', { website: 'https://office.example.invalid' }, officeCookie)).status,
      403,
    );
    assert.equal((await ok('GET', '/settings', undefined, officeCookie)).website, 'https://greenway.example.invalid');
  });

  await t.test('invalid and inconsistent settings are refused without changing anything', async () => {
    for (const body of [
      { website: 'greenway.example' },
      { businessHours: { ...week, mon: { open: '17:00', close: '08:00' } } },
      { businessHours: { mon: null } },
      { dateFormat: 'ISO' },
      { timeFormat: '13' },
      { taxRegistrationName: 'x'.repeat(41) },
    ]) {
      assert.equal((await api('PATCH', '/settings', body)).status, 400, JSON.stringify(body).slice(0, 60));
    }
    const pair = await api('PATCH', '/settings', { taxRegistrationName: null });
    assert.equal(pair.status, 400);
    assert.match(pair.data.message, /tax registration type and its number/);
    const hidden = await api('PATCH', '/settings', { businessHours: null });
    assert.equal(hidden.status, 400);
    assert.match(hidden.data.message, /Set business hours before showing them/);
    const current = await ok('GET', '/settings');
    assert.deepEqual([current.taxRegistrationName, current.businessHours], ['GSTIN', week]);
    // Turning hours off together with their visibility works; clearing the registration needs both parts.
    await ok('PATCH', '/settings', { businessHours: null, showBusinessHours: false });
    await ok('PATCH', '/settings', { businessHours: week, showBusinessHours: true, website: '' });
    assert.equal((await ok('GET', '/settings')).website, null, 'an empty website clears it');
    await ok('PATCH', '/settings', { website: 'https://greenway.example.invalid' });
  });

  await t.test(
    'the portal shows contact details, hides a private address and shows hours only when chosen',
    async () => {
      const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
      token = new URL(link.url).hash.replace('#token=', '');
      const shown = (await portal('GET', '/portal')).data.company;
      assert.deepEqual(
        [shown.website, shown.address, shown.businessHours, shown.dateFormat, shown.timeFormat],
        ['https://greenway.example.invalid', '12 Synthetic Road, Pune', week, 'DMY', '24'],
      );
      assert.equal('keepAddressPrivate' in shown || 'showBusinessHours' in shown, false);
      await ok('PATCH', '/settings', { keepAddressPrivate: true, showBusinessHours: false });
      const privateView = (await portal('GET', '/portal')).data.company;
      assert.deepEqual(
        [privateView.address, privateView.businessHours, privateView.phone],
        [null, null, '+91 20 5550 0100'],
      );
      assert.equal((await ok('GET', '/settings')).address, '12 Synthetic Road, Pune', 'staff still see the address');
    },
  );

  await t.test(
    'documents and statements follow the private address and print the registration on invoices',
    async () => {
      const job = await ok('POST', '/jobs', {
        clientId: client.id,
        title: 'Settings job',
        lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 10000 }],
      });
      const invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
      await ok('POST', `/invoices/${invoice.id}/issue`, {});
      const withRegistration = await api('GET', `/invoices/${invoice.id}/pdf`);
      assert.deepEqual([withRegistration.status, withRegistration.type], [200, 'application/pdf']);
      await ok('PATCH', '/settings', { taxRegistrationName: null, taxRegistrationNumber: null });
      const without = await api('GET', `/invoices/${invoice.id}/pdf`);
      assert.ok(withRegistration.bytes > without.bytes, 'the registration line is printed on the invoice');
      const statement = await ok('GET', `/clients/${client.id}/statement?range=LIFETIME`);
      assert.deepEqual(
        [statement.company.address, statement.company.website],
        [null, 'https://greenway.example.invalid'],
      );
      assert.equal((await api('GET', `/clients/${client.id}/statement/pdf?range=LIFETIME`)).status, 200);
      await ok('PATCH', '/settings', { keepAddressPrivate: false });
      assert.equal(
        (await ok('GET', `/clients/${client.id}/statement?range=LIFETIME`)).company.address,
        '12 Synthetic Road, Pune',
      );
      const audit = await db.auditLog.count({ where: { companyId: company.id, action: 'settings.updated' } });
      assert.ok(audit >= 6);
    },
  );

  // 01/31/2026, 31/01/2026 and 2026-01-31.
  await t.test('numeric date formats are saved, signed-in users get them and documents still print', async () => {
    for (const dateFormat of ['MDY_NUMERIC', 'DMY_NUMERIC', 'YMD'])
      assert.equal((await ok('PATCH', '/settings', { dateFormat })).dateFormat, dateFormat);
    const me = await ok('GET', '/auth/me');
    assert.equal((me.user ?? me).company.dateFormat, 'YMD');
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      title: 'Numeric dates job',
      lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 10000 }],
    });
    const invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
    await ok('POST', `/invoices/${invoice.id}/issue`, {});
    const pdf = await api('GET', `/invoices/${invoice.id}/pdf`);
    assert.deepEqual([pdf.status, pdf.type], [200, 'application/pdf']);
    assert.equal((await api('GET', `/clients/${client.id}/statement/pdf?range=LIFETIME`)).status, 200);
    await ok('PATCH', '/settings', { dateFormat: null });
  });

  // Country sets the currency.
  await t.test('the country sets the currency, which cannot change once documents exist', async () => {
    assert.equal((await ok('GET', '/settings')).country ?? null, null, 'existing companies have no country yet');
    const refused = await api('PATCH', '/settings', { country: 'US' });
    assert.deepEqual(
      [refused.status, refused.data.message],
      [409, 'Currency cannot change after financial documents are created'],
      'this company already has documents in INR',
    );
    const india = await ok('PATCH', '/settings', { country: 'IN' });
    assert.deepEqual([india.country, india.currency], ['IN', 'INR']);
    assert.deepEqual(
      await Promise.all(
        [{ currency: 'USD' }, { country: 'ZZ' }, { country: 'in' }].map(
          async (body) => (await api('PATCH', '/settings', body)).status,
        ),
      ),
      [400, 400, 400],
      'a different currency beside a country, and unknown countries',
    );
    assert.equal(
      (await ok('PATCH', '/settings', { currency: 'INR' })).currency,
      'INR',
      'the same currency is accepted',
    );
    const portalLink = await ok('POST', `/clients/${client.id}/portal-access`, {});
    const token = new URLSearchParams(new URL(portalLink.url).hash.slice(1)).get('token');
    assert.equal(
      (await api('GET', '/portal', undefined, null, { 'x-portal-token': token })).data.company.taxInvoice,
      false,
      'only Australian companies with a tax ID say Tax Invoice',
    );
  });
  await t.test(
    'a new Australian company: AUD from the country, and Tax Invoice once it has a tax ID number',
    async () => {
      const fresh = await db.company.create({
        data: { name: `Wattle ${suffix}`, currency: 'INR', timeZone: 'Australia/Sydney' },
      });
      const owner = await db.user.create({
        data: {
          name: `wattle-${suffix}`,
          role: 'ADMIN',
          companyId: fresh.id,
          passwordHash: await hashPassword(password),
          email: `wattle-${suffix}@example.invalid`,
        },
      });
      const cookie = await login(owner);
      const chosen = await ok('PATCH', '/settings', { country: 'AU' }, cookie);
      assert.deepEqual([chosen.country, chosen.currency], ['AU', 'AUD'], 'no documents yet, so the currency follows');
      await ok('PATCH', '/settings', { taxRegistrationName: 'ABN', taxRegistrationNumber: '11 222 333 444' }, cookie);
      const buyer = await ok('POST', '/clients', { name: `Banksia ${suffix}` }, cookie);
      const invoice = await ok(
        'POST',
        '/invoices',
        { clientId: buyer.id, title: 'Hedging', lineItems: [{ name: 'Hedging', quantity: 1, unitPriceCents: 10000 }] },
        cookie,
      );
      await ok('POST', `/invoices/${invoice.id}/issue`, {}, cookie);
      const response = await fetch(`${base}/invoices/${invoice.id}/pdf`, { headers: { Cookie: cookie } });
      const text = Buffer.from(await response.arrayBuffer()).toString('latin1');
      // PDFKit writes the Info Title as an indirect string object.
      const ref = /\/Title (\d+) 0 R/.exec(text)?.[1];
      assert.equal(
        ref ? new RegExp(`\\n${ref} 0 obj\\n\\(([^)]*)\\)`).exec(text)?.[1] : null,
        `Tax Invoice #${invoice.number}`,
      );
    },
  );
});
