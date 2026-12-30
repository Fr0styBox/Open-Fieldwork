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
const password = `Custom-field-verification-${randomUUID()}`;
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
    data: { name: `Custom field verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Custom field isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('cf-admin', 'ADMIN'),
    user('cf-office', 'OFFICE'),
    user('cf-field', 'FIELD'),
    user('cf-outsider', 'ADMIN', foreign.id),
    user('cf-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Custom field API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Custom field API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Custom field client ${suffix}`,
    email: `cf-${suffix}@example.invalid`,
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

const define = (body, cookie = adminCookie) => api('POST', '/custom-fields', body, cookie);
const values = async (entityType, entityId, cookie = adminCookie) =>
  Object.fromEntries(
    (
      await ok('GET', `/custom-fields/values?entityType=${entityType}&entityId=${entityId}`, undefined, cookie)
    ).items.map((item) => [item.name, [item.value, item.isDefault, item.inherited]]),
  );
const put = (entityType, entityId, body, cookie = adminCookie) =>
  api('PUT', '/custom-fields/values', { entityType, entityId, values: body }, cookie);

test('custom fields', async (t) => {
  const fields = {};
  let property;
  await t.test('administrators define fields of each field type; definitions are validated', async () => {
    const create = async (key, body) => {
      const result = await define(body);
      assert.equal(result.status, 201, JSON.stringify(result.data));
      fields[key] = result.data;
    };
    await create('gate', { target: 'CLIENT', name: 'Gate code', valueType: 'TEXT' });
    await create('access', {
      target: 'PROPERTY',
      name: 'Access',
      valueType: 'DROPDOWN',
      options: ['Front gate', 'Side lane'],
      defaultValue: 'Front gate',
      transferable: true,
    });
    await create('lawn', { target: 'PROPERTY', name: 'Lawn area', valueType: 'AREA', transferable: true });
    await create('permit', { target: 'QUOTE', name: 'Permit needed', valueType: 'BOOLEAN', transferable: true });
    await create('crew', { target: 'JOB', name: 'Crew size', valueType: 'NUMBER', defaultValue: 2 });
    await create('po', { target: 'INVOICE', name: 'PO number', valueType: 'TEXT' });
    assert.deepEqual(
      [fields.access.options, fields.access.defaultValue, fields.access.transferable, fields.crew.defaultValue],
      [['Front gate', 'Side lane'], 'Front gate', true, 2],
    );
    for (const [label, body] of [
      ['drop-down without options', { target: 'CLIENT', name: 'X1', valueType: 'DROPDOWN' }],
      ['options on text', { target: 'CLIENT', name: 'X2', valueType: 'TEXT', options: ['a'] }],
      ['transferable client field', { target: 'CLIENT', name: 'X3', valueType: 'TEXT', transferable: true }],
      ['default of the wrong type', { target: 'JOB', name: 'X4', valueType: 'NUMBER', defaultValue: 'two' }],
      [
        'default outside the options',
        { target: 'PROPERTY', name: 'X5', valueType: 'DROPDOWN', options: ['a'], defaultValue: 'b' },
      ],
      // 2026-10-18 (migration 082): team fields exist now (custom-fields-create suite); a transferable one is still refused.
      ['transferable team field', { target: 'TEAM', name: 'X6', valueType: 'TEXT', transferable: true }],
    ])
      assert.equal((await define(body)).status, 400, label);
    assert.equal(
      (await define({ target: 'CLIENT', name: 'Gate code', valueType: 'TEXT' })).status,
      409,
      'unique per record type',
    );
    assert.equal(
      (await define({ target: 'CLIENT', name: 'Office made', valueType: 'TEXT' }, officeCookie)).status,
      403,
    );
  });

  await t.test('values are typed per field; defaults show until a value is stored', async () => {
    property = await ok('POST', `/clients/${client.id}/properties`, { name: 'Home', address: '12 Garden Road' });
    assert.deepEqual(await values('PROPERTY', property.id), {
      Access: ['Front gate', true, false],
      'Lawn area': [null, false, false],
    });
    assert.equal((await put('CLIENT', client.id, { [fields.gate.id]: '4417#' })).status, 200);
    assert.equal(
      (
        await put('PROPERTY', property.id, {
          [fields.access.id]: 'Side lane',
          [fields.lawn.id]: { length: 30, width: 12.5 },
        })
      ).status,
      200,
    );
    assert.deepEqual(await values('PROPERTY', property.id), {
      Access: ['Side lane', false, false],
      'Lawn area': [{ length: 30, width: 12.5 }, false, false],
    });
    for (const [label, body] of [
      ['not an option', { [fields.access.id]: 'Back door' }],
      ['negative area', { [fields.lawn.id]: { length: -1, width: 2 } }],
      ['area needs both sides', { [fields.lawn.id]: { length: 1 } }],
      ['field of another record type', { [fields.gate.id]: 'x' }],
    ])
      assert.equal((await put('PROPERTY', property.id, body)).status, 400, label);
    assert.equal((await put('CLIENT', client.id, { [fields.gate.id]: null })).status, 200, 'null clears');
    assert.deepEqual(await values('CLIENT', client.id), { 'Gate code': [null, false, false] });
    await assert.rejects(
      db.customFieldValue.create({
        data: { companyId: company.id, fieldId: fields.crew.id, entityType: 'JOB', entityId: 'x', value: 'many' },
      }),
      /does not match the type/,
    );
  });

  await t.test('transferable values follow the work forward: property and quote to job, job to invoice', async () => {
    const quote = await ok('POST', '/quotes', {
      clientId: client.id,
      propertyId: property.id,
      title: 'Spring work',
      lineItems: [{ name: 'Mowing', quantity: 1, unitPriceCents: 5000 }],
    });
    assert.deepEqual(await values('QUOTE', quote.id), {
      Access: ['Side lane', false, true],
      'Lawn area': [{ length: 30, width: 12.5 }, false, true],
      'Permit needed': [null, false, false],
    });
    await put('QUOTE', quote.id, { [fields.permit.id]: true, [fields.access.id]: 'Front gate' });
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'approve' });
    const job = await ok('POST', `/quotes/${quote.id}/convert`, {});
    assert.deepEqual(await values('JOB', job.id), {
      Access: ['Front gate', false, true],
      'Lawn area': [{ length: 30, width: 12.5 }, false, true],
      'Permit needed': [true, false, true],
      'Crew size': [2, true, false],
    });
    await put('JOB', job.id, { [fields.crew.id]: 3 });
    const invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
    assert.deepEqual(await values('INVOICE', invoice.id), {
      Access: ['Front gate', false, true],
      'Lawn area': [{ length: 30, width: 12.5 }, false, true],
      'Permit needed': [true, false, true],
      'PO number': [null, false, false],
    });
    // Values do not flow backwards, and each record keeps its own copy.
    await put('JOB', job.id, { [fields.permit.id]: false });
    assert.equal((await values('QUOTE', quote.id))['Permit needed'][0], true);
    assert.equal((await values('INVOICE', invoice.id))['Permit needed'][0], true);
    const standalone = await ok('POST', '/invoices', {
      clientId: client.id,
      propertyId: property.id,
      title: 'Extra',
      lineItems: [{ name: 'Fix', quantity: 1, unitPriceCents: 1000 }],
    });
    assert.equal(
      (await values('INVOICE', standalone.id)).Access[0],
      'Side lane',
      'a new invoice for the property takes its values',
    );
  });

  await t.test(
    'editing keeps the type; archive hides on new records; delete only archived fields with their values',
    async () => {
      const renamed = await ok('PATCH', `/custom-fields/${fields.access.id}`, {
        name: 'Way in',
        addOptions: ['Back door'],
        defaultValue: 'Back door',
      });
      assert.deepEqual(
        [renamed.name, renamed.options, renamed.defaultValue],
        ['Way in', ['Front gate', 'Side lane', 'Back door'], 'Back door'],
      );
      await assert.rejects(
        db.customField.update({ where: { id: fields.access.id }, data: { valueType: 'TEXT' } }),
        /keeps its target, type and transferable/,
      );
      assert.equal(
        (await api('DELETE', `/custom-fields/${fields.gate.id}`, { confirm: true })).status,
        409,
        'archive first',
      );
      await put('CLIENT', client.id, { [fields.gate.id]: '9999' });
      await ok('PATCH', `/custom-fields/${fields.gate.id}`, { archived: true });
      const other = await ok('POST', '/clients', {
        name: `Second client ${suffix}`,
        email: `cf2-${suffix}@example.invalid`,
      });
      assert.deepEqual(await values('CLIENT', other.id), {}, 'archived fields are not offered on other records');
      assert.deepEqual(
        await values('CLIENT', client.id),
        { 'Gate code': ['9999', false, false] },
        'existing values stay visible',
      );
      assert.equal(
        (await put('CLIENT', client.id, { [fields.gate.id]: '1' })).status,
        409,
        'archived fields are read-only',
      );
      assert.equal((await api('PATCH', `/custom-fields/${fields.gate.id}`, { clientFacing: true })).status, 400);
      assert.equal(
        (await api('DELETE', `/custom-fields/${fields.gate.id}`, {})).status,
        400,
        'deletion needs confirmation',
      );
      const deleted = await ok('DELETE', `/custom-fields/${fields.gate.id}`, { confirm: true });
      assert.deepEqual([deleted.deleted, deleted.values], [true, 1]);
      assert.equal(await db.customFieldValue.count({ where: { fieldId: fields.gate.id } }), 0);
    },
  );

  await t.test('reorder, client-facing choice and permissions', async () => {
    const extra = (await define({ target: 'JOB', name: 'Equipment', valueType: 'TEXT' })).data;
    const reordered = await ok('POST', '/custom-fields/reorder', {
      target: 'JOB',
      fieldIds: [extra.id, fields.crew.id],
    });
    assert.deepEqual(
      reordered.items.map((item) => item.name),
      ['Equipment', 'Crew size'],
    );
    assert.equal(
      (await api('POST', '/custom-fields/reorder', { target: 'JOB', fieldIds: [extra.id] })).status,
      400,
      'every field once',
    );
    assert.equal((await ok('PATCH', `/custom-fields/${fields.po.id}`, { clientFacing: true })).clientFacing, true);
    assert.equal(
      (await api('GET', `/custom-fields/values?entityType=CLIENT&entityId=${client.id}`, undefined, fieldCookie))
        .status,
      403,
    );
    assert.equal(
      (await api('GET', `/custom-fields/values?entityType=CLIENT&entityId=${client.id}`, undefined, foreignCookie))
        .status,
      404,
    );
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'VIEWER' });
    try {
      assert.equal(
        (await api('GET', `/custom-fields/values?entityType=PROPERTY&entityId=${property.id}`, undefined, officeCookie))
          .status,
        200,
        'viewers read',
      );
      assert.equal(
        (await put('PROPERTY', property.id, { [fields.access.id]: 'Side lane' }, officeCookie)).status,
        403,
        'viewers do not edit',
      );
    } finally {
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    }
    assert.equal((await put('PROPERTY', property.id, { [fields.access.id]: 'Back door' }, officeCookie)).status, 200);
  });

  await t.test('only client-facing values reach the client, in the portal and on PDFs', async () => {
    const internal = (await define({ target: 'QUOTE', name: 'Internal note', valueType: 'TEXT' })).data;
    assert.equal(
      (await api('PATCH', `/custom-fields/${fields.crew.id}`, { clientFacing: true })).status,
      400,
      'a job field that does not transfer',
    );
    assert.equal(
      (await api('PATCH', `/custom-fields/${fields.access.id}`, { clientFacing: true })).status,
      400,
      'property fields stay internal',
    );
    await ok('PATCH', `/custom-fields/${fields.permit.id}`, { clientFacing: true });
    const quote = await ok('POST', '/quotes', {
      clientId: client.id,
      propertyId: property.id,
      title: 'Portal quote',
      lineItems: [line()],
    });
    await put('QUOTE', quote.id, { [fields.permit.id]: true, [internal.id]: 'Client is flexible on price' });
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
    const invoice = await ok('POST', '/invoices', {
      clientId: client.id,
      propertyId: property.id,
      title: 'Portal invoice',
      lineItems: [line()],
    });
    await put('INVOICE', invoice.id, { [fields.po.id]: 'PO-7781' });
    await ok('POST', `/invoices/${invoice.id}/issue`, {});
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    token = new URL(link.url).hash.replace('#token=', '');
    const overview = (await portal('GET', '/portal')).data;
    assert.deepEqual(overview.quotes.find((item) => item.id === quote.id).customFields, [
      { name: 'Permit needed', value: 'Yes' },
    ]);
    assert.deepEqual(overview.invoices.find((item) => item.id === invoice.id).customFields, [
      { name: 'PO number', value: 'PO-7781' },
    ]);
    const text = JSON.stringify(overview);
    for (const secret of ['Client is flexible', 'Internal note', 'Way in', 'Lawn area', 'Crew size'])
      assert.equal(text.includes(secret), false, secret);
    for (const path of [`/quotes/${quote.id}/pdf`, `/invoices/${invoice.id}/pdf`]) {
      const pdf = await api('GET', path);
      assert.equal(pdf.status, 200, path);
      assert.match(pdf.type, /application\/pdf/);
    }
  });

  await t.test('a batch invoice for one job takes the property and job values', async () => {
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      propertyId: property.id,
      title: 'Batch job',
      lineItems: [line()],
    });
    await put('JOB', job.id, { [fields.permit.id]: false });
    const input = { selectionMode: 'EXPLICIT_JOBS', selections: [{ jobId: job.id, kind: 'ONE_OFF' }] };
    const seen = await ok('POST', '/invoice-batches/preview', input);
    assert.equal(seen.eligible, true, JSON.stringify(seen.reasons));
    const made = await ok('POST', '/invoice-batches', {
      ...input,
      previewToken: seen.previewToken,
      idempotencyKey: randomUUID(),
    });
    const shown = await values('INVOICE', made.invoices[0].id);
    assert.deepEqual(
      [shown['Permit needed'], shown['Way in'], shown['Lawn area']],
      [
        [false, false, true],
        ['Back door', false, true],
        [{ length: 30, width: 12.5 }, false, true],
      ],
    );
  });

  await t.test('a recurring visit invoice takes the property and job values', async () => {
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      propertyId: property.id,
      title: 'Weekly mowing',
      lineItems: [line()],
    });
    await put('JOB', job.id, { [fields.permit.id]: true });
    const series = await ok('POST', `/jobs/${job.id}/recurrence`, {
      startAt: '2042-04-01T04:30:00Z',
      endAt: '2042-04-01T05:30:00Z',
      frequency: 'WEEKLY',
      occurrences: 2,
      assignedUserIds: [],
    });
    await ok('PATCH', `/jobs/${job.id}/billing`, { basis: 'PER_VISIT' });
    const plan = await ok('GET', `/jobs/${job.id}/invoicing-plan`);
    await ok('PATCH', `/jobs/${job.id}/invoicing-plan`, { version: plan.version, mode: 'NONE' });
    await ok('PATCH', `/visits/${series.visits[0].id}`, { status: 'COMPLETED' });
    const invoice = await ok('POST', `/jobs/${job.id}/billing-invoices`, {
      idempotencyKey: randomUUID(),
      visitIds: [series.visits[0].id],
    });
    const shown = await values('INVOICE', invoice.id);
    assert.deepEqual(
      [shown['Permit needed'], shown['Way in']],
      [
        [true, false, true],
        ['Back door', false, true],
      ],
    );
  });

  await t.test('deleting a job removes its custom field values', async () => {
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      propertyId: property.id,
      title: 'Deleted job',
      lineItems: [line()],
    });
    await put('JOB', job.id, { [fields.crew.id]: 4 });
    assert.equal(
      await db.customFieldValue.count({ where: { entityType: 'JOB', entityId: job.id } }),
      3,
      'its own value and the two transferred property values',
    );
    await ok('DELETE', `/jobs/${job.id}`, {});
    assert.equal(await db.customFieldValue.count({ where: { entityType: 'JOB', entityId: job.id } }), 0);
    const audit = await db.auditLog.findFirst({
      where: { companyId: company.id, action: 'job.deleted', entityId: job.id },
    });
    assert.equal(audit?.metadata?.customFieldValues, 3);
  });
});
