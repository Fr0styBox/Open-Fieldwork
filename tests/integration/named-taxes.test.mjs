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
const password = `Named-tax-verification-${randomUUID()}`;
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
    data: { name: `Named tax verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Named tax isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('nt-admin', 'ADMIN'),
    user('nt-office', 'OFFICE'),
    user('nt-field', 'FIELD'),
    user('nt-outsider', 'ADMIN', foreign.id),
    user('nt-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Named tax API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Named tax API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', { name: `Named tax client ${suffix}`, email: `nt-${suffix}@example.invalid` });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

const key = () => randomUUID();
const taxOf = (row) => [row.taxBps, row.taxName, row.taxComponents, row.taxCents, row.totalCents];

test('named tax rates, groups, defaults and document snapshots', async (t) => {
  let gst, pst, both, property;
  await t.test('administrators create rates and groups; names and members are checked', async () => {
    gst = await ok('POST', '/taxes', { name: 'GST', rateBps: 500 });
    pst = await ok('POST', '/taxes', { name: 'PST', rateBps: 700 });
    both = await ok('POST', '/taxes', { name: 'GST + PST', memberIds: [gst.id, pst.id] });
    assert.deepEqual(
      [both.kind, both.rateBps, both.components],
      [
        'GROUP',
        1200,
        [
          { name: 'GST', rateBps: 500 },
          { name: 'PST', rateBps: 700 },
        ],
      ],
    );
    assert.equal((await api('POST', '/taxes', { name: 'VAT', rateBps: 2000 }, officeCookie)).status, 403);
    assert.equal(
      (await api('POST', '/taxes', { name: 'gst', rateBps: 600 })).status,
      409,
      'active names are unique regardless of case',
    );
    assert.equal((await api('POST', '/taxes', { name: 'Solo', memberIds: [gst.id] })).status, 400);
    assert.equal(
      (await api('POST', '/taxes', { name: 'Nested', memberIds: [both.id, gst.id] })).status,
      400,
      'groups combine rates only',
    );
    const list = await ok('GET', '/taxes', undefined, officeCookie);
    assert.deepEqual(
      list.items.map((tax) => tax.name),
      ['GST', 'PST', 'GST + PST'],
    );
  });

  await t.test('the default tax and property taxes decide what new documents start with', async () => {
    assert.equal((await api('PATCH', '/settings', { defaultTaxId: both.id, taxBps: 1000 })).status, 400);
    const settings = await ok('PATCH', '/settings', { defaultTaxId: both.id });
    assert.deepEqual([settings.defaultTaxId, settings.taxBps], [both.id, 1200]);
    assert.deepEqual(await ok('GET', '/taxes/default', undefined, officeCookie), {
      taxId: both.id,
      source: 'COMPANY_DEFAULT',
      taxBps: 1200,
      taxName: 'GST + PST',
      taxComponents: both.components,
    });
    property = await ok('POST', `/clients/${client.id}/properties`, {
      name: 'Lake house',
      address: '2 Synthetic Shore',
      taxId: gst.id,
    });
    assert.equal(property.taxId, gst.id);
    assert.deepEqual((await ok('GET', `/taxes/default?propertyId=${property.id}`)).source, 'PROPERTY');
    const plain = await ok('POST', `/clients/${client.id}/properties`, { name: 'Shed', address: '3 Synthetic Shore' });
    assert.equal(
      (await ok('GET', `/taxes/default?propertyId=${plain.id}`)).taxId,
      both.id,
      'a property without its own tax follows the default',
    );
  });

  let quote, job;
  await t.test('documents snapshot the named tax and carry it to jobs and invoices', async () => {
    quote = await newQuote({
      taxId: both.id,
      taxBps: 0,
      lineItems: [{ name: 'Dock repair', quantity: 1, unitPriceCents: 10625 }],
    });
    assert.deepEqual(taxOf(quote), [1200, 'GST + PST', both.components, 1275, 11900]);
    const custom = await newQuote({ taxBps: 800 });
    assert.deepEqual(taxOf(custom).slice(0, 3), [800, null, null]);
    assert.equal((await api('GET', `/quotes/${quote.id}/pdf`)).type, 'application/pdf');
    await approve(quote.id);
    const sameRate = await api('PATCH', `/quotes/${quote.id}`, {
      clientId: client.id,
      title: quote.title,
      taxBps: 1200,
      lineItems: [{ name: 'Dock repair', quantity: 1, unitPriceCents: 10625 }],
    });
    assert.equal(sameRate.status, 409, 'the same rate as a custom rate changes the accepted terms');
    job = await ok('POST', `/quotes/${quote.id}/convert`, {});
    assert.deepEqual(taxOf(job), taxOf(quote));
    const kept = await ok('PATCH', `/jobs/${job.id}`, { title: 'Dock repair (renamed)' });
    assert.deepEqual(taxOf(kept), taxOf(quote), 'a partial edit keeps the named tax');
    const invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
    assert.deepEqual(taxOf(invoice), taxOf(quote));
    await ok('POST', `/invoices/${invoice.id}/issue`, {});
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    token = new URL(link.url).hash.replace('#token=', '');
    const shown = (await portal('GET', '/portal')).data.invoices.find((row) => row.id === invoice.id);
    assert.deepEqual([shown.taxName, shown.taxComponents], ['GST + PST', both.components]);
  });

  // A combined invoice keeps the named tax its jobs share; another tax at the same rate is its own invoice.
  await t.test(
    "combined invoices keep the jobs' named tax; a different tax at the same rate is its own invoice",
    async () => {
      const owner = await ok('POST', '/clients', {
        name: `Combined tax client ${suffix}`,
        email: `ct-${suffix}@example.invalid`,
      });
      const newJob = (extra) =>
        ok('POST', '/jobs', {
          clientId: owner.id,
          title: `Combined tax job ${randomUUID().slice(0, 6)}`,
          lineItems: [{ name: 'Gutter clean', quantity: 1, unitPriceCents: 10000 }],
          ...extra,
        });
      const first = await newJob({ taxId: both.id }),
        second = await newJob({ taxId: both.id }),
        custom = await newJob({ taxBps: 1200 });
      assert.deepEqual(
        [first.taxName, second.taxName, custom.taxName, custom.taxBps],
        ['GST + PST', 'GST + PST', null, 1200],
      );
      const input = {
        selectionMode: 'EXPLICIT_JOBS',
        selections: [first, second, custom].map((job) => ({ jobId: job.id, kind: 'ONE_OFF' })),
      };
      const preview = await ok('POST', '/invoice-batches/preview', input);
      assert.equal(preview.eligible, true, JSON.stringify(preview.reasons));
      const shape = (group) => [
        group.taxBps,
        group.taxName ?? null,
        group.sourceJobs.map((job) => job.id).sort(),
        group.totals.taxCents,
        group.totals.totalCents,
      ];
      assert.deepEqual(
        preview.groups.map(shape).sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
        [
          [1200, 'GST + PST', [first.id, second.id].sort(), 2400, 22400],
          [1200, null, [custom.id], 1200, 11200],
        ],
        'same rate, different tax identities: two invoices; the named one sums both jobs',
      );
      const created = await ok('POST', '/invoice-batches', {
        ...input,
        previewToken: preview.previewToken,
        idempotencyKey: randomUUID(),
      });
      assert.equal(created.invoices.length, 2);
      const invoices = await Promise.all(created.invoices.map((row) => ok('GET', `/invoices/${row.id}`)));
      const named = invoices.find((row) => row.sourceJobs.length === 2),
        plain = invoices.find((row) => row.sourceJobs.length === 1);
      assert.deepEqual(taxOf(named), [1200, 'GST + PST', both.components, 2400, 22400]);
      assert.deepEqual(taxOf(plain), [1200, null, null, 1200, 11200]);
      assert.equal(named.pricingMode, 'SOURCE_SUM');
      const pdf = await api('GET', `/invoices/${named.id}/pdf`);
      assert.equal(pdf.type, 'application/pdf');
    },
  );

  await t.test('editing a tax never changes documents; the default rate follows the default tax', async () => {
    const edited = await ok('PATCH', `/taxes/${gst.id}`, { rateBps: 600 });
    assert.equal(edited.rateBps, 600);
    assert.deepEqual(
      taxOf(await ok('GET', `/quotes/${quote.id}`)),
      taxOf(quote),
      'existing documents keep their snapshot',
    );
    assert.equal((await ok('GET', '/settings')).taxBps, 1300, 'the default group now sums to 13%');
    assert.equal((await ok('GET', '/taxes/default')).taxBps, 1300);
    const fresh = await newQuote({ taxId: both.id });
    assert.deepEqual(fresh.taxComponents, [
      { name: 'GST', rateBps: 600 },
      { name: 'PST', rateBps: 700 },
    ]);
    assert.equal(
      (await api('PATCH', `/taxes/${both.id}`, { rateBps: 100 })).status,
      400,
      'a group has no rate of its own',
    );
  });

  await t.test('archiving is refused while a tax is in use and archived taxes cannot be chosen', async () => {
    const blocked = async (tax, pattern) => {
      const result = await api('PATCH', `/taxes/${tax.id}`, { archived: true });
      assert.equal(result.status, 409);
      assert.match(result.data.message, pattern);
    };
    await blocked(both, /default tax/);
    await blocked(gst, /propert/);
    await blocked(pst, /active tax group/);
    const spare = await ok('POST', '/taxes', { name: 'Eco levy', rateBps: 150 });
    const archived = await ok('PATCH', `/taxes/${spare.id}`, { archived: true });
    assert.equal(archived.archived, true);
    assert.equal(
      (
        await api('POST', '/quotes', {
          clientId: client.id,
          title: 'Archived tax',
          taxId: spare.id,
          lineItems: [line()],
        })
      ).status,
      400,
    );
    assert.equal((await api('PATCH', `/properties/${property.id}`, { taxId: spare.id })).status, 400);
    assert.deepEqual(
      (await ok('GET', '/taxes?status=archived')).items.map((tax) => tax.name),
      ['Eco levy'],
    );
    assert.equal((await ok('PATCH', `/taxes/${spare.id}`, { archived: false })).archived, false);
    // A custom default rate clears the default tax.
    const customDefault = await ok('PATCH', '/settings', { taxBps: 1000 });
    assert.deepEqual([customDefault.defaultTaxId, customDefault.taxBps], [null, 1000]);
    assert.equal((await ok('GET', '/taxes/default')).source, 'COMPANY_RATE');
    const audit = await db.auditLog.count({
      where: { companyId: company.id, action: { in: ['tax.created', 'tax.updated'] } },
    });
    assert.ok(audit >= 7);
  });
});
