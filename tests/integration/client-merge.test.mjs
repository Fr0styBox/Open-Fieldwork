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
const password = `Client-merge-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreign,
  users,
  cookies = {};
const key = () => randomUUID();
async function api(method, path, body, cookie = cookies.admin, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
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
const portalToken = (link) => new URLSearchParams(new URL(link.url).hash.slice(1)).get('token');
const moved = [
  'property',
  'serviceRequest',
  'quote',
  'job',
  'invoice',
  'invoiceJob',
  'deposit',
  'depositApplication',
  'clientPayment',
  'chemicalTreatment',
  'note',
  'attachment',
  'clientContact',
];
const owned = (clientId) =>
  Promise.all(moved.map((model) => db[model].count({ where: { clientId } }))).then((counts) =>
    Object.fromEntries(moved.map((model, index) => [model, counts[index]])),
  );

before(async () => {
  company = await db.company.create({
    data: {
      name: `Client merge verification ${suffix}`,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      chemicalTrackingEnabled: true,
    },
  });
  foreign = await db.company.create({
    data: { name: `Merge isolation ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  users = {
    admin: await user('merge-admin', 'ADMIN'),
    manager: await user('merge-manager', 'OFFICE'),
    lead: await user('merge-lead', 'OFFICE'),
    offMenu: await user('merge-off-menu', 'OFFICE'),
    field: await user('merge-field', 'FIELD'),
    outsider: await user('merge-outsider', 'ADMIN', foreign.id),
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
    if (server.exitCode !== null) throw new Error(`Client merge API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Client merge API readiness failed: ${logs}`);
  for (const [name, value] of Object.entries(users)) cookies[name] = await login(value);
  // Manager (default) deletes clients; Crew lead edits but cannot delete; the off-menu manager has no client list.
  await ok('PUT', `/users/${users.lead.id}/permissions`, { preset: 'CREW_LEAD' });
  const presets = (await ok('GET', `/users/${users.offMenu.id}/permissions`)).presets;
  await ok('PUT', `/users/${users.offMenu.id}/permissions`, {
    permissions: { ...presets.MANAGER, menu: { ...presets.MANAGER.menu, clients: false } },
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

// Docs/features/client-merge.md.
test('clients: merging a duplicate client', async (t) => {
  const tag = async (name) => ok('POST', '/tags', { name: `${name} ${suffix}` });
  const [gold, weekly, legacy] = [await tag('Gold'), await tag('Weekly'), await tag('Legacy')];
  const field = async (name) =>
    ok('POST', '/custom-fields', { target: 'CLIENT', name: `${name} ${suffix}`, valueType: 'TEXT' });
  const [gate, pets] = [await field('Gate'), await field('Pets')];
  const primary = await ok('POST', '/clients', {
    name: `Asha Rao ${suffix}`,
    email: `asha-${suffix}@example.invalid`,
    notes: 'Gate code 4417',
    tagIds: [gold.id, weekly.id],
  });
  const secondary = await ok('POST', '/clients', {
    name: `A. Rao ${suffix}`,
    email: `a-rao-${suffix}@example.invalid`,
    phone: '555 0100',
    billingAddress: '1 Example Road',
    notes: 'Prefers mornings',
    tagIds: [weekly.id, legacy.id],
  });
  const bystander = await ok('POST', '/clients', { name: `Bystander ${suffix}` });
  const foreignClient = await db.client.create({ data: { companyId: foreign.id, name: `Foreign ${suffix}` } });
  await ok('PUT', '/custom-fields/values', {
    entityType: 'CLIENT',
    entityId: primary.id,
    values: { [gate.id]: '1111' },
  });
  await ok('PUT', '/custom-fields/values', {
    entityType: 'CLIENT',
    entityId: secondary.id,
    values: { [gate.id]: '2222', [pets.id]: 'Dog' },
  });
  // The secondary client's work: a property, a request, an approved quote with a deposit, its job, the job's invoice (deposit
  // applied, partly paid), a chemical treatment, notes (one deleted), a file, a contact, client hub links and a sent message.
  const home = await ok('POST', `/clients/${secondary.id}/properties`, {
    name: 'Home',
    address: '1 Example Road',
    city: 'Chennai',
  });
  const request = await ok('POST', '/requests', { clientId: secondary.id, propertyId: home.id, title: 'Hedge survey' });
  const quote = await ok('POST', '/quotes', {
    clientId: secondary.id,
    propertyId: home.id,
    title: `Hedges ${suffix}`,
    lineItems: [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 30000 }],
    deposit: { kind: 'FIXED', value: 10000 },
  });
  await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
  await ok('POST', `/quotes/${quote.id}/transition`, { action: 'approve' });
  const accepted = await ok('POST', '/quotes', {
    clientId: secondary.id,
    propertyId: home.id,
    title: `Lawn ${suffix}`,
    lineItems: [{ name: 'Lawn care', quantity: 1, unitPriceCents: 8000 }],
  });
  await ok('POST', `/quotes/${accepted.id}/transition`, { action: 'send' });
  await ok('POST', `/quotes/${accepted.id}/transition`, { action: 'approve' });
  const deposit = await ok('POST', `/quotes/${quote.id}/deposits`, {
    amountCents: 10000,
    method: 'BANK_TRANSFER',
    idempotencyKey: key(),
  });
  const job = await ok('POST', `/quotes/${quote.id}/convert`);
  const draft = await ok('POST', `/jobs/${job.id}/invoice`, {});
  const invoice = await ok('POST', `/invoices/${draft.id}/issue`, {});
  const paymentKey = key();
  await ok('POST', `/clients/${secondary.id}/payments`, {
    method: 'CASH',
    idempotencyKey: paymentKey,
    allocations: [{ invoiceId: invoice.id, amountCents: 5000 }],
  });
  const payment = await db.clientPayment.findFirstOrThrow({
    where: { companyId: company.id, idempotencyKey: paymentKey },
  });
  const chemical = await ok('POST', '/chemicals', { name: `Neem oil ${suffix}` });
  const treatment = await ok('POST', '/chemical-treatments', {
    clientId: secondary.id,
    propertyId: home.id,
    jobId: job.id,
    appliedOn: '2026-10-18',
    items: [{ chemicalId: chemical.id }],
  });
  const note = await ok('POST', '/notes', { entityType: 'CLIENT', entityId: secondary.id, body: 'The gate is blue' });
  const removed = await ok('POST', '/notes', { entityType: 'CLIENT', entityId: secondary.id, body: 'Old directions' });
  await ok('DELETE', `/notes/${removed.id}`);
  const file = await db.attachment.create({
    data: {
      companyId: company.id,
      clientId: secondary.id,
      uploadedById: users.admin.id,
      fileName: 'site-plan.pdf',
      contentType: 'application/pdf',
      size: 1200,
      objectKey: `merge/${suffix}/site-plan.pdf`,
      status: 'READY',
    },
  });
  const contact = await ok('POST', `/clients/${secondary.id}/contacts`, {
    name: 'Site lead',
    email: `site-${suffix}@example.invalid`,
  });
  const link = await ok('POST', `/clients/${secondary.id}/portal-access`, {});
  await ok('POST', `/clients/${secondary.id}/portal-login-email`, {});
  const primaryLink = await ok('POST', `/clients/${primary.id}/portal-access`, {});
  assert.equal((await api('GET', '/portal', undefined, null, { 'x-portal-token': portalToken(link) })).status, 200);
  const messages = await db.outboxEvent.findMany({
    where: { companyId: company.id, payload: { path: ['clientId'], equals: secondary.id } },
    select: { id: true },
  });
  const links = await db.portalAccess.count({
    where: { clientId: secondary.id, revokedAt: null, expiresAt: { gt: new Date() } },
  });
  assert.ok(messages.length >= 1 && links >= 1);
  const billingBefore = await ok('GET', `/clients/${secondary.id}/billing`);
  const invoiceBefore = await ok('GET', `/invoices/${invoice.id}`);
  const ownedBefore = await owned(secondary.id);

  await t.test('only users who delete clients and have the client list merge, within their company', async () => {
    const preview = `/clients/${primary.id}/merge-preview?secondaryClientId=${secondary.id}`,
      merge = `/clients/${primary.id}/merge`;
    for (const [cookie, status] of [
      [cookies.lead, 403],
      [cookies.field, 403],
      [cookies.offMenu, 403],
      [null, 401],
      [cookies.outsider, 404],
    ]) {
      assert.equal((await api('GET', preview, undefined, cookie)).status, status, `preview ${status}`);
      assert.equal(
        (await api('POST', merge, { secondaryClientId: secondary.id }, cookie)).status,
        status,
        `merge ${status}`,
      );
    }
    assert.equal(
      (await api('POST', merge, { secondaryClientId: secondary.id }, cookies.offMenu)).data.message,
      'Show clients on the menu permission required',
    );
    assert.equal((await api('POST', merge, { secondaryClientId: primary.id })).status, 400, 'two different clients');
    assert.equal((await api('POST', merge, {})).status, 400);
    assert.equal(
      (await api('POST', merge, { secondaryClientId: secondary.id, keep: 'both' })).status,
      400,
      'nothing else is accepted',
    );
    assert.equal(
      (await api('POST', merge, { secondaryClientId: foreignClient.id })).status,
      404,
      "another company's client",
    );
    assert.equal(
      (await api('GET', `/clients/${foreignClient.id}/merge-preview?secondaryClientId=${secondary.id}`)).status,
      404,
    );
    // Another company's administrator learns nothing, even from a missing query or body (the client is looked up first).
    assert.deepEqual(
      [
        (await api('GET', `/clients/${primary.id}/merge-preview`, undefined, cookies.outsider)).status,
        (await api('POST', merge, {}, cookies.outsider)).status,
      ],
      [404, 404],
    );
    assert.deepEqual(await owned(secondary.id), ownedBefore, 'nothing moved');
  });

  await t.test('the preview lists what moves, what fills and what stops', async () => {
    const preview = await ok(
      'GET',
      `/clients/${primary.id}/merge-preview?secondaryClientId=${secondary.id}`,
      undefined,
      cookies.manager,
    );
    assert.deepEqual([preview.primary.id, preview.secondary.id], [primary.id, secondary.id]);
    assert.deepEqual(preview.moves, {
      properties: 1,
      requests: 1,
      quotes: 2,
      jobs: 1,
      invoices: 1,
      payments: 1,
      deposits: 1,
      initialBalances: 0,
      chemicalTreatments: 1,
      notes: 1,
      files: 1,
      contacts: 1,
      tags: 2,
      customFields: 2,
      messages: messages.length,
      tasks: 0,
    });
    assert.deepEqual(preview.fills, ['phone', 'billingAddress'], 'the primary keeps its email and notes');
    assert.deepEqual(preview.keepsAsContact, { email: secondary.email, phone: null });
    assert.deepEqual([preview.keepsNotesAsNote, preview.portalLinksStopped], [true, links]);
    const swapped = await ok('GET', `/clients/${secondary.id}/merge-preview?secondaryClientId=${primary.id}`);
    assert.deepEqual(
      [swapped.primary.id, swapped.moves.tags, swapped.fills],
      [secondary.id, 2, []],
      'either client can be the primary',
    );
  });

  await t.test(
    'the merge moves everything to the primary, combines and fills, stops the old links and deletes the secondary',
    async () => {
      const result = await ok(
        'POST',
        `/clients/${primary.id}/merge`,
        { secondaryClientId: secondary.id },
        cookies.manager,
      );
      assert.deepEqual(
        [result.id, result.mergedClientId, result.filled],
        [primary.id, secondary.id, ['phone', 'billingAddress']],
      );
      assert.equal((await api('GET', `/clients/${secondary.id}`)).status, 404, 'the secondary is deleted');
      assert.equal(
        (await api('POST', `/clients/${primary.id}/merge`, { secondaryClientId: secondary.id })).status,
        404,
        'a merged client cannot be merged again',
      );
      const after = await owned(primary.id);
      assert.deepEqual(await owned(secondary.id), Object.fromEntries(moved.map((model) => [model, 0])));
      for (const model of moved) assert.ok(after[model] >= ownedBefore[model], `${model} moved`);
      const rows = {
        property: home.id,
        serviceRequest: request.id,
        quote: quote.id,
        job: job.id,
        invoice: invoice.id,
        deposit: deposit.id,
        chemicalTreatment: treatment.id,
        note: note.id,
        attachment: file.id,
        clientContact: contact.id,
      };
      for (const [model, id] of Object.entries(rows))
        assert.equal((await db[model].findUniqueOrThrow({ where: { id } })).clientId, primary.id, `${model} ${id}`);
      assert.equal(
        (await db.note.findUniqueOrThrow({ where: { id: removed.id } })).clientId,
        primary.id,
        'deleted notes move too and stay deleted',
      );
      assert.equal((await db.clientPayment.findUniqueOrThrow({ where: { id: payment.id } })).clientId, primary.id);
      // Work keeps its property, the accepted quote keeps its acceptance, and money is unchanged.
      const movedQuote = await ok('GET', `/quotes/${quote.id}`);
      assert.deepEqual(
        [movedQuote.clientId, movedQuote.status, movedQuote.propertyId],
        [primary.id, 'CONVERTED', home.id],
      );
      const movedAccepted = await ok('GET', `/quotes/${accepted.id}`);
      assert.deepEqual(
        [movedAccepted.clientId, movedAccepted.status, movedAccepted.totalCents],
        [primary.id, 'APPROVED', accepted.totalCents],
      );
      assert.equal(
        await db.quoteVersion.count({ where: { quoteId: { in: [quote.id, accepted.id] }, supersededAt: null } }),
        2,
        'acceptances stand',
      );
      const movedInvoice = await ok('GET', `/invoices/${invoice.id}`);
      assert.deepEqual(
        [
          movedInvoice.clientId,
          movedInvoice.status,
          movedInvoice.totalCents,
          movedInvoice.paidCents,
          movedInvoice.depositCents,
        ],
        [
          primary.id,
          invoiceBefore.status,
          invoiceBefore.totalCents,
          invoiceBefore.paidCents,
          invoiceBefore.depositCents,
        ],
      );
      assert.equal((await ok('GET', `/jobs/${job.id}`)).propertyId, home.id);
      const billing = await ok('GET', `/clients/${primary.id}/billing`);
      assert.deepEqual(
        [billing.outstandingCents, billing.creditCents, billing.balanceCents],
        [billingBefore.outstandingCents, billingBefore.creditCents, billingBefore.balanceCents],
        'the primary had no balance of its own',
      );
      // Combined: tags and custom fields (the primary's value wins); filled: its empty phone and billing address.
      assert.deepEqual(
        (await db.clientTag.findMany({ where: { clientId: primary.id }, select: { tagId: true } }))
          .map((row) => row.tagId)
          .sort(),
        [gold.id, weekly.id, legacy.id].sort(),
      );
      const values = Object.fromEntries(
        (await db.customFieldValue.findMany({ where: { entityType: 'CLIENT', entityId: primary.id } })).map((row) => [
          row.fieldId,
          row.value,
        ]),
      );
      assert.deepEqual(values, { [gate.id]: '1111', [pets.id]: 'Dog' });
      assert.equal(await db.customFieldValue.count({ where: { entityType: 'CLIENT', entityId: secondary.id } }), 0);
      const stored = await db.client.findUniqueOrThrow({ where: { id: primary.id }, include: { contacts: true } });
      assert.deepEqual(
        [stored.email, stored.phone, stored.billingAddress, stored.notes],
        [primary.email, '555 0100', '1 Example Road', 'Gate code 4417'],
      );
      const kept = stored.contacts.find((row) => row.role === 'Merged contact details');
      assert.deepEqual(
        [kept?.name, kept?.email, kept?.phone],
        [secondary.name, secondary.email, null],
        "the secondary's different email is kept as a contact",
      );
      const keptNotes = await db.note.findFirstOrThrow({
        where: { clientId: primary.id, body: { startsWith: `Internal notes of ${secondary.name}` } },
      });
      assert.match(keptNotes.body, /Prefers mornings$/);
      // Client hub: the secondary's links stop; the primary's keep working. Sent messages follow the client.
      assert.equal((await api('GET', '/portal', undefined, null, { 'x-portal-token': portalToken(link) })).status, 401);
      assert.equal(
        (await api('GET', '/portal', undefined, null, { 'x-portal-token': portalToken(primaryLink) })).status,
        200,
      );
      assert.equal(await db.portalAccess.count({ where: { clientId: primary.id, revokedAt: { not: null } } }), links);
      assert.equal(
        await db.outboxEvent.count({
          where: { id: { in: messages.map((row) => row.id) }, payload: { path: ['clientId'], equals: primary.id } },
        }),
        messages.length,
      );
      // History: the merge on the primary, and the secondary in the delete log as merged.
      const merged = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, entityId: primary.id, action: 'client.merged' },
      });
      assert.deepEqual(
        [
          merged.metadata.secondaryClientId,
          merged.metadata.secondaryName,
          merged.metadata.moved.quotes,
          merged.metadata.keptNotesAsNote,
          merged.metadata.portalLinksStopped,
        ],
        [secondary.id, secondary.name, 2, true, links],
      );
      const deleted = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, entityId: secondary.id, action: 'client.deleted' },
      });
      assert.deepEqual([deleted.metadata.mergedInto, deleted.actorId], [primary.id, users.manager.id]);
      // The primary's work history lists the moved work; the bystander is untouched.
      const detail = await ok('GET', `/clients/${primary.id}`);
      assert.deepEqual(
        [
          detail.properties.map((row) => row.id),
          detail.quotes.map((row) => row.id).sort(),
          detail.jobs.map((row) => row.id),
          detail.invoices.map((row) => row.id),
        ],
        [[home.id], [quote.id, accepted.id].sort(), [job.id], [invoice.id]],
      );
      assert.equal((await ok('GET', `/clients/${bystander.id}`)).name, bystander.name);
    },
  );

  await t.test('merged records stay protected: a later move to another client is refused', async () => {
    await assert.rejects(
      db.note.update({ where: { id: note.id }, data: { clientId: bystander.id } }),
      /Note_owner_fixed/,
    );
    await assert.rejects(
      db.$executeRaw`UPDATE "Quote" SET "clientId" = ${bystander.id} WHERE id = ${accepted.id}`,
      /Quote_acceptance_locked_check/,
    );
    await assert.rejects(
      db.$executeRaw`UPDATE "Quote" SET "clientId" = ${bystander.id} WHERE id = ${quote.id}`,
      /Deposit_quote_scope_fkey/,
    );
  });
});
