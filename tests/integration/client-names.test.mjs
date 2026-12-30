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
const password = `Client-names-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
const DAY = 86_400_000;
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie;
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
const parts = (client) => [
  client.name,
  client.title,
  client.firstName,
  client.lastName,
  client.companyName,
  client.companyNamePrimary,
];

before(async () => {
  company = await db.company.create({
    data: { name: `Client names verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field] = await Promise.all([
    user('cn-admin', 'ADMIN'),
    user('cn-office', 'OFFICE'),
    user('cn-field', 'FIELD'),
  ]);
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
    if (server.exitCode !== null) throw new Error(`Client names API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Client names API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie] = await Promise.all([admin, office, field].map(login));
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

test('client name details', async (t) => {
  let asha, alder, legacy;
  await t.test(
    'a client has a title, first and last name and a company name, and the name is the one they make',
    async () => {
      asha = await ok(
        'POST',
        '/clients',
        {
          title: 'MS',
          firstName: ' Asha ',
          lastName: 'Rao',
          companyName: `Alder Works ${suffix}`,
          email: `asha-${suffix}@example.invalid`,
        },
        officeCookie,
      );
      assert.deepEqual(parts(asha), ['Asha Rao', 'MS', 'Asha', 'Rao', `Alder Works ${suffix}`, false]);
      alder = await ok('POST', '/clients', {
        firstName: 'Ravi',
        companyName: `Birch Builders ${suffix}`,
        companyNamePrimary: true,
      });
      assert.deepEqual(
        parts(alder),
        [`Birch Builders ${suffix}`, null, 'Ravi', null, `Birch Builders ${suffix}`, true],
        'the company is the primary name',
      );
      legacy = await ok('POST', '/clients', { name: `Single name ${suffix}` });
      assert.deepEqual(
        parts(legacy),
        [`Single name ${suffix}`, null, null, null, null, false],
        'a single name still works',
      );
      for (const [body, label] of [
        [{}, 'no name'],
        [{ name: 'Asha', firstName: 'Asha' }, 'a name and parts'],
        [{ title: 'MR', companyName: 'Alder' }, 'a title alone'],
        [{ firstName: 'Asha', companyNamePrimary: true }, 'the company as primary without one'],
        [{ title: 'SIR', firstName: 'Asha' }, 'an unknown title'],
        [{ firstName: 'x'.repeat(201) }, 'a long first name'],
      ])
        assert.equal((await api('POST', '/clients', body)).status, 400, label);
      assert.equal((await api('POST', '/clients', { firstName: 'Field' }, fieldCookie)).status, 403);
    },
  );

  await t.test(
    'changes merge with the current parts; a single name cannot replace them; a single-name client can take parts',
    async () => {
      const commercial = await ok('PATCH', `/clients/${asha.id}`, { companyNamePrimary: true });
      assert.deepEqual(parts(commercial), [
        `Alder Works ${suffix}`,
        'MS',
        'Asha',
        'Rao',
        `Alder Works ${suffix}`,
        true,
      ]);
      const renamed = await ok('PATCH', `/clients/${asha.id}`, {
        companyNamePrimary: false,
        lastName: 'Rao-Iyer',
        email: `asha-${suffix}@example.invalid`,
      });
      assert.deepEqual(parts(renamed), ['Asha Rao-Iyer', 'MS', 'Asha', 'Rao-Iyer', `Alder Works ${suffix}`, false]);
      assert.equal(
        (await api('PATCH', `/clients/${asha.id}`, { name: 'Someone else' })).status,
        400,
        'a single name cannot replace parts',
      );
      assert.equal(
        (await api('PATCH', `/clients/${asha.id}`, { firstName: null, lastName: null, companyName: null })).status,
        400,
        'parts cannot all be cleared',
      );
      assert.equal(
        (await ok('PATCH', `/clients/${legacy.id}`, { name: `Single renamed ${suffix}` })).name,
        `Single renamed ${suffix}`,
      );
      const split = await ok('PATCH', `/clients/${legacy.id}`, { firstName: 'Meera', lastName: 'Sharma' });
      assert.deepEqual(parts(split), ['Meera Sharma', null, 'Meera', 'Sharma', null, false]);
      assert.equal((await ok('GET', `/clients/${asha.id}`)).title, 'MS', 'the profile returns the parts');
      const audits = await db.auditLog.count({
        where: { companyId: company.id, action: 'client.updated', entityId: asha.id },
      });
      assert.equal(audits, 2);
    },
  );

  await t.test('imports keep name parts, titles and commercial clients; exports write them back', async () => {
    const body = {
      headers: ['First name', 'Last name', 'Company name', 'Is company?', 'Title', 'Email'],
      mapping: ['firstName', 'lastName', 'companyName', 'isCompany', 'title', 'email'],
      rows: [
        ['Kiran', 'Das', `Cedar Co ${suffix}`, 'TRUE', 'Dr.', `kiran-${suffix}@example.invalid`],
        ['Lata', 'Menon', '', '', 'Mrs', `lata-${suffix}@example.invalid`],
      ],
    };
    const seen = await ok('POST', '/client-imports/preview', body);
    await ok('POST', '/client-imports', { ...body, previewToken: seen.previewToken });
    const imported = await db.client.findMany({
      where: {
        companyId: company.id,
        email: { in: [`kiran-${suffix}@example.invalid`, `lata-${suffix}@example.invalid`] },
      },
      orderBy: { email: 'asc' },
    });
    assert.deepEqual(imported.map(parts), [
      [`Cedar Co ${suffix}`, 'DR', 'Kiran', 'Das', `Cedar Co ${suffix}`, true],
      ['Lata Menon', 'MRS', 'Lata', 'Menon', null, false],
    ]);
    const csv = await fetch(`${base}/client-exports/csv`, { headers: { Origin: origin, Cookie: adminCookie } }).then(
      (response) => response.text(),
    );
    assert.ok(
      csv.includes(`"Cedar Co ${suffix}","Dr.","Kiran","Das","Cedar Co ${suffix}","TRUE"`),
      'the export holds the parts',
    );
    const vcard = await fetch(`${base}/client-exports/vcard`, {
      headers: { Origin: origin, Cookie: adminCookie },
    }).then((response) => response.text());
    assert.ok(
      vcard.includes(`FN:Cedar Co ${suffix}\r\nN:Das;Kiran;;Dr.;\r\nORG:Cedar Co ${suffix}\r\n`),
      'the vCard has the name, title and organisation',
    );
  });

  await t.test('Insights splits invoice payment time into residential and commercial clients', async () => {
    const paidAfter = async (client, days) => {
      const invoice = await ok('POST', '/invoices', {
        clientId: client.id,
        title: 'Work',
        lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 10000 }],
      });
      const sent = await ok('POST', `/invoices/${invoice.id}/mark-sent`, {});
      await db.invoice.update({ where: { id: invoice.id }, data: { issuedAt: new Date(Date.now() - days * DAY) } });
      await ok('POST', `/invoices/${invoice.id}/payments`, {
        amountCents: sent.totalCents,
        method: 'CASH',
        idempotencyKey: randomUUID(),
      });
    };
    await paidAfter(alder, 2);
    await paidAfter(asha, 6);
    const { paymentTime } = await ok('GET', '/insights/cashflow');
    assert.deepEqual(
      [
        paymentTime.averageDays,
        paymentTime.invoices,
        paymentTime.residential.averageDays,
        paymentTime.residential.invoices,
        paymentTime.commercial.averageDays,
        paymentTime.commercial.invoices,
      ],
      [4, 2, 6, 1, 2, 1],
    );
  });
});
