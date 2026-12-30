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
const password = `Initial-balance-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreign,
  users,
  cookies = {};
const key = () => randomUUID();
async function api(method, path, body, cookie = cookies.admin) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data, type: response.headers.get('content-type') ?? '' };
}
async function ok(method, path, body, cookie = cookies.admin) {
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
const newClient = (name) =>
  ok('POST', '/clients', { name: `${name} ${suffix}`, email: `ib-${name.toLowerCase()}-${suffix}@example.invalid` });
const setBalance = (client, amountCents, extra = {}, cookie) =>
  api('POST', `/clients/${client.id}/initial-balances`, { amountCents, idempotencyKey: key(), ...extra }, cookie);

before(async () => {
  company = await db.company.create({
    data: { name: `Initial balance verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  // These cases read statement lines in time order; newest first (the default) is covered by statement-settings.test.mjs.
  await db.invoicingSettings.upsert({
    where: { companyId: company.id },
    create: { companyId: company.id, statementOrder: 'OLDEST_FIRST' },
    update: { statementOrder: 'OLDEST_FIRST' },
  });
  foreign = await db.company.create({
    data: { name: `Initial balance isolation ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  users = {
    admin: await user('ib-admin', 'ADMIN'),
    manager: await user('ib-manager', 'OFFICE'),
    noPayments: await user('ib-no-payments', 'OFFICE'),
    field: await user('ib-field', 'FIELD'),
    outsider: await user('ib-outsider', 'ADMIN', foreign.id),
  };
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
    if (server.exitCode !== null) throw new Error(`Initial balance API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Initial balance API readiness failed: ${logs}`);
  for (const [name, value] of Object.entries(users)) cookies[name] = await login(value);
  const presets = (await ok('GET', `/users/${users.noPayments.id}/permissions`)).presets;
  await ok('PUT', `/users/${users.noPayments.id}/permissions`, {
    permissions: { ...presets.MANAGER, payments: false },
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

// Docs/features/statements.md.
test('clients: initial balances', async (t) => {
  const client = await newClient('Holloway');

  await t.test('only users who record payments set one, within their company, with a valid amount', async () => {
    for (const [cookie, status] of [
      [cookies.noPayments, 403],
      [cookies.field, 403],
      [null, 401],
      [cookies.outsider, 404],
    ])
      assert.equal((await setBalance(client, 5000, {}, cookie)).status, status);
    for (const invalid of [
      { amountCents: 0 },
      { amountCents: -100 },
      { amountCents: 100000001 },
      { amountCents: 10.5 },
      { details: 'x'.repeat(501) },
      { method: 'CASH' },
    ])
      assert.equal((await setBalance(client, 5000, invalid)).status, 400, JSON.stringify(invalid).slice(0, 40));
    assert.equal(
      (await api('POST', `/clients/${client.id}/initial-balances`, { amountCents: 5000 })).status,
      400,
      'an idempotency key is required',
    );
    assert.equal(await db.clientInitialBalance.count({ where: { clientId: client.id } }), 0);
  });

  let balance;
  await t.test('it is outstanding on the account, once per client, and retries return it', async () => {
    const retry = key();
    const created = await ok(
      'POST',
      `/clients/${client.id}/initial-balances`,
      { amountCents: 125000, details: '  Carried over from the previous system  ', idempotencyKey: retry },
      cookies.manager,
    );
    balance = created.initialBalance;
    assert.deepEqual(
      [balance.amountCents, balance.details, balance.createdBy, balance.removedAt],
      [125000, 'Carried over from the previous system', 'ib-manager', null],
    );
    assert.deepEqual(
      [
        created.billing.outstandingCents,
        created.billing.creditCents,
        created.billing.balanceCents,
        created.billing.initialBalanceCents,
        created.billing.initialBalances.map((row) => row.id),
      ],
      [125000, 0, 125000, 125000, [balance.id]],
    );
    assert.equal(
      (
        await ok('POST', `/clients/${client.id}/initial-balances`, {
          amountCents: 125000,
          details: 'Carried over from the previous system',
          idempotencyKey: retry,
        })
      ).initialBalance.id,
      balance.id,
      'a retry returns the same balance',
    );
    assert.equal(
      (await api('POST', `/clients/${client.id}/initial-balances`, { amountCents: 100, idempotencyKey: retry })).status,
      409,
      'a reused key with other details',
    );
    const second = await setBalance(client, 5000);
    assert.deepEqual([second.status, second.data.code], [409, 'INITIAL_BALANCE_EXISTS']);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, entityId: client.id, action: 'client.initial_balance_set' },
    });
    assert.deepEqual(
      [audit.metadata.initialBalanceId, audit.metadata.amountCents, audit.actorId],
      [balance.id, 125000, users.manager.id],
    );
  });

  await t.test('deposits net against it, invoices add to it, and the statement and balance report agree', async () => {
    await ok('POST', `/clients/${client.id}/deposits`, {
      amountCents: 25000,
      method: 'BANK_TRANSFER',
      idempotencyKey: key(),
    });
    const draft = await ok('POST', '/invoices', {
      clientId: client.id,
      title: `Spring tidy ${suffix}`,
      lineItems: [{ name: 'Tidy', quantity: 1, unitPriceCents: 40000 }],
    });
    await ok('POST', `/invoices/${draft.id}/issue`, {});
    const billing = await ok('GET', `/clients/${client.id}/billing`);
    // The deposit is applied to the new invoice automatically only for quote deposits; this one stays as credit on account.
    assert.deepEqual([billing.outstandingCents, billing.creditCents, billing.balanceCents], [165000, 25000, 140000]);
    const statement = await ok('GET', `/clients/${client.id}/statement`);
    assert.deepEqual(
      statement.lines.map((line) => [line.kind, line.description, line.chargeCents, line.creditCents]).slice(0, 1),
      [['INITIAL_BALANCE', 'Initial balance · Carried over from the previous system', 125000, 0]],
    );
    assert.equal(statement.closingCents, billing.balanceCents, "the statement closes at the profile's balance");
    const report = await ok('GET', '/reports/client-balances');
    const row = report.rows.find((entry) => entry.clientId === client.id);
    assert.deepEqual(
      [row.invoicedCents, row.initialCents, row.paidCents, row.balanceCents],
      [40000, 125000, 25000, 140000],
    );
    const csv = await api('GET', '/reports/client-balances/csv');
    assert.match(
      csv.data,
      /"Client","Balance","Paid to date","Invoiced","Initial balance","Written off","Phone","Email"/,
    );
    assert.match(csv.data, new RegExp(`"Holloway ${suffix}","1400\\.00","250\\.00","400\\.00","1250\\.00","0\\.00"`));
    const impact = await ok('GET', `/clients/${client.id}/deletion`);
    assert.ok(impact.blockers.includes('1 initial balance'), JSON.stringify(impact.blockers));
  });

  await t.test('deleting takes it off the account and statement; the record stays and another can be set', async () => {
    assert.equal(
      (await api('DELETE', `/clients/${client.id}/initial-balances/${balance.id}`, undefined, cookies.noPayments))
        .status,
      403,
    );
    const other = await newClient('Elsewhere');
    assert.equal(
      (await api('DELETE', `/clients/${other.id}/initial-balances/${balance.id}`)).status,
      404,
      "through another client's path",
    );
    assert.equal(
      (await api('DELETE', `/clients/${client.id}/initial-balances/${balance.id}`, undefined, cookies.outsider)).status,
      404,
    );
    const removed = await ok(
      'DELETE',
      `/clients/${client.id}/initial-balances/${balance.id}`,
      undefined,
      cookies.manager,
    );
    assert.ok(removed.initialBalance.removedAt);
    assert.equal(removed.initialBalance.removedBy, 'ib-manager');
    assert.deepEqual(
      [removed.billing.outstandingCents, removed.billing.balanceCents, removed.billing.initialBalances.length],
      [40000, 15000, 0],
    );
    assert.equal(
      (await ok('DELETE', `/clients/${client.id}/initial-balances/${balance.id}`)).initialBalance.removedAt,
      removed.initialBalance.removedAt,
      'removing again changes nothing',
    );
    const statement = await ok('GET', `/clients/${client.id}/statement`);
    assert.equal(
      statement.lines.some((line) => line.kind === 'INITIAL_BALANCE'),
      false,
    );
    assert.equal(statement.closingCents, 15000);
    assert.equal(
      (await db.clientInitialBalance.findUniqueOrThrow({ where: { id: balance.id } })).removedById,
      users.manager.id,
      'the record stays',
    );
    assert.ok(
      await db.auditLog.findFirst({
        where: { companyId: company.id, entityId: client.id, action: 'client.initial_balance_removed' },
      }),
    );
    const again = await ok('POST', `/clients/${client.id}/initial-balances`, {
      amountCents: 9000,
      idempotencyKey: key(),
    });
    assert.equal(again.billing.outstandingCents, 49000);
  });

  await t.test('a merge moves standing initial balances to the primary client', async () => {
    const primary = await newClient('Keeper'),
      secondary = await newClient('Duplicate');
    await ok('POST', `/clients/${primary.id}/initial-balances`, { amountCents: 3000, idempotencyKey: key() });
    await ok('POST', `/clients/${secondary.id}/initial-balances`, {
      amountCents: 7000,
      details: 'Old ledger',
      idempotencyKey: key(),
    });
    const preview = await ok('GET', `/clients/${primary.id}/merge-preview?secondaryClientId=${secondary.id}`);
    assert.equal(preview.moves.initialBalances, 1);
    await ok('POST', `/clients/${primary.id}/merge`, { secondaryClientId: secondary.id });
    const billing = await ok('GET', `/clients/${primary.id}/billing`);
    assert.deepEqual(
      [billing.initialBalanceCents, billing.outstandingCents, billing.initialBalances.map((row) => row.amountCents)],
      [10000, 10000, [3000, 7000]],
      'both count after a merge',
    );
    assert.equal((await setBalance(primary, 100)).status, 409, 'and a third waits until they are deleted');
  });
});
