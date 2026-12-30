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
const password = `Custom-fields-create-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users = {},
  cookies = {};
async function api(method, path, body, cookie = cookies.admin) {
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
async function ok(method, path, body, cookie = cookies.admin) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 400)}`,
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

before(async () => {
  company = await db.company.create({
    data: { name: `Custom fields create ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Custom fields isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  for (const [key, role, companyId] of [
    ['admin', 'ADMIN'],
    ['office', 'OFFICE'],
    ['field', 'FIELD'],
    ['outsider', 'ADMIN', foreign.id],
  ])
    users[key] = await db.user.create({
      data: {
        name: `${key} ${suffix}`,
        role,
        companyId: companyId ?? company.id,
        passwordHash,
        email: `${key}-cfc-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Custom fields API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Custom fields API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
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

const field = (body) => ok('POST', '/custom-fields', body);
const valuesOf = async (entityType, entityId, cookie) =>
  Object.fromEntries(
    (
      await ok('GET', `/custom-fields/values?entityType=${entityType}&entityId=${entityId}`, undefined, cookie)
    ).items.map((item) => [item.name, [item.value, item.isDefault]]),
  );

test('custom fields on create forms and team members', async (t) => {
  await t.test('"or team": team fields hold values on team members, for administrators only', async () => {
    const licence = await field({ target: 'TEAM', name: 'Licence number', valueType: 'TEXT' });
    const shirt = await field({
      target: 'TEAM',
      name: 'Shirt size',
      valueType: 'DROPDOWN',
      options: ['S', 'M', 'L'],
      defaultValue: 'M',
    });
    assert.equal(
      (await api('POST', '/custom-fields', { target: 'TEAM', name: 'Moves on', valueType: 'TEXT', transferable: true }))
        .status,
      400,
      'team fields are not transferable',
    );
    assert.equal(
      (await api('PATCH', `/custom-fields/${licence.id}`, { clientFacing: true })).status,
      400,
      'team fields are not client-facing',
    );
    await ok('PUT', '/custom-fields/values', {
      entityType: 'TEAM',
      entityId: users.field.id,
      values: { [licence.id]: 'EL-4421' },
    });
    assert.deepEqual(await valuesOf('TEAM', users.field.id), {
      'Licence number': ['EL-4421', false],
      'Shirt size': ['M', true],
    });
    assert.equal(
      (await api('GET', `/custom-fields/values?entityType=TEAM&entityId=${users.field.id}`, undefined, cookies.office))
        .status,
      403,
      'office users do not manage the team',
    );
    assert.equal(
      (
        await api('PUT', '/custom-fields/values', {
          entityType: 'TEAM',
          entityId: users.outsider.id,
          values: { [shirt.id]: 'L' },
        })
      ).status,
      404,
      "another company's user",
    );
    assert.equal(
      (
        await api('PUT', '/custom-fields/values', {
          entityType: 'CLIENT',
          entityId: users.field.id,
          values: { [licence.id]: 'x' },
        })
      ).status,
      404,
    );
  });

  await t.test(
    'create pages: values typed when creating a client, property, quote, job or invoice are saved with it',
    async () => {
      const gate = await field({ target: 'CLIENT', name: 'Gate code', valueType: 'TEXT' });
      const dog = await field({ target: 'PROPERTY', name: 'Dog on site', valueType: 'BOOLEAN', transferable: true });
      const visits = await field({ target: 'QUOTE', name: 'Visits a year', valueType: 'NUMBER', transferable: true });
      const crew = await field({ target: 'JOB', name: 'Crew size', valueType: 'NUMBER' });
      const po = await field({ target: 'INVOICE', name: 'PO number', valueType: 'TEXT' });
      const client = await ok('POST', '/clients', {
        name: `Create form client ${suffix}`,
        customFields: { [gate.id]: '4521' },
      });
      assert.deepEqual((await valuesOf('CLIENT', client.id))['Gate code'], ['4521', false]);
      const property = await ok(
        'POST',
        `/clients/${client.id}/properties`,
        { name: 'Home', address: '12 Garden Road', customFields: { [dog.id]: true } },
        cookies.office,
      );
      assert.deepEqual((await valuesOf('PROPERTY', property.id))['Dog on site'], [true, false]);
      const quote = await ok('POST', '/quotes', {
        clientId: client.id,
        propertyId: property.id,
        title: `Lawn ${suffix}`,
        lineItems: [{ name: 'Mowing', quantity: 1, unitPriceCents: 4000 }],
        customFields: { [visits.id]: 12, [dog.id]: false },
      });
      const onQuote = await valuesOf('QUOTE', quote.id);
      assert.deepEqual(
        [onQuote['Visits a year'], onQuote['Dog on site']],
        [
          [12, false],
          [false, false],
        ],
        'a value typed on the form wins over the one transferred from the property',
      );
      const job = await ok('POST', '/jobs', {
        clientId: client.id,
        title: `Lawn job ${suffix}`,
        lineItems: [{ name: 'Mowing', quantity: 1, unitPriceCents: 4000 }],
        customFields: { [crew.id]: 3 },
      });
      assert.deepEqual((await valuesOf('JOB', job.id))['Crew size'], [3, false]);
      const invoice = await ok('POST', '/invoices', {
        clientId: client.id,
        title: `Invoice ${suffix}`,
        lineItems: [{ name: 'Mowing', quantity: 1, unitPriceCents: 4000 }],
        customFields: { [po.id]: 'PO-77' },
      });
      assert.deepEqual((await valuesOf('INVOICE', invoice.id))['PO number'], ['PO-77', false]);
      const audit = await db.auditLog.count({
        where: { companyId: company.id, action: 'custom_field.values_updated' },
      });
      assert.ok(audit >= 5);
      for (const [body, status, label] of [
        [{ name: `Bad type ${suffix}`, customFields: { [gate.id]: 42 } }, 400, 'a value of the wrong type'],
        [{ name: `Wrong record ${suffix}`, customFields: { [crew.id]: 2 } }, 400, 'a job field on a client'],
        [{ name: `Unknown ${suffix}`, customFields: { missing: 'x' } }, 400, 'an unknown field'],
        [{ name: `Not an object ${suffix}`, customFields: ['x'] }, 400, 'not a map of values'],
      ])
        assert.equal((await api('POST', '/clients', body)).status, status, label);
      assert.equal(
        await db.client.count({
          where: {
            companyId: company.id,
            name: {
              in: [`Bad type ${suffix}`, `Wrong record ${suffix}`, `Unknown ${suffix}`, `Not an object ${suffix}`],
            },
          },
        }),
        0,
        'a refused value creates no client',
      );
      await ok('PATCH', `/custom-fields/${gate.id}`, { archived: true });
      assert.equal(
        (await api('POST', '/clients', { name: `Archived ${suffix}`, customFields: { [gate.id]: '1' } })).status,
        409,
        'an archived field is read-only',
      );
      const plain = await ok('POST', '/clients', { name: `No fields ${suffix}` });
      assert.equal(plain.name, `No fields ${suffix}`, 'creating without customFields still works');
    },
  );

  await t.test('team fields filled in when adding a team member', async () => {
    const van = await field({ target: 'TEAM', name: 'Van number', valueType: 'TEXT' });
    const member = await ok('POST', '/users', {
      name: `New tech ${suffix}`,
      email: `tech-cfc-${suffix}@example.invalid`,
      password,
      role: 'FIELD',
      customFields: { [van.id]: 'VAN-7' },
    });
    assert.equal((await valuesOf('TEAM', member.id))['Van number'][0], 'VAN-7');
    const refused = `refused-cfc-${suffix}@example.invalid`;
    assert.equal(
      (
        await api('POST', '/users', {
          name: 'Refused',
          email: refused,
          password,
          role: 'FIELD',
          customFields: { [van.id]: 7 },
        })
      ).status,
      400,
      'a value of the wrong type',
    );
    assert.equal(await db.user.count({ where: { email: refused } }), 0, 'a refused value adds no team member');
    assert.equal(
      (
        await api(
          'POST',
          '/users',
          {
            name: 'Office try',
            email: `office-try-${suffix}@example.invalid`,
            password,
            role: 'FIELD',
            customFields: { [van.id]: 'X' },
          },
          cookies.office,
        )
      ).status,
      403,
    );
  });
});
