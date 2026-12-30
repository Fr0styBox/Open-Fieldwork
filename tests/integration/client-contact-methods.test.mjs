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
const password = `Client-methods-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie;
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
const methods = (client) => ({
  phone: client.phone,
  phoneType: client.phoneType,
  phoneReceivesMessages: client.phoneReceivesMessages,
  email: client.email,
  emailType: client.emailType,
  otherPhones: client.otherPhones,
  otherEmails: client.otherEmails,
});
const phone = (number, type = 'MOBILE', receivesMessages = false) => ({ number, type, receivesMessages });

before(async () => {
  company = await db.company.create({
    data: { name: `Client methods verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office] = await Promise.all([user('cm-admin', 'ADMIN'), user('cm-office', 'OFFICE')]);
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
    if (server.exitCode !== null) throw new Error(`Client methods API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Client methods API readiness failed: ${logs}`);
  [adminCookie, officeCookie] = await Promise.all([admin, office].map(login));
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

test('client phone numbers and email addresses', async (t) => {
  let asha;
  await t.test('a client has typed phones and emails; the first of each stays the one messages use', async () => {
    asha = await ok(
      'POST',
      '/clients',
      {
        firstName: 'Asha',
        lastName: `Rao ${suffix}`,
        phone: '555 0100',
        phoneType: 'MOBILE',
        phoneReceivesMessages: true,
        email: `asha-${suffix}@example.invalid`,
        emailType: 'PERSONAL',
        otherPhones: [{ number: '555 0101', type: 'WORK' }, phone('555 0102', 'FAX')],
        otherEmails: [{ address: `office-${suffix}@example.invalid`, type: 'WORK' }],
      },
      officeCookie,
    );
    assert.deepEqual(methods(asha), {
      phone: '555 0100',
      phoneType: 'MOBILE',
      phoneReceivesMessages: true,
      email: `asha-${suffix}@example.invalid`,
      emailType: 'PERSONAL',
      otherPhones: [phone('555 0101', 'WORK'), phone('555 0102', 'FAX')],
      otherEmails: [{ address: `office-${suffix}@example.invalid`, type: 'WORK' }],
    });
    const plain = await ok('POST', '/clients', { name: `Plain ${suffix}`, email: '', phone: '' });
    assert.deepEqual(
      methods(plain),
      {
        phone: null,
        phoneType: 'MAIN',
        phoneReceivesMessages: false,
        email: null,
        emailType: 'MAIN',
        otherPhones: [],
        otherEmails: [],
      },
      'empty values are no phone or email',
    );
    for (const [body, label] of [
      [{ otherPhones: [{ number: '555-0100' }] }, 'a repeated phone'],
      [{ otherEmails: [{ address: `ASHA-${suffix}@example.invalid` }] }, 'a repeated email'],
      [{ phoneType: 'PAGER' }, 'an unknown phone type'],
      [{ otherEmails: [{ address: 'not-an-address' }] }, 'a bad email'],
      [
        {
          otherPhones: Array.from({ length: 11 }, (_, index) => ({
            number: `555 02${String(index).padStart(2, '0')}`,
          })),
        },
        'eleven other phones',
      ],
    ])
      assert.equal((await api('PATCH', `/clients/${asha.id}`, body)).status, 400, label);
  });

  await t.test('clearing the first phone or email moves the next one up; other changes leave them alone', async () => {
    assert.deepEqual(
      methods(await ok('PATCH', `/clients/${asha.id}`, { notes: 'Gate code 4417' })),
      methods(asha),
      'a change without phones or emails keeps them',
    );
    const moved = await ok('PATCH', `/clients/${asha.id}`, { phone: '', email: '' });
    assert.deepEqual(methods(moved), {
      phone: '555 0101',
      phoneType: 'WORK',
      phoneReceivesMessages: false,
      email: `office-${suffix}@example.invalid`,
      emailType: 'WORK',
      otherPhones: [phone('555 0102', 'FAX')],
      otherEmails: [],
    });
    asha = await ok('PATCH', `/clients/${asha.id}`, {
      otherPhones: [phone('555 0102', 'FAX'), phone('90000 33333', 'HOME', true)],
      otherEmails: [{ address: `home-${suffix}@example.invalid`, type: 'PERSONAL' }],
    });
    assert.equal(asha.otherPhones.length, 2);
  });

  await t.test('the client list finds clients by their other phones and emails', async () => {
    const ids = async (search) =>
      (await ok('GET', `/clients?search=${encodeURIComponent(search)}&status=all`)).map((client) => client.id);
    assert.deepEqual(await ids('90000 333'), [asha.id]);
    assert.deepEqual(await ids(`HOME-${suffix}`), [asha.id], 'emails ignore case');
    assert.deepEqual(await ids(`zz-${suffix}`), []);
  });

  await t.test('exports write every phone and email; imports read them back typed', async () => {
    const csv = await fetch(`${base}/client-exports/csv`, { headers: { Origin: origin, Cookie: adminCookie } }).then(
      (response) => response.text(),
    );
    assert.ok(
      csv.includes(
        `"office-${suffix}@example.invalid, home-${suffix}@example.invalid","","","90000 33333","555 0101","555 0102",""`,
      ),
      'Email, then Main, Mobile, Home, Work, Fax and Other phone',
    );
    const vcard = await fetch(`${base}/client-exports/vcard`, {
      headers: { Origin: origin, Cookie: adminCookie },
    }).then((response) => response.text());
    for (const line of [
      `EMAIL;TYPE=INTERNET,WORK:office-${suffix}@example.invalid`,
      `EMAIL;TYPE=INTERNET,HOME:home-${suffix}@example.invalid`,
      'TEL;TYPE=WORK:555 0101',
      'TEL;TYPE=FAX:555 0102',
      'TEL;TYPE=HOME:90000 33333',
    ])
      assert.ok(vcard.includes(line), line);
    const body = {
      headers: ['Name', 'Email', 'Main phone', 'Mobile phone', 'Fax'],
      mapping: ['name', 'email', 'mainPhone', 'mobilePhone', 'faxPhone'],
      rows: [
        [
          `Imported ${suffix}`,
          `imp-${suffix}@example.invalid, alt-${suffix}@example.invalid`,
          '555 0300',
          '555 0301; 555 0302',
          '555 0309',
        ],
      ],
    };
    const seen = await ok('POST', '/client-imports/preview', body);
    await ok('POST', '/client-imports', { ...body, previewToken: seen.previewToken });
    const imported = await db.client.findFirstOrThrow({ where: { companyId: company.id, name: `Imported ${suffix}` } });
    assert.deepEqual(methods(imported), {
      phone: '555 0300',
      phoneType: 'MAIN',
      phoneReceivesMessages: false,
      email: `imp-${suffix}@example.invalid`,
      emailType: 'MAIN',
      otherPhones: [phone('555 0301'), phone('555 0302'), phone('555 0309', 'FAX')],
      otherEmails: [{ address: `alt-${suffix}@example.invalid`, type: 'OTHER' }],
    });
    assert.equal(imported.notes, null, 'nothing is pushed into the notes');
  });

  await t.test("merging adds the other client's phones and emails that are new", async () => {
    const secondary = await ok('POST', '/clients', {
      name: `Asha duplicate ${suffix}`,
      phone: '555 0400',
      email: `dup-${suffix}@example.invalid`,
      otherPhones: [phone('555-0101', 'OTHER'), phone('555 0401', 'MOBILE', true)],
      otherEmails: [
        { address: `HOME-${suffix}@example.invalid`, type: 'OTHER' },
        { address: `extra-${suffix}@example.invalid`, type: 'WORK' },
      ],
    });
    await ok('POST', `/clients/${asha.id}/merge`, { secondaryClientId: secondary.id });
    const merged = await ok('GET', `/clients/${asha.id}`);
    assert.deepEqual(
      merged.otherPhones,
      [phone('555 0102', 'FAX'), phone('90000 33333', 'HOME', true), phone('555 0401', 'MOBILE', true)],
      'a phone the primary has (555-0101) is not added twice',
    );
    assert.deepEqual(merged.otherEmails, [
      { address: `home-${suffix}@example.invalid`, type: 'PERSONAL' },
      { address: `extra-${suffix}@example.invalid`, type: 'WORK' },
    ]);
    assert.ok(
      merged.contacts.some(
        (contact) => contact.email === `dup-${suffix}@example.invalid` && contact.phone === '555 0400',
      ),
      'the first phone and email still become a merged contact',
    );
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'client.merged', entityId: asha.id },
    });
    assert.equal(audit.metadata.keptOtherPhonesAndEmails, 2);
  });
});
