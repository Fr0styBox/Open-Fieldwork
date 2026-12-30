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
const password = `Record-notes-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users,
  cookies = {},
  client,
  request,
  quote,
  job,
  invoice,
  foreignClient;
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
const lines = [{ name: `Hedge trim ${suffix}`, quantity: 1, unitPriceCents: 9000 }];
const list = (entityType, entityId, cookie) =>
  ok('GET', `/notes?entityType=${entityType}&entityId=${entityId}`, undefined, cookie);
const add = (entityType, entityId, body, extra = {}, cookie) =>
  ok('POST', '/notes', { entityType, entityId, body, ...extra }, cookie);

before(async () => {
  company = await db.company.create({
    data: { name: `Notes verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({
    data: { name: `Other company ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  users = {
    admin: await user('rn-admin', 'ADMIN'),
    office: await user('rn-office', 'OFFICE'),
    viewer: await user('rn-viewer', 'OFFICE'),
    field: await user('rn-field', 'FIELD'),
    foreign: await user('rn-foreign', 'ADMIN', other.id),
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
    if (server.exitCode !== null) throw new Error(`Notes API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Notes API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { preset: 'VIEWER' });
  client = await ok('POST', '/clients', {
    name: `Notes client ${suffix}`,
    email: `rn-client-${suffix}@example.invalid`,
  });
  request = await ok('POST', '/requests', { clientId: client.id, title: `Hedges ${suffix}` });
  quote = await ok('POST', `/requests/${request.id}/convert`, { target: 'quote' });
  await ok('PATCH', `/quotes/${quote.id}`, { clientId: client.id, title: quote.title, lineItems: lines });
  await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
  await ok('POST', `/quotes/${quote.id}/transition`, { action: 'approve' });
  job = await ok('POST', `/quotes/${quote.id}/convert`, {});
  invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
  foreignClient = await db.client.create({ data: { companyId: other.id, name: `Foreign ${suffix}` } });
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

// Docs/features/notes.md.
test('internal notes on every record, linked downstream', async (t) => {
  await t.test('notes on the client, request, quote, job and invoice name their author, newest first', async () => {
    const clientNote = await add('CLIENT', client.id, '  Prefers morning visits  ', {}, cookies.office);
    assert.deepEqual(
      [clientNote.body, clientNote.linked, clientNote.author, clientNote.pinnedAt, clientNote.editedAt],
      ['Prefers morning visits', true, 'rn-office', null, null],
    );
    await add('CLIENT', client.id, 'Private: slow payer', { linked: false });
    await add('REQUEST', request.id, 'Dog in the back yard');
    await add('QUOTE', quote.id, 'Agreed 10% off next season');
    await add('JOB', job.id, 'Bring the long ladder');
    await add('INVOICE', invoice.id, 'Pays by bank transfer on Fridays');
    const own = await list('CLIENT', client.id);
    assert.deepEqual(
      own.notes.map((note) => note.body),
      ['Private: slow payer', 'Prefers morning visits'],
    );
    assert.deepEqual(own.linked, [], 'nothing comes before a client');
    const stored = await db.note.findFirstOrThrow({ where: { companyId: company.id, quoteId: quote.id } });
    assert.deepEqual(
      [stored.clientId, stored.jobId, stored.authorId, stored.linked],
      [null, null, users.admin.id, true],
    );
  });

  await t.test('linked notes show on the records that follow: request, quote, job and invoice', async () => {
    const sources = (notes) => notes.map((note) => [note.body, note.source.kind]);
    assert.deepEqual(
      sources((await list('REQUEST', request.id)).linked),
      [['Prefers morning visits', 'CLIENT']],
      'an unlinked client note stays on the client',
    );
    assert.deepEqual(sources((await list('QUOTE', quote.id)).linked).sort(), [
      ['Dog in the back yard', 'REQUEST'],
      ['Prefers morning visits', 'CLIENT'],
    ]);
    const onJob = await list('JOB', job.id);
    assert.deepEqual(
      onJob.notes.map((note) => note.body),
      ['Bring the long ladder'],
      "the job's own notes",
    );
    assert.deepEqual(sources(onJob.linked).sort(), [
      ['Agreed 10% off next season', 'QUOTE'],
      ['Dog in the back yard', 'REQUEST'],
      ['Prefers morning visits', 'CLIENT'],
    ]);
    const onInvoice = await list('INVOICE', invoice.id);
    assert.deepEqual(sources(onInvoice.linked).sort(), [
      ['Agreed 10% off next season', 'QUOTE'],
      ['Bring the long ladder', 'JOB'],
      ['Dog in the back yard', 'REQUEST'],
      ['Prefers morning visits', 'CLIENT'],
    ]);
    const quoteSource = onInvoice.linked.find((note) => note.source.kind === 'QUOTE').source;
    assert.deepEqual([quoteSource.id, quoteSource.number], [quote.id, quote.number]);
    const job2 = await ok('GET', `/jobs/${job.id}`);
    assert.deepEqual(
      job2.notes.map((note) => note.body),
      ['Bring the long ladder'],
      'the job page keeps its own notes list',
    );
  });

  await t.test(
    'editing records when and by whom; unlinking hides a note downstream; pinning is for client notes',
    async () => {
      const quoteNote = (await list('QUOTE', quote.id)).notes[0];
      const edited = await ok(
        'PATCH',
        `/notes/${quoteNote.id}`,
        { body: 'Agreed 15% off next season' },
        cookies.office,
      );
      assert.deepEqual(
        [edited.body, edited.editedBy, !!edited.editedAt, edited.author],
        ['Agreed 15% off next season', 'rn-office', true, 'rn-admin'],
      );
      const same = await ok('PATCH', `/notes/${quoteNote.id}`, { linked: false });
      assert.equal(same.editedAt, edited.editedAt, 'unlinking is not an edit of the text');
      assert.equal(
        (await list('INVOICE', invoice.id)).linked.some((note) => note.id === quoteNote.id),
        false,
      );
      await ok('PATCH', `/notes/${quoteNote.id}`, { linked: true });
      assert.equal(
        (await list('INVOICE', invoice.id)).linked.some((note) => note.id === quoteNote.id),
        true,
      );
      const [, older] = (await list('CLIENT', client.id)).notes;
      const pinned = await ok('PATCH', `/notes/${older.id}`, { pinned: true });
      assert.ok(pinned.pinnedAt);
      assert.equal((await list('CLIENT', client.id)).notes[0].id, older.id, 'pinned notes come first');
      const refused = await api('PATCH', `/notes/${quoteNote.id}`, { pinned: true });
      assert.deepEqual([refused.status, refused.data.message], [400, 'Only client notes can be pinned']);
      assert.equal((await api('PATCH', `/notes/${quoteNote.id}`, {})).status, 400);
      assert.equal((await api('PATCH', `/notes/${quoteNote.id}`, { body: '   ' })).status, 400);
      const audit = await db.auditLog.findMany({
        where: { companyId: company.id, entityId: quoteNote.id },
        orderBy: { createdAt: 'asc' },
      });
      assert.deepEqual(
        audit.map((row) => row.action),
        ['note.created', 'note.updated', 'note.updated', 'note.updated'],
      );
    },
  );

  await t.test('deleting hides the note everywhere and keeps it for the record', async () => {
    const jobNote = (await list('JOB', job.id)).notes[0];
    assert.deepEqual(await ok('DELETE', `/notes/${jobNote.id}`), { id: jobNote.id, deleted: true });
    assert.deepEqual((await list('JOB', job.id)).notes, []);
    assert.equal(
      (await list('INVOICE', invoice.id)).linked.some((note) => note.id === jobNote.id),
      false,
    );
    assert.equal((await ok('GET', `/jobs/${job.id}`)).notes.length, 0, 'gone from the job page too');
    const kept = await db.note.findUniqueOrThrow({ where: { id: jobNote.id } });
    assert.deepEqual([kept.body, kept.deletedById, !!kept.deletedAt], ['Bring the long ladder', users.admin.id, true]);
    assert.equal((await api('DELETE', `/notes/${jobNote.id}`)).status, 409);
    assert.equal((await api('PATCH', `/notes/${jobNote.id}`, { body: 'Back' })).status, 404);
  });

  await t.test('who may read and write notes', async () => {
    assert.equal((await list('QUOTE', quote.id, cookies.viewer)).notes.length, 1, 'viewing a record shows its notes');
    assert.equal(
      (await api('POST', '/notes', { entityType: 'QUOTE', entityId: quote.id, body: 'Hi' }, cookies.viewer)).status,
      403,
      'writing needs editing',
    );
    const clientNote = (await list('CLIENT', client.id)).notes[0];
    assert.equal((await api('PATCH', `/notes/${clientNote.id}`, { body: 'Changed' }, cookies.viewer)).status, 403);
    assert.equal((await api('DELETE', `/notes/${clientNote.id}`, undefined, cookies.viewer)).status, 403);
    assert.equal(
      (await api('GET', `/notes?entityType=CLIENT&entityId=${client.id}`, undefined, cookies.field)).status,
      403,
      'field users keep their job notes route',
    );
    assert.equal(
      (await api('GET', `/notes?entityType=CLIENT&entityId=${client.id}`, undefined, cookies.foreign)).status,
      404,
    );
    assert.equal(
      (await api('POST', '/notes', { entityType: 'CLIENT', entityId: foreignClient.id, body: 'Hi' })).status,
      404,
    );
    assert.equal((await api('PATCH', `/notes/${clientNote.id}`, { body: 'Hi' }, cookies.foreign)).status, 404);
    assert.equal((await api('GET', '/notes?entityType=TASK&entityId=x')).status, 400);
    assert.equal(
      (await api('POST', '/notes', { entityType: 'CLIENT', entityId: client.id, body: 'x'.repeat(10001) })).status,
      400,
    );
  });

  await t.test("a client's notes go with the client when it is deleted", async () => {
    const lone = await ok('POST', '/clients', { name: `Lone notes client ${suffix}` });
    await add('CLIENT', lone.id, 'Met at the fair');
    const impact = await ok('GET', `/clients/${lone.id}/deletion`);
    assert.deepEqual([impact.deletable, impact.removes.notes], [true, 1]);
    await ok('DELETE', `/clients/${lone.id}`, { confirm: true });
    assert.equal(await db.note.count({ where: { clientId: lone.id } }), 0);
  });

  // notes levels and "Show on menu": docs/features/notes.md and docs/features/permissions.md.
  await t.test(
    'notes levels: jobs and visits only, view all, view and edit all, view edit and delete all; authors; settings and the menu',
    async () => {
      const manager = (await ok('GET', `/users/${users.office.id}/permissions`)).presets.MANAGER;
      const viewOnly = {
        ...manager,
        clients: 'VIEW',
        requests: 'VIEW',
        quotes: 'VIEW',
        jobs: 'VIEW',
        invoices: 'VIEW',
        payments: false,
        schedule: 'VIEW_ALL',
      };
      const member = async (name, permissions) => {
        const created = await db.user.create({
          data: {
            name,
            role: 'OFFICE',
            companyId: company.id,
            passwordHash: await hashPassword(password),
            email: `${name}-${suffix}@example.invalid`,
          },
        });
        const saved = await ok('PUT', `/users/${created.id}/permissions`, { permissions });
        return { ...created, saved, cookie: await login(created) };
      };
      const jobsOnly = await member('rn-jobs', { ...manager, notes: 'JOBS' });
      const viewAll = await member('rn-viewall', { ...viewOnly, notes: 'VIEW_ALL' });
      const editAll = await member('rn-editall', { ...viewOnly, notes: 'EDIT_ALL' });
      const deleteAll = await member('rn-deleteall', { ...viewOnly, notes: 'DELETE_ALL' });
      const quoteNote = await add('QUOTE', quote.id, `Levels quote note ${suffix}`, { linked: true });
      const jobNote = await add('JOB', job.id, `Levels job note ${suffix}`);
      const status = async (method, path, body, who) => (await api(method, path, body, who.cookie)).status;

      // Notes on jobs and visits only: job notes, nothing else, not even linked from the quote.
      assert.deepEqual(
        await Promise.all(
          [
            ['QUOTE', quote.id],
            ['CLIENT', client.id],
            ['REQUEST', request.id],
            ['INVOICE', invoice.id],
          ].map(([type, id]) => status('GET', `/notes?entityType=${type}&entityId=${id}`, undefined, jobsOnly)),
        ),
        [403, 403, 403, 403],
      );
      const onJob = await list('JOB', job.id, jobsOnly.cookie);
      assert.deepEqual(
        [onJob.notes.some((note) => note.id === jobNote.id), onJob.linked.some((note) => note.id === quoteNote.id)],
        [true, false],
        'linked quote notes stay hidden',
      );
      assert.equal(
        await status('POST', '/notes', { entityType: 'CLIENT', entityId: client.id, body: 'Hi' }, jobsOnly),
        403,
      );
      const ownJobNote = await add('JOB', job.id, 'Gate code changed', {}, jobsOnly.cookie);
      assert.equal(
        await status('POST', `/jobs/${job.id}/notes`, { body: 'From the job notes route' }, jobsOnly),
        201,
        'editing the job adds notes on it',
      );
      assert.deepEqual(
        [
          await status('PATCH', `/notes/${jobNote.id}`, { body: 'Changed' }, jobsOnly),
          await status('DELETE', `/notes/${jobNote.id}`, undefined, jobsOnly),
        ],
        [403, 403],
        "someone else's job note",
      );
      assert.deepEqual(
        [
          await status('PATCH', `/notes/${ownJobNote.id}`, { body: 'Gate code changed again' }, jobsOnly),
          await status('DELETE', `/notes/${ownJobNote.id}`, undefined, jobsOnly),
        ],
        [200, 200],
        'their own job note',
      );

      // View all notes: every note, no writing on view-only records.
      assert.equal(
        (await list('QUOTE', quote.id, viewAll.cookie)).notes.some((note) => note.id === quoteNote.id),
        true,
      );
      assert.equal(
        (await list('JOB', job.id, viewAll.cookie)).linked.some((note) => note.id === quoteNote.id),
        true,
        'linked notes show',
      );
      assert.deepEqual(
        [
          await status('POST', '/notes', { entityType: 'QUOTE', entityId: quote.id, body: 'Hi' }, viewAll),
          await status('POST', `/jobs/${job.id}/notes`, { body: 'Hi' }, viewAll),
          await status('PATCH', `/notes/${quoteNote.id}`, { body: 'Changed' }, viewAll),
        ],
        [403, 403, 403],
      );

      // View and edit all notes, even on records they only view; deleting someone else's needs the delete level.
      const editorNote = await add('QUOTE', quote.id, `Edit-all note ${suffix}`, {}, editAll.cookie);
      assert.equal(await status('POST', `/jobs/${job.id}/notes`, { body: 'Edit-all on the job' }, editAll), 201);
      assert.equal(
        await status('PATCH', `/notes/${quoteNote.id}`, { body: `Levels quote note ${suffix} (edited)` }, editAll),
        200,
      );
      assert.deepEqual(
        [
          await status('DELETE', `/notes/${quoteNote.id}`, undefined, editAll),
          await status('DELETE', `/notes/${editorNote.id}`, undefined, editAll),
        ],
        [403, 200],
        "their own, not someone else's",
      );

      // View, edit and delete all notes.
      assert.equal(await status('DELETE', `/notes/${jobNote.id}`, undefined, deleteAll), 200);
      assert.equal(
        (await list('JOB', job.id)).notes.some((note) => note.id === jobNote.id),
        false,
      );

      // The settings: saved, shown to the user, defaults when left out, the menu, and refusals.
      assert.deepEqual(
        [jobsOnly.saved.permissions.notes, jobsOnly.saved.preset, viewAll.saved.permissions.menu],
        ['JOBS', 'CUSTOM', { clients: true, requests: true, quotes: true, jobs: true, invoices: true }],
      );
      const me = await ok('GET', '/auth/me', undefined, jobsOnly.cookie);
      assert.deepEqual([me.permissions.notes, me.permissions.menu.invoices], ['JOBS', true]);
      const menuless = await ok('PUT', `/users/${viewAll.id}/permissions`, {
        permissions: {
          ...viewOnly,
          notes: 'VIEW_ALL',
          menu: { clients: true, requests: false, quotes: true, jobs: true, invoices: false },
        },
      });
      assert.deepEqual(
        [menuless.permissions.menu, (await ok('GET', '/auth/me', undefined, viewAll.cookie)).permissions.menu.invoices],
        [{ clients: true, requests: false, quotes: true, jobs: true, invoices: false }, false],
      );
      const { notes: _a, menu: _b, ...legacy } = viewOnly;
      assert.deepEqual(
        (await ok('PUT', `/users/${viewAll.id}/permissions`, { permissions: legacy })).permissions.notes,
        'VIEW_ALL',
        'left out: view all for a view-only set',
      );
      const { notes: _c, menu: _d, ...legacyManager } = manager;
      const defaulted = await ok('PUT', `/users/${viewAll.id}/permissions`, { permissions: legacyManager });
      assert.deepEqual(
        [defaulted.permissions.notes, defaulted.permissions.menu.quotes, defaulted.preset],
        ['DELETE_ALL', true, 'MANAGER'],
        'left out: delete all where records can be edited, every area on the menu',
      );
      assert.equal(
        (await ok('PUT', `/users/${viewAll.id}/permissions`, { preset: 'VIEWER' })).permissions.notes,
        'VIEW_ALL',
        'the Viewer preset views all notes',
      );
      // As their record permissions (migration 062): left out on a mixed set; notes follow the record levels.
      const { notes: _e, menu: _f, ...mixedLegacy } = { ...viewOnly, clients: 'EDIT' };
      const mixed = await member('rn-mixed', mixedLegacy);
      assert.equal(mixed.saved.permissions.notes, 'RECORDS', 'left out on a set that edits some areas only');
      const quoteByAdmin = await add('QUOTE', quote.id, `Mixed check ${suffix}`);
      const clientByAdmin = await add('CLIENT', client.id, `Mixed client note ${suffix}`);
      assert.deepEqual(
        [
          (await list('QUOTE', quote.id, mixed.cookie)).notes.some((note) => note.id === quoteByAdmin.id),
          await status('PATCH', `/notes/${quoteByAdmin.id}`, { body: 'Changed' }, mixed),
          await status('DELETE', `/notes/${quoteByAdmin.id}`, undefined, mixed),
          await status('PATCH', `/notes/${clientByAdmin.id}`, { body: `Mixed client note ${suffix} (edited)` }, mixed),
          await status('DELETE', `/notes/${clientByAdmin.id}`, undefined, mixed),
        ],
        [true, 403, 403, 200, 200],
        'reads every note, changes and deletes notes on records it can edit only',
      );
      for (const permissions of [
        { ...manager, notes: 'ALL' },
        { ...manager, menu: { ...manager.menu, expenses: true } },
        { ...manager, menu: { ...manager.menu, jobs: 'yes' } },
      ])
        assert.equal(
          (await api('PUT', `/users/${viewAll.id}/permissions`, { permissions })).status,
          400,
          JSON.stringify(permissions.notes ?? permissions.menu),
        );
      assert.equal(
        (
          await api(
            'PUT',
            `/users/${viewAll.id}/permissions`,
            { permissions: { ...manager, notes: 'JOBS' } },
            viewAll.cookie,
          )
        ).status,
        403,
        'only administrators change permissions',
      );
    },
  );

  // "Link a note": "check off the places that this note should be linked" (migration 066).
  await t.test(
    'a note shows only on the places it is linked to; places a record has no later step for are refused',
    async () => {
      const chosen = await add('CLIENT', client.id, `Quotes and jobs only ${suffix}`, { linkedTo: ['JOB', 'QUOTE'] });
      assert.deepEqual([chosen.linked, chosen.linkedTo], [true, ['QUOTE', 'JOB']], 'kept in the record order');
      const shows = async (kind) =>
        (
          await list(kind, { REQUEST: request.id, QUOTE: quote.id, JOB: job.id, INVOICE: invoice.id }[kind])
        ).linked.some((note) => note.id === chosen.id);
      assert.deepEqual(await Promise.all(['REQUEST', 'QUOTE', 'JOB', 'INVOICE'].map(shows)), [
        false,
        true,
        true,
        false,
      ]);
      // Editing the places, as from the pencil; the activity record names them.
      const moved = await ok('PATCH', `/notes/${chosen.id}`, { linkedTo: ['INVOICE'] });
      assert.deepEqual([moved.linked, moved.linkedTo], [true, ['INVOICE']]);
      assert.deepEqual(await Promise.all(['REQUEST', 'QUOTE', 'JOB', 'INVOICE'].map(shows)), [
        false,
        false,
        false,
        true,
      ]);
      const audit = await db.auditLog.findFirst({
        where: { entityId: chosen.id, action: 'note.updated' },
        orderBy: { createdAt: 'desc' },
      });
      assert.match(JSON.stringify(audit.metadata.changes), /Shown on quotes and jobs/);
      assert.match(JSON.stringify(audit.metadata.changes), /Shown on invoices/);
      // The quick switch still links to every place or none.
      assert.deepEqual((await ok('PATCH', `/notes/${chosen.id}`, { linked: false })).linkedTo, []);
      assert.deepEqual((await ok('PATCH', `/notes/${chosen.id}`, { linked: true })).linkedTo, [
        'REQUEST',
        'QUOTE',
        'JOB',
        'INVOICE',
      ]);
      assert.deepEqual(
        (await add('JOB', job.id, `Job default ${suffix}`)).linkedTo,
        ['INVOICE'],
        'a job note shows on its invoices by default',
      );
      assert.deepEqual(
        (await add('INVOICE', invoice.id, `Invoice note ${suffix}`)).linkedTo,
        [],
        'nothing comes after an invoice',
      );
      const refused = await Promise.all([
        api('POST', '/notes', { entityType: 'QUOTE', entityId: quote.id, body: 'x', linkedTo: ['REQUEST'] }),
        api('POST', '/notes', { entityType: 'INVOICE', entityId: invoice.id, body: 'x', linkedTo: ['JOB'] }),
        api('POST', '/notes', { entityType: 'CLIENT', entityId: client.id, body: 'x', linkedTo: ['VISIT'] }),
        api('POST', '/notes', {
          entityType: 'CLIENT',
          entityId: client.id,
          body: 'x',
          linked: false,
          linkedTo: ['JOB'],
        }),
        api('PATCH', `/notes/${chosen.id}`, { linkedTo: ['CLIENT'] }),
      ]);
      assert.deepEqual(
        refused.map((result) => result.status),
        [400, 400, 400, 400, 400],
      );
      assert.match(JSON.stringify(refused[0].data), /A quote note can show on jobs and invoices only/);
    },
  );
});
