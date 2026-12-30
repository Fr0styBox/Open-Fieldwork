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
const password = `BadDebt-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreignCompany,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie;
const key = () => randomUUID();
async function api(method, path, body, cookie = adminCookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let data = raw;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: response.status, data, headers: response.headers };
}
async function ok(method, path, body, cookie = adminCookie, headers) {
  const result = await api(method, path, body, cookie, headers);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
  );
  return result.data;
}
async function login(user) {
  const result = await api('POST', '/auth/login', { email: user.email, password }, null);
  assert.equal(result.status, 201);
  return result.headers.get('set-cookie').split(';')[0];
}
const newClient = (extra) =>
  ok('POST', '/clients', { name: `Bad debt client ${key()}`, email: `client-${key()}@example.invalid`, ...extra });
const newInvoice = (client, extra = {}) =>
  ok('POST', '/invoices', {
    clientId: client.id,
    title: `Bad debt invoice ${key()}`,
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 10000 }],
    ...extra,
  });
const issued = async (client, extra) => {
  const invoice = await newInvoice(client, extra);
  return ok('POST', `/invoices/${invoice.id}/issue`, {});
};
const pay = (invoice, amountCents) =>
  ok('POST', `/invoices/${invoice.id}/payments`, { amountCents, method: 'CASH', idempotencyKey: key() });
const close = (invoice, body = {}, cookie) => ok('POST', `/invoices/${invoice.id}/bad-debt`, body, cookie);

before(async () => {
  company = await db.company.create({
    data: { name: `Bad debt verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreignCompany = await db.company.create({ data: { name: `Bad debt isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const users = await Promise.all([
    user('baddebt-admin', 'ADMIN'),
    user('baddebt-office', 'OFFICE'),
    user('baddebt-field', 'FIELD'),
    user('baddebt-outsider', 'ADMIN', foreignCompany.id),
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
    if (server.exitCode !== null) throw new Error(`Bad debt API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Bad debt API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(users.map(login));
});
after(async () => {
  // This API runs with mail disabled, so its sends stay queued; cancel them so they never reach later suites' workers.
  await db.outboxEvent.updateMany({
    where: { companyId: company.id, status: 'PENDING' },
    data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
  });
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('invoice bad debt', async (t) => {
  await t.test(
    'closing writes off exactly the remaining balance and blocks payment and delivery until reopened',
    async () => {
      const client = await newClient(),
        full = await issued(client, { dueAt: new Date(Date.now() - 5 * 86400000).toISOString() }),
        partial = await issued(client);
      await pay(partial, 2500);
      assert.equal(full.capabilities.canCloseAsBadDebt, true);
      assert.equal(full.capabilities.canReopen, false);
      for (const [cookie, status] of [
        [fieldCookie, 403],
        [null, 401],
        [foreignCookie, 404],
      ])
        assert.equal((await api('POST', `/invoices/${full.id}/bad-debt`, {}, cookie)).status, status);
      for (const invalid of [{ reason: '' }, { reason: 'x'.repeat(501) }, { badDebtCents: 1 }])
        assert.equal((await api('POST', `/invoices/${full.id}/bad-debt`, invalid)).status, 400);
      const closed = await close(full, { reason: 'Client moved away' }, officeCookie);
      assert.equal(closed.status, 'BAD_DEBT');
      assert.equal(closed.badDebtCents, full.totalCents);
      assert.ok(closed.badDebtAt);
      assert.equal(closed.badDebtReason, 'Client moved away');
      assert.equal(closed.capabilities.canCloseAsBadDebt, false);
      assert.equal(closed.capabilities.canReopen, true);
      const closedPartial = await close(partial);
      assert.equal(closedPartial.badDebtCents, partial.totalCents - 2500, 'Only the unpaid remainder is written off');
      assert.equal(closedPartial.paidCents, 2500);
      const repeat = await close(full, { reason: 'Different reason' });
      assert.equal(repeat.badDebtAt, closed.badDebtAt);
      assert.equal(repeat.badDebtReason, 'Client moved away', 'Repeating changes nothing');
      assert.equal(
        (
          await api('POST', `/invoices/${full.id}/payments`, {
            amountCents: 100,
            method: 'CASH',
            idempotencyKey: key(),
          })
        ).status,
        409,
        'No payment while written off',
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, entityId: full.id, action: 'invoice.bad_debt' },
      });
      assert.deepEqual(audit.metadata, {
        badDebtCents: full.totalCents,
        statusBefore: 'ISSUED',
        reason: 'Client moved away',
      });
      const deliveryPreview = await ok('POST', '/invoice-deliveries/preview', {
        method: 'EMAIL',
        invoiceIds: [full.id],
      });
      assert.deepEqual(
        [deliveryPreview.eligible, deliveryPreview.items[0].outcome, deliveryPreview.items[0].reason],
        [false, 'SKIP', 'NOT_DELIVERABLE_STATUS'],
      );
      const other = await issued(client),
        mixed = await ok('POST', '/invoice-deliveries/preview', { method: 'EMAIL', invoiceIds: [full.id, other.id] });
      const made = await ok('POST', '/invoice-deliveries', {
        method: 'EMAIL',
        invoiceIds: [full.id, other.id],
        previewToken: mixed.previewToken,
        idempotencyKey: key(),
      });
      assert.deepEqual(
        made.items.find((row) => row.invoiceId === full.id),
        {
          ...made.items.find((row) => row.invoiceId === full.id),
          statusBefore: 'BAD_DEBT',
          outcome: 'SKIPPED',
          reason: 'NOT_DELIVERABLE_STATUS',
        },
        'The ledger records a skipped bad-debt invoice',
      );
      const options = await ok('GET', '/invoice-deliveries/options?method=EMAIL');
      assert.ok(
        !options.groups.flatMap((group) => group.items).some((row) => [full.id, partial.id].includes(row.id)),
        'Bad debt leaves the awaiting-payment and past-due groups',
      );
      const reopened = await ok('POST', `/invoices/${full.id}/reopen`, undefined, officeCookie);
      assert.deepEqual(
        [reopened.status, reopened.badDebtAt, reopened.badDebtCents, reopened.badDebtReason],
        ['ISSUED', null, null, null],
      );
      assert.equal((await ok('POST', `/invoices/${partial.id}/reopen`)).status, 'PARTIALLY_PAID');
      assert.equal(
        (await ok('POST', `/invoices/${full.id}/reopen`)).status,
        'ISSUED',
        'Reopening an open invoice changes nothing',
      );
      await pay(full, full.totalCents);
      assert.equal(
        (await ok('GET', `/invoices/${full.id}`)).status,
        'PAID',
        'A later payment can be recorded after reopening',
      );
      assert.ok(await db.auditLog.findFirst({ where: { entityId: full.id, action: 'invoice.bad_debt_reversed' } }));
    },
  );

  await t.test('drafts, paid and settled invoices cannot be written off; reopen needs bad debt', async () => {
    const client = await newClient(),
      draft = await newInvoice(client),
      paid = await issued(client);
    await pay(paid, paid.totalCents);
    for (const invoice of [draft, paid]) {
      assert.equal((await api('POST', `/invoices/${invoice.id}/bad-debt`, {})).status, 409);
      assert.equal((await api('POST', `/invoices/${invoice.id}/reopen`)).status, 409);
    }
    assert.equal((await api('POST', `/invoices/${draft.id}/reopen`, undefined, fieldCookie)).status, 403);
    assert.equal((await api('POST', `/invoices/${draft.id}/reopen`, undefined, foreignCookie)).status, 404);
  });

  await t.test('reminders stop, the portal hides the invoice and its customer PDF shows no balance', async () => {
    const client = await newClient(),
      invoice = await issued(client, { dueAt: new Date(Date.now() + 3 * 86400000).toISOString() });
    const before = await ok('GET', `/invoices/${invoice.id}/reminders`);
    assert.ok(before.episode, 'Issuing captured an episode');
    await close(invoice);
    const occurrences = await db.reminderOccurrence.findMany({ where: { episode: { invoiceId: invoice.id } } });
    assert.ok(
      occurrences.length > 0 && occurrences.every((row) => ['CANCELED', 'SKIPPED'].includes(row.state)),
      'No payment reminder remains scheduled',
    );
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    const token = new URLSearchParams(new URL(link.url).hash.slice(1)).get('token');
    const visible = await issued(client),
      portal = await ok('GET', '/portal', undefined, null, { 'x-portal-token': token });
    assert.ok(portal.invoices.some((row) => row.id === visible.id));
    assert.ok(!portal.invoices.some((row) => row.id === invoice.id), 'Clients do not see bad-debt invoices');
    const pdf = await fetch(`${base}/invoices/${invoice.id}/pdf`, { headers: { Cookie: adminCookie, Origin: origin } });
    assert.equal(pdf.status, 200);
    assert.equal(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
      '%PDF-',
    );
    const { DocumentsService } = require('../../apps/api/dist/documents/documents.service.js');
    const model = await new DocumentsService(db).companyModel(company.id, 'invoice', invoice.id);
    assert.equal(model.status, 'CLOSED', 'The customer document does not name the write-off');
  });

  await t.test('reports exclude written-off balances from outstanding and aging and list bad debt', async () => {
    const client = await newClient({ name: `Bad debt report client ${suffix}` });
    const before = await ok('GET', '/reports', undefined, officeCookie);
    const written = await issued(client, { dueAt: new Date(Date.now() - 40 * 86400000).toISOString() }),
      open = await issued(client);
    await pay(written, 1000);
    const middle = await ok('GET', '/reports'),
      dashboardBefore = await ok('GET', '/dashboard');
    await close(written);
    const after = await ok('GET', '/reports');
    assert.equal(after.totals.revenueCents, middle.totals.revenueCents, 'Billed revenue is unchanged');
    assert.equal(after.totals.outstandingCents, middle.totals.outstandingCents - (written.totalCents - 1000));
    assert.equal(after.invoiceAging.days31to60Cents, middle.invoiceAging.days31to60Cents - (written.totalCents - 1000));
    assert.equal(after.totals.badDebtCents, before.totals.badDebtCents + written.totalCents - 1000);
    assert.equal(
      after.totals.profitCents,
      middle.totals.profitCents - (written.totalCents - 1000),
      'Company profit subtracts the write-off',
    );
    const row = after.badDebt.find((entry) => entry.id === written.id);
    assert.deepEqual([row.clientName, row.badDebtCents, row.paidCents], [client.name, written.totalCents - 1000, 1000]);
    assert.ok(!after.badDebt.some((entry) => entry.id === open.id));
    const dashboardAfter = await ok('GET', '/dashboard');
    assert.equal(
      dashboardAfter.stats.outstandingCents,
      dashboardBefore.stats.outstandingCents - (written.totalCents - 1000),
      'The dashboard balance excludes the write-off',
    );
  });

  await t.test('a client whose only unpaid invoice is bad debt can be archived', async () => {
    const client = await newClient(),
      invoice = await issued(client);
    assert.equal(
      (await api('PATCH', `/clients/${client.id}`, { archived: true })).status,
      409,
      'An open invoice blocks archiving',
    );
    await close(invoice);
    assert.equal((await ok('PATCH', `/clients/${client.id}`, { archived: true })).archived, true);
  });
});
