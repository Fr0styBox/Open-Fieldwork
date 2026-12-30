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
const password = `Quote-template-verification-${randomUUID()}`;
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
    data: { name: `Quote template verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Quote template isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('qt-admin', 'ADMIN'),
    user('qt-office', 'OFFICE'),
    user('qt-field', 'FIELD'),
    user('qt-outsider', 'ADMIN', foreign.id),
    user('qt-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Quote template API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Quote template API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', { name: `Template client ${suffix}`, email: `qt-${suffix}@example.invalid` });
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

const template = (name, extra = {}) => ({
  name,
  title: 'Spring garden clean-up',
  lineItems: [
    { name: 'Lawn mowing', quantity: 1, unitPriceCents: 4000 },
    { name: 'Hedge trimming', quantity: 2, unitPriceCents: 2500, taxable: false },
    { name: 'Leaf removal', quantity: 1, unitPriceCents: 3000, optional: true, selected: false },
    { name: 'Returning client', quantity: 1, unitPriceCents: -500 },
  ],
  deposit: { kind: 'PERCENT', value: 2500 },
  clientMessage: 'Thanks for asking us to quote.',
  disclaimer: 'Valid for 30 days.',
  ...extra,
});

test('quote templates', async (t) => {
  let created;
  await t.test('administrators create templates with the template sections; names are unique', async () => {
    created = await ok('POST', '/quote-templates', template('Spring clean-up'));
    assert.deepEqual(
      [
        created.name,
        created.title,
        created.lineItems.length,
        created.deposit,
        created.clientMessage,
        created.disclaimer,
      ],
      [
        'Spring clean-up',
        'Spring garden clean-up',
        4,
        { kind: 'PERCENT', value: 2500 },
        'Thanks for asking us to quote.',
        'Valid for 30 days.',
      ],
    );
    assert.deepEqual(
      created.lineItems.map((line) => [
        line.name,
        line.quantity,
        line.unitPriceCents,
        line.taxable,
        line.optional,
        line.selected,
      ]),
      [
        ['Lawn mowing', 1, 4000, true, false, true],
        ['Hedge trimming', 2, 2500, false, false, true],
        ['Leaf removal', 1, 3000, true, true, false],
        ['Returning client', 1, -500, true, false, true],
      ],
    );
    assert.equal((await api('POST', '/quote-templates', template('Spring clean-up'))).status, 409, 'unique names');
    assert.equal(
      (
        await api(
          'POST',
          '/quote-templates',
          template('Optional discount', {
            lineItems: [{ name: 'Less', quantity: 1, unitPriceCents: -100, optional: true }],
          }),
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await api(
          'POST',
          '/quote-templates',
          template('Too much discount', {
            lineItems: [
              { name: 'Small', quantity: 1, unitPriceCents: 100 },
              { name: 'Less', quantity: 1, unitPriceCents: -500 },
            ],
          }),
        )
      ).status,
      400,
    );
    assert.equal((await api('POST', '/quote-templates', template('No lines', { lineItems: [] }))).status, 400);
    assert.equal(
      (await api('POST', '/quote-templates', { ...template('Discounted'), discountCents: 100 })).status,
      400,
      'discounts are not templated',
    );
  });

  await t.test('applying links lines to the catalog by name; a renamed line keeps its own price', async () => {
    await ok('POST', '/products', { name: 'Lawn mowing', type: 'SERVICE', unitPriceCents: 4500, unitCostCents: 1500 });
    await ok('POST', '/products', {
      name: 'Hedge Trimming',
      type: 'SERVICE',
      unitPriceCents: 2800,
      unitCostCents: 900,
      taxable: true,
    });
    const applied = await ok('GET', `/quote-templates/${created.id}/apply`);
    assert.deepEqual(
      applied.lineItems.map((line) => [line.name, line.unitPriceCents, line.unitCostCents, line.taxable, line.linked]),
      [
        ['Lawn mowing', 4500, 1500, true, true],
        ['Hedge trimming', 2800, 900, true, true],
        ['Leaf removal', 3000, 0, true, false],
        ['Returning client', -500, 0, true, false],
      ],
    );
    // The applied values make a valid quote as-is.
    const quote = await ok('POST', '/quotes', {
      clientId: client.id,
      title: applied.title,
      lineItems: applied.lineItems.map(({ linked: _linked, ...line }) => line),
      deposit: applied.deposit,
      clientMessage: applied.clientMessage,
      disclaimer: applied.disclaimer,
    });
    assert.deepEqual(
      [quote.subtotalCents, quote.depositKind, quote.depositValue],
      [4500 + 5600 - 500, 'PERCENT', 2500],
    );
    // The template itself is unchanged.
    assert.equal(
      (await ok('GET', '/quote-templates')).items.find((row) => row.id === created.id).lineItems[0].unitPriceCents,
      4000,
    );
  });

  await t.test('editing replaces the sections; deleting is permanent and leaves quotes alone', async () => {
    const edited = await ok(
      'PATCH',
      `/quote-templates/${created.id}`,
      template('Spring clean-up (2027)', {
        deposit: { kind: 'NONE', value: 0 },
        lineItems: [{ name: 'Lawn mowing', quantity: 2, unitPriceCents: 4000 }],
      }),
    );
    assert.deepEqual(
      [edited.name, edited.deposit.kind, edited.lineItems.length],
      ['Spring clean-up (2027)', 'NONE', 1],
    );
    const other = await ok('POST', '/quote-templates', template('Autumn'));
    assert.equal((await api('PATCH', `/quote-templates/${other.id}`, template('Spring clean-up (2027)'))).status, 409);
    const quotes = await db.quote.count({ where: { companyId: company.id } });
    assert.deepEqual(await ok('DELETE', `/quote-templates/${other.id}`, {}), { id: other.id, deleted: true });
    assert.equal((await api('GET', `/quote-templates/${other.id}/apply`)).status, 404);
    assert.equal(await db.quote.count({ where: { companyId: company.id } }), quotes);
    assert.equal(await db.quoteTemplateLine.count({ where: { templateId: other.id } }), 0);
  });

  await t.test('only administrators manage templates; quote editors with prices use them', async () => {
    assert.equal((await api('POST', '/quote-templates', template('Office made'), officeCookie)).status, 403);
    assert.equal(
      (await api('PATCH', `/quote-templates/${created.id}`, template('Office edit'), officeCookie)).status,
      403,
    );
    assert.equal((await api('DELETE', `/quote-templates/${created.id}`, {}, officeCookie)).status, 403);
    assert.equal((await ok('GET', '/quote-templates', undefined, officeCookie)).items.length, 1);
    assert.equal((await api('GET', `/quote-templates/${created.id}/apply`, undefined, officeCookie)).status, 200);
    assert.equal((await api('GET', '/quote-templates', undefined, fieldCookie)).status, 403);
    assert.equal((await api('GET', `/quote-templates/${created.id}/apply`, undefined, foreignCookie)).status, 404);
    assert.equal((await ok('GET', '/quote-templates', undefined, foreignCookie)).items.length, 0);
  });

  await t.test('a company keeps at most 30 templates', async () => {
    const existing = (await ok('GET', '/quote-templates')).items.length;
    for (let i = existing; i < 30; i++)
      await ok(
        'POST',
        '/quote-templates',
        template(`Bulk ${i}`, { lineItems: [{ name: 'Visit', quantity: 1, unitPriceCents: 1000 }] }),
      );
    const over = await api('POST', '/quote-templates', template('One too many'));
    assert.equal(over.status, 409);
    assert.match(JSON.stringify(over.data), /up to 30 quote templates/);
    await assert.rejects(
      db.$transaction((tx) =>
        tx.quoteTemplate.create({
          data: { companyId: company.id, name: 'Direct 31', title: 'x', createdById: users.admin.id },
        }),
      ),
      /more than 30 quote templates/,
    );
  });
});
