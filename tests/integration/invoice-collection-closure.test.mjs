import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Close collection follow-up. The contract is docs/features/invoice-closure.md
// "Close collection follow-up": an administrative, audited closure that keeps the invoice's status, balance, receivables
// and reports; automated collection reminders and due-date automation messages stop until it is reopened.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `FollowUp-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreignCompany,
  users,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  automations,
  worker,
  followUps;
const delivered = [];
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
  return { status: response.status, data };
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
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}
function day(offset = 0) {
  const text = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const date = new Date(`${text}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
const at = (offset, clock) => new Date(`${day(offset)}T${clock}:00+05:30`);
const newClient = (extra) =>
  ok('POST', '/clients', { name: `Follow-up client ${key()}`, email: `client-${key()}@example.invalid`, ...extra });
const newInvoice = (client, extra = {}) =>
  ok('POST', '/invoices', {
    clientId: client.id,
    title: `Follow-up invoice ${key()}`,
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 10000 }],
    ...extra,
  });
const issued = async (client, extra) => {
  const invoice = await newInvoice(client, extra);
  return ok('POST', `/invoices/${invoice.id}/issue`, {});
};
const pay = (invoice, amountCents) =>
  ok('POST', `/invoices/${invoice.id}/payments`, { amountCents, method: 'CASH', idempotencyKey: key() });
const close = (invoice, reason = 'Client disputes the visit', cookie) =>
  ok('POST', `/invoices/${invoice.id}/collection-follow-up/close`, { reason }, cookie);
const reopen = (invoice, body = {}, cookie) =>
  ok('POST', `/invoices/${invoice.id}/collection-follow-up/reopen`, body, cookie);
const detail = (invoice) => ok('GET', `/invoices/${invoice.id}`);
const slots = async (invoice) =>
  (await ok('GET', `/invoices/${invoice.id}/reminders`)).occurrences
    .sort((a, b) => a.slot - b.slot)
    .map((row) => [row.slot, row.state, row.reason]);
const actor = (user) => ({
  id: user.id,
  companyId: user.companyId,
  name: user.name,
  email: user.email,
  role: user.role,
  hourlyCostCents: 0,
});

before(async () => {
  company = await db.company.create({
    data: { name: `Follow-up verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreignCompany = await db.company.create({
    data: { name: `Follow-up isolation ${suffix}`, timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, outsider] = await Promise.all([
    user('followup-admin', 'ADMIN'),
    user('followup-office', 'OFFICE'),
    user('followup-field', 'FIELD'),
    user('followup-outsider', 'ADMIN', foreignCompany.id),
  ]);
  users = { admin, office, field, outsider };
  // Sends stay queued (mail disabled) and the API's own automation check stays out of the way; this suite runs it at chosen times.
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled', AUTOMATION_SWEEP_MS: '86400000' },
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
    if (server.exitCode !== null) throw new Error(`Follow-up API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Follow-up API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  // Both invoice payment reminders on (0 and 3 days after the due date, 08:00) before any invoice is sent.
  const settings = await ok('GET', '/reminder-settings');
  const invoiceRules = settings.invoiceRules.map((rule) => ({ ...rule, enabled: true }));
  await ok('PATCH', '/reminder-settings', { version: settings.version, quoteRules: settings.quoteRules, invoiceRules });
  process.env.AUTOMATION_SWEEP_MS = '0';
  process.env.MAIL_MODE = 'local';
  const { AutomationsService } = require('../../apps/api/dist/automations/automations.module.js');
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  automations = new AutomationsService(db);
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
  followUps = require('../../apps/api/dist/finance/collection-follow-up.js');
});
after(async () => {
  // Later suites' workers must not run these rules or deliver these messages.
  for (const row of [company, foreignCompany])
    if (row) {
      await db.automationRule.updateMany({ where: { companyId: row.id }, data: { active: false } });
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
    }
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('invoice collection follow-up', async (t) => {
  await t.test(
    'editors close and reopen follow-up with a reason; the invoice, its balance and its payments are untouched',
    async () => {
      const client = await newClient(),
        invoice = await issued(client, { dueAt: at(5, '10:00').toISOString() });
      await pay(invoice, 2500);
      const before = await detail(invoice);
      assert.deepEqual(before.collectionFollowUp, {
        closed: false,
        current: null,
        history: [],
        collectible: true,
        capabilities: { canClose: true, canReopen: false },
      });
      for (const [cookie, status] of [
        [fieldCookie, 403],
        [null, 401],
        [foreignCookie, 404],
      ]) {
        assert.equal(
          (await api('POST', `/invoices/${invoice.id}/collection-follow-up/close`, { reason: 'Theirs' }, cookie))
            .status,
          status,
        );
        assert.equal(
          (await api('POST', `/invoices/${invoice.id}/collection-follow-up/reopen`, {}, cookie)).status,
          status,
        );
      }
      for (const invalid of [
        {},
        { reason: '   ' },
        { reason: 'x'.repeat(501) },
        { reason: 'Plan', status: 'PAID' },
        { reason: 'Plan', paidCents: 10000 },
      ])
        assert.equal(
          (await api('POST', `/invoices/${invoice.id}/collection-follow-up/close`, invalid)).status,
          400,
          JSON.stringify(invalid).slice(0, 50),
        );
      assert.equal(
        (await api('POST', `/invoices/${invoice.id}/collection-follow-up/reopen`, {})).status,
        409,
        'Nothing to reopen',
      );
      const closed = await close(invoice, '  Payment plan agreed by phone  ', officeCookie);
      assert.equal(closed.closed, true);
      assert.equal(closed.current.reason, 'Payment plan agreed by phone');
      assert.equal(closed.current.closedBy.id, users.office.id);
      assert.deepEqual(closed.capabilities, { canClose: false, canReopen: true });
      const again = await api('POST', `/invoices/${invoice.id}/collection-follow-up/close`, { reason: 'Again' });
      assert.equal(again.status, 409);
      assert.equal(again.data.code, 'FOLLOW_UP_ALREADY_CLOSED');
      const during = await detail(invoice);
      for (const field of ['status', 'totalCents', 'paidCents', 'dueAt', 'issuedAt', 'badDebtAt', 'number'])
        assert.deepEqual(during[field], before[field], `${field} is unchanged`);
      assert.equal(during.status, 'PARTIALLY_PAID');
      assert.equal(during.payments.length, 1, 'No payment was invented');
      assert.equal(await db.payment.count({ where: { invoiceId: invoice.id } }), 1);
      assert.equal(during.collectionFollowUp.closed, true);
      const reopened = await reopen(invoice, { reason: 'Plan missed' });
      assert.equal(reopened.closed, false);
      assert.equal(reopened.history.length, 1);
      assert.deepEqual(
        [reopened.history[0].reopenedBy.id, reopened.history[0].reopenReason],
        [users.admin.id, 'Plan missed'],
      );
      assert.equal(
        (await api('POST', `/invoices/${invoice.id}/collection-follow-up/reopen`, {})).status,
        409,
        'Reopening twice is refused',
      );
      const second = await close(invoice, 'Disputed again');
      assert.equal(second.history.length, 2, 'Each closure is kept');
      assert.equal(second.current.reason, 'Disputed again');
      const audits = await db.auditLog.findMany({
        where: { companyId: company.id, entityId: invoice.id, action: { startsWith: 'invoice.collection_follow_up' } },
        orderBy: { createdAt: 'asc' },
      });
      assert.deepEqual(
        audits.map((row) => [
          row.action,
          row.actorId,
          row.metadata.reason ?? null,
          row.metadata.status,
          row.metadata.balanceCents,
        ]),
        [
          [
            'invoice.collection_follow_up_closed',
            users.office.id,
            'Payment plan agreed by phone',
            'PARTIALLY_PAID',
            7500,
          ],
          ['invoice.collection_follow_up_reopened', users.admin.id, 'Plan missed', 'PARTIALLY_PAID', 7500],
          ['invoice.collection_follow_up_closed', users.admin.id, 'Disputed again', 'PARTIALLY_PAID', 7500],
        ],
      );
      const feed = await ok('GET', '/activity-feed');
      const items = feed.items.filter(
        (row) => row.action.startsWith('invoice.collection_follow_up') && row.href?.includes(invoice.id),
      );
      assert.deepEqual(
        items.map((row) => row.summary.replace(/ on .*/, '')),
        ['closed collection follow-up', 'reopened collection follow-up', 'closed collection follow-up'],
        'The activity feed says who closed and reopened follow-up',
      );
      await assert.rejects(
        db.invoiceCollectionClosure.deleteMany({ where: { invoiceId: invoice.id } }),
        /append_only/,
        'Closures cannot be deleted',
      );
    },
  );

  await t.test('only an issued or partly paid invoice with a balance has follow-up to close', async () => {
    const client = await newClient(),
      draft = await newInvoice(client),
      paid = await issued(client),
      voided = await issued(client),
      written = await issued(client);
    await pay(paid, paid.totalCents);
    await ok('POST', `/invoices/${voided.id}/void`, { reason: 'DUPLICATE' });
    await ok('POST', `/invoices/${written.id}/bad-debt`, { reason: 'Client moved away' });
    for (const invoice of [draft, paid, voided, written]) {
      const refused = await api('POST', `/invoices/${invoice.id}/collection-follow-up/close`, { reason: 'Disputed' });
      assert.equal(refused.status, 409, invoice.title);
      assert.equal(refused.data.code, 'NO_COLLECTION_FOLLOW_UP');
      const shown = (await detail(invoice)).collectionFollowUp;
      assert.deepEqual([shown.closed, shown.capabilities.canClose, shown.collectible], [false, false, false]);
    }
    assert.equal(
      await db.invoiceCollectionClosure.count({
        where: { invoiceId: { in: [draft.id, paid.id, voided.id, written.id] } },
      }),
      0,
    );
  });

  await t.test('the balance stays in receivables, the dashboard, client balances and the client hub', async () => {
    const client = await newClient({ name: `Follow-up report client ${suffix}` });
    const invoice = await issued(client, { dueAt: new Date(Date.now() - 40 * 86400000).toISOString() });
    await pay(invoice, 1000);
    const snapshot = async () => {
      const [reports, dashboard, aged, balances] = await Promise.all([
        ok('GET', '/reports'),
        ok('GET', '/dashboard'),
        ok('GET', '/reports/aged-receivables'),
        ok('GET', '/reports/client-balances'),
      ]);
      return {
        outstanding: reports.totals.outstandingCents,
        aging: reports.invoiceAging,
        badDebt: reports.totals.badDebtCents,
        revenue: reports.totals.revenueCents,
        dashboard: dashboard.stats.outstandingCents,
        aged: aged.rows.find((row) => row.id === invoice.id),
        balance: balances.rows.find((row) => row.clientId === client.id),
      };
    };
    const before = await snapshot();
    assert.ok(before.aged, 'The late invoice is in aged receivables');
    assert.equal(before.balance.balanceCents, invoice.totalCents - 1000);
    await close(invoice, 'Disputed; handled by the owner');
    assert.deepEqual(await snapshot(), before, 'Closing follow-up changes no report');
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    const token = new URLSearchParams(new URL(link.url).hash.slice(1)).get('token');
    const portal = await ok('GET', '/portal', undefined, null, { 'x-portal-token': token });
    const shown = portal.invoices.find((row) => row.id === invoice.id);
    assert.ok(shown, 'The client still sees the invoice they owe');
    assert.equal(JSON.stringify(portal).includes('Disputed; handled'), false, 'The internal reason stays internal');
    const options = await ok('GET', '/invoice-deliveries/options?method=EMAIL');
    assert.ok(
      options.groups.flatMap((group) => group.items).some((row) => row.id === invoice.id),
      'Staff can still send the invoice by hand',
    );
  });

  await t.test('closing cancels unsent payment reminders; reopening schedules only those still to come', async () => {
    const client = await newClient(),
      invoice = await issued(client, { dueAt: at(2, '10:00').toISOString() });
    assert.deepEqual(await slots(invoice), [
      [1, 'SCHEDULED', null],
      [2, 'SCHEDULED', null],
    ]);
    await close(invoice, 'Agreed to wait for the insurer');
    assert.deepEqual(await slots(invoice), [
      [1, 'CANCELED', 'FOLLOW_UP_CLOSED'],
      [2, 'CANCELED', 'FOLLOW_UP_CLOSED'],
    ]);
    const reasons = (await ok('GET', `/invoices/${invoice.id}/reminders`)).reasons;
    assert.ok(reasons.includes('FOLLOW_UP_CLOSED'), 'The reminder panel says why');
    // Reopened three days later (in process, at a chosen time): the due-date reminder passed while closed and is not sent late.
    const later = at(3, '12:00');
    await db.serial((tx) => followUps.reopenCollectionFollowUp(tx, actor(users.admin), invoice.id, {}, later));
    assert.deepEqual(await slots(invoice), [
      [1, 'SKIPPED', 'PAST_CONFIGURATION'],
      [2, 'SCHEDULED', null],
    ]);
    // Staff may still send the invoice by hand while follow-up is closed; a re-send keeps the episode, so reminders stay stopped.
    const other = await issued(client, { dueAt: at(4, '10:00').toISOString() });
    await close(other);
    const firstEpisode = (await ok('GET', `/invoices/${other.id}/reminders`)).episode.id;
    const preview = await ok('POST', '/invoice-deliveries/preview', { method: 'EMAIL', invoiceIds: [other.id] });
    assert.equal(preview.items[0].outcome, 'EMAIL', 'Closing follow-up does not block a manual send');
    await ok('POST', '/invoice-deliveries', {
      method: 'EMAIL',
      invoiceIds: [other.id],
      previewToken: preview.previewToken,
      idempotencyKey: key(),
    });
    const current = await ok('GET', `/invoices/${other.id}/reminders`);
    assert.equal(current.episode.id, firstEpisode);
    assert.deepEqual(
      current.occurrences.map((row) => [row.state, row.reason]),
      [
        ['CANCELED', 'FOLLOW_UP_CLOSED'],
        ['CANCELED', 'FOLLOW_UP_CLOSED'],
      ],
      'Reminders stay stopped after a manual send',
    );
  });

  await t.test('genuine payments are recorded while follow-up is closed', async () => {
    const client = await newClient(),
      invoice = await issued(client, { dueAt: at(2, '10:00').toISOString() });
    await close(invoice, 'Payment plan: two parts');
    await pay(invoice, 4000);
    let shown = await detail(invoice);
    assert.deepEqual(
      [shown.status, shown.paidCents, shown.collectionFollowUp.closed, shown.collectionFollowUp.collectible],
      ['PARTIALLY_PAID', 4000, true, true],
    );
    assert.ok(
      (await slots(invoice)).every(([, state, reason]) => state === 'CANCELED' && reason === 'FOLLOW_UP_CLOSED'),
      'Reminders stay stopped after a part payment',
    );
    await pay(invoice, invoice.totalCents - 4000);
    shown = await detail(invoice);
    assert.deepEqual(
      [shown.status, shown.paidCents, shown.collectionFollowUp.closed, shown.collectionFollowUp.collectible],
      ['PAID', invoice.totalCents, true, false],
    );
    assert.equal(shown.collectionFollowUp.capabilities.canClose, false);
    assert.equal(await db.payment.count({ where: { invoiceId: invoice.id } }), 2);
    assert.equal(shown.badDebtCents ?? null, null, 'Nothing was written off');
    const reopened = await reopen(invoice);
    assert.deepEqual(
      [reopened.closed, reopened.collectible],
      [false, false],
      'The closure can still be ended on record',
    );
  });

  await t.test(
    'due-date automation messages are skipped while follow-up is closed, also when closed after the rule ran',
    async () => {
      const rule = await ok('POST', '/automations', {
        title: 'Payment due today',
        entity: 'INVOICE',
        event: 'DUE',
        timing: 'MORNING',
        conditions: [],
        action: {
          type: 'NOTIFY',
          subject: 'Your invoice is due today',
          message: 'A friendly note that your invoice is due today.',
        },
      });
      const client = await newClient();
      const quiet = await issued(client, { dueAt: at(1, '10:00').toISOString() }),
        late = await issued(client, { dueAt: at(1, '10:00').toISOString() }),
        resumed = await issued(client, { dueAt: at(2, '10:00').toISOString() });
      await close(quiet, 'Disputed');
      await close(resumed, 'Waiting for the insurer');
      await reopen(resumed);
      await automations.sweepOnce(at(1, '08:01'));
      const runs = await db.automationRun.findMany({ where: { ruleId: rule.id } });
      const runFor = (invoice) => runs.find((run) => run.entityId === invoice.id);
      assert.deepEqual(
        [runFor(quiet).outcome, runFor(quiet).detail, runFor(quiet).outboxEventId],
        ['SKIPPED', 'FOLLOW_UP_CLOSED', null],
      );
      assert.equal(runFor(late).outcome, 'DONE');
      assert.ok(runFor(late).outboxEventId);
      // Closed after the message was queued: it is cancelled when the worker reaches it.
      await close(late, 'Client called; disputes the amount');
      const count = delivered.length;
      assert.equal(await worker.runOnce(at(1, '08:02'), runFor(late).outboxEventId), true);
      const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: runFor(late).outboxEventId } });
      assert.deepEqual([event.status, event.lastError], ['CANCELED', 'FOLLOW_UP_CLOSED']);
      assert.equal(delivered.length, count, 'Nothing was sent');
      // Reopened before its due morning: the message goes out as usual.
      await automations.sweepOnce(at(2, '08:01'));
      const sent = await db.automationRun.findFirstOrThrow({ where: { ruleId: rule.id, entityId: resumed.id } });
      assert.equal(sent.outcome, 'DONE');
      assert.equal(await worker.runOnce(at(2, '08:02'), sent.outboxEventId), true);
      assert.equal(delivered.at(-1).subject, 'Your invoice is due today');
      assert.equal(
        (await db.outboxEvent.findUniqueOrThrow({ where: { id: sent.outboxEventId } })).status,
        'DELIVERED_LOCAL',
      );
    },
  );

  await t.test('closures stay inside the company and the database refuses invalid ones', async () => {
    const client = await newClient(),
      invoice = await issued(client),
      paid = await issued(client);
    await pay(paid, paid.totalCents);
    await assert.rejects(
      db.invoiceCollectionClosure.create({
        data: { companyId: foreignCompany.id, invoiceId: invoice.id, reason: 'Theirs', closedById: users.outsider.id },
      }),
      /InvoiceCollectionClosure_scope/,
    );
    await assert.rejects(
      db.invoiceCollectionClosure.create({
        data: { companyId: company.id, invoiceId: paid.id, reason: 'Paid', closedById: users.admin.id },
      }),
      /InvoiceCollectionClosure_invoice/,
    );
    await close(invoice);
    await assert.rejects(
      db.invoiceCollectionClosure.create({
        data: { companyId: company.id, invoiceId: invoice.id, reason: 'Twice', closedById: users.admin.id },
      }),
      /one_open_key|Unique constraint/,
    );
    const open = await db.invoiceCollectionClosure.findFirstOrThrow({
      where: { invoiceId: invoice.id, reopenedAt: null },
    });
    await assert.rejects(
      db.invoiceCollectionClosure.update({ where: { id: open.id }, data: { reason: 'Rewritten' } }),
      /InvoiceCollectionClosure/,
    );
    assert.equal((await api('GET', `/invoices/${invoice.id}`, undefined, foreignCookie)).status, 404);
    assert.equal(await db.invoiceCollectionClosure.count({ where: { companyId: foreignCompany.id } }), 0);
  });
});
