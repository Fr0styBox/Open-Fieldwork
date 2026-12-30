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
const password = `Note-files-verification-${randomUUID()}`;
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
  otherJob;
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
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const list = (entityType, entityId, cookie) =>
  ok('GET', `/notes?entityType=${entityType}&entityId=${entityId}`, undefined, cookie);
const add = (entityType, entityId, body, extra = {}, cookie) =>
  ok('POST', '/notes', { entityType, entityId, body, ...extra }, cookie);
async function put(url, type, body) {
  const response = await fetch(url, { method: 'PUT', headers: { 'Content-Type': type }, body });
  assert.equal(response.status, 200);
}
const begin = (noteId, fileName, type, body, cookie) =>
  api('POST', `/notes/${noteId}/attachments`, { fileName, contentType: type, size: body.length }, cookie);
async function attach(noteId, fileName, type = 'image/png', body = pixel, cookie = cookies.admin) {
  const intent = await begin(noteId, fileName, type, body, cookie);
  assert.equal(intent.status, 201, JSON.stringify(intent.data));
  await put(intent.data.uploadUrl, type, body);
  assert.deepEqual(await ok('POST', `/attachments/${intent.data.id}/complete`, {}, cookie), {
    id: intent.data.id,
    status: 'READY',
  });
  return intent.data;
}
const names = (files) => files.map((file) => file.fileName);

before(async () => {
  company = await db.company.create({
    data: { name: `Note files verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({
    data: { name: `Other company ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  users = {
    admin: await user('nf-admin', 'ADMIN'),
    office: await user('nf-office', 'OFFICE'),
    viewer: await user('nf-viewer', 'OFFICE'),
    clientsOnly: await user('nf-clients', 'OFFICE'),
    field: await user('nf-field', 'FIELD'),
    foreign: await user('nf-foreign', 'ADMIN', other.id),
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
    if (server.exitCode !== null) throw new Error(`Note files API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Note files API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { preset: 'VIEWER' });
  // Edits clients only: may add files to client notes but not to quote notes.
  await ok('PUT', `/users/${users.clientsOnly.id}/permissions`, {
    permissions: {
      clients: 'EDIT',
      requests: 'VIEW',
      quotes: 'VIEW',
      jobs: 'VIEW',
      invoices: 'VIEW',
      schedule: 'VIEW_ALL',
      timesheets: 'OWN',
      showPricing: true,
      payments: false,
      jobCosting: false,
      reports: false,
      clientCommunications: false,
      filesAndMedia: false,
    },
  });
  client = await ok('POST', '/clients', {
    name: `Note files client ${suffix}`,
    email: `nf-client-${suffix}@example.invalid`,
  });
  request = await ok('POST', '/requests', { clientId: client.id, title: `Hedges ${suffix}` });
  quote = await ok('POST', `/requests/${request.id}/convert`, { target: 'quote' });
  await ok('PATCH', `/quotes/${quote.id}`, { clientId: client.id, title: quote.title, lineItems: lines });
  await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
  await ok('POST', `/quotes/${quote.id}/transition`, { action: 'approve' });
  job = await ok('POST', `/quotes/${quote.id}/convert`, {});
  await ok('POST', `/jobs/${job.id}/visits`, { date: '2042-07-01', assignedUserIds: [users.field.id] });
  invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
  otherJob = await ok('POST', '/jobs', { clientId: client.id, title: `Unassigned job ${suffix}`, lineItems: lines });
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
test('files attached to internal notes', async (t) => {
  let clientNote, privateNote, jobNote;
  await t.test(
    'files on a note upload privately, show oldest first wherever the note shows and open by a short-lived address',
    async () => {
      clientNote = await add('CLIENT', client.id, 'Gate and side path', {}, cookies.office);
      assert.deepEqual(clientNote.attachments, [], 'a new note has no files');
      const gate = await attach(clientNote.id, 'gate.png', 'image/png', pixel, cookies.office);
      await attach(clientNote.id, 'site plan.pdf', 'application/pdf', pdf, cookies.office);
      privateNote = await add('CLIENT', client.id, 'Private: key safe', { linked: false });
      await attach(privateNote.id, 'key safe.png');
      const own = (await list('CLIENT', client.id)).notes.find((note) => note.id === clientNote.id);
      assert.deepEqual(
        own.attachments.map((file) => [file.fileName, file.contentType, file.size]),
        [
          ['gate.png', 'image/png', pixel.length],
          ['site plan.pdf', 'application/pdf', pdf.length],
        ],
      );
      // A linked note carries its files to the records that follow; an unlinked one keeps them on the client.
      for (const [kind, id] of [
        ['REQUEST', request.id],
        ['QUOTE', quote.id],
        ['JOB', job.id],
        ['INVOICE', invoice.id],
      ]) {
        const linked = (await list(kind, id)).linked;
        assert.deepEqual(
          names(linked.find((note) => note.id === clientNote.id).attachments),
          ['gate.png', 'site plan.pdf'],
          kind,
        );
        assert.equal(
          linked.some((note) => note.id === privateNote.id),
          false,
          `${kind}: an unlinked note stays on the client`,
        );
      }
      // Any office user who can see the client opens the file; the address is short-lived and inline on request.
      const opened = await ok('GET', `/attachments/${gate.id}/download?inline=1`, undefined, cookies.viewer);
      assert.equal(opened.expiresInSeconds, 60);
      const response = await fetch(opened.url);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-disposition'), /^inline; filename\*=UTF-8''gate\.png$/);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), pixel);
      // Editing the note's text keeps its files.
      const edited = await ok('PATCH', `/notes/${clientNote.id}`, { body: 'Gate, side path and plan' }, cookies.office);
      assert.deepEqual(names(edited.attachments), ['gate.png', 'site plan.pdf']);
    },
  );

  await t.test(
    "only staff who can edit the note's record add files; field users see the files on their own jobs' notes",
    async () => {
      assert.equal((await begin(clientNote.id, 'x.png', 'image/png', pixel, cookies.viewer)).status, 403, 'a viewer');
      assert.equal(
        (await begin(clientNote.id, 'x.png', 'image/png', pixel, cookies.field)).status,
        403,
        'a field user',
      );
      const quoteNote = await add('QUOTE', quote.id, 'Agreed scope');
      assert.equal(
        (await begin(quoteNote.id, 'x.png', 'image/png', pixel, cookies.clientsOnly)).status,
        403,
        'quote notes need quote editing',
      );
      await attach(clientNote.id, 'from clients editor.png', 'image/png', pixel, cookies.clientsOnly);
      assert.equal(
        (await begin(clientNote.id, 'x.png', 'image/png', pixel, cookies.foreign)).status,
        404,
        'another company',
      );
      const [clientFile] = (await list('CLIENT', client.id)).notes.find(
        (note) => note.id === clientNote.id,
      ).attachments;
      assert.equal(
        (await api('GET', `/attachments/${clientFile.id}/download`, undefined, cookies.field)).status,
        403,
        'client notes are for the office',
      );
      assert.equal(
        (await api('GET', `/attachments/${clientFile.id}/download`, undefined, cookies.foreign)).status,
        404,
      );
      // A job note's files travel with the job page to the crew on its visits.
      jobNote = await add('JOB', job.id, 'Use the side gate');
      const sketch = await attach(jobNote.id, 'sketch.png');
      const fieldJob = await ok('GET', `/jobs/${job.id}`, undefined, cookies.field);
      assert.deepEqual(
        fieldJob.notes.find((note) => note.id === jobNote.id).attachments.map((file) => [file.id, file.fileName]),
        [[sketch.id, 'sketch.png']],
      );
      assert.equal(
        (await ok('GET', `/attachments/${sketch.id}/download`, undefined, cookies.field)).expiresInSeconds,
        60,
      );
      const unassigned = await add('JOB', otherJob.id, 'Not their job');
      const hidden = await attach(unassigned.id, 'hidden.png');
      assert.equal(
        (await api('GET', `/attachments/${hidden.id}/download`, undefined, cookies.field)).status,
        404,
        'a job the crew member is not on',
      );
      // Job files stay separate from the files on the job's notes.
      assert.deepEqual(await ok('GET', `/jobs/${job.id}/attachments`), []);
    },
  );

  await t.test(
    'uploads are checked: type, size and name, completion, the 10-file limit (also when two finish at once) and deleted notes',
    async () => {
      const note = await add('INVOICE', invoice.id, 'Remittance copies');
      assert.deepEqual(
        await Promise.all(
          [
            begin(note.id, 'page.html', 'text/html', pixel),
            api('POST', `/notes/${note.id}/attachments`, {
              fileName: 'huge.pdf',
              contentType: 'application/pdf',
              size: 500_000_001,
            }),
            begin(note.id, '../escape.png', 'image/png', pixel),
            api('POST', `/notes/${note.id}/attachments`, {
              fileName: 'x.png',
              contentType: 'image/png',
              size: 10,
              idempotencyKey: 'not-for-note-files',
            }),
          ].map(async (request) => (await request).status),
        ),
        [400, 400, 400, 400],
      );
      const early = await begin(note.id, 'early.png', 'image/png', pixel);
      assert.equal(
        (await api('POST', `/attachments/${early.data.id}/complete`, {})).status,
        400,
        'nothing uploaded yet',
      );
      for (let index = 1; index <= 9; index++) await attach(note.id, `copy ${index}.png`);
      const [tenth, eleventh] = [
        await begin(note.id, 'copy 10.png', 'image/png', pixel),
        await begin(note.id, 'copy 11.png', 'image/png', pixel),
      ];
      assert.deepEqual([tenth.status, eleventh.status], [201, 201], 'nine files leave room to start more uploads');
      await put(tenth.data.uploadUrl, 'image/png', pixel);
      await put(eleventh.data.uploadUrl, 'image/png', pixel);
      const finished = await Promise.all(
        [tenth, eleventh].map((intent) => api('POST', `/attachments/${intent.data.id}/complete`, {})),
      );
      assert.deepEqual(
        finished.map((result) => result.status).sort(),
        [201, 409],
        'only one of two uploads finishing together takes the last place',
      );
      assert.match(finished.find((result) => result.status === 409).data.message, /at most 10 files/);
      assert.equal((await begin(note.id, 'copy 12.png', 'image/png', pixel)).status, 409);
      assert.equal((await list('INVOICE', invoice.id)).notes.find((row) => row.id === note.id).attachments.length, 10);
      // Deleting the note hides its files everywhere; it takes no more.
      const pending = await begin(note.id, 'late.png', 'image/png', pixel);
      assert.equal(pending.status, 409, 'still full');
      const smaller = await add('INVOICE', invoice.id, 'One receipt');
      const receipt = await attach(smaller.id, 'receipt.png');
      const waiting = await begin(smaller.id, 'waiting.png', 'image/png', pixel);
      await put(waiting.data.uploadUrl, 'image/png', pixel);
      await ok('DELETE', `/notes/${smaller.id}`);
      assert.equal(
        (await list('INVOICE', invoice.id)).notes.some((row) => row.id === smaller.id),
        false,
      );
      assert.equal(
        (await api('GET', `/attachments/${receipt.id}/download`)).status,
        404,
        "a deleted note's file is hidden",
      );
      assert.equal(
        (await api('POST', `/attachments/${waiting.data.id}/complete`, {})).status,
        404,
        'an upload to a deleted note does not finish',
      );
      assert.equal((await begin(smaller.id, 'more.png', 'image/png', pixel)).status, 404);
    },
  );

  await t.test(
    "the client's Files and media gather note files from every record, and an item image can be copied from one",
    async () => {
      const requestNote = await add('REQUEST', request.id, 'Photos from the call');
      await attach(requestNote.id, 'request photo.png');
      const quoteNote = (await list('QUOTE', quote.id)).notes[0];
      await attach(quoteNote.id, 'scope.pdf', 'application/pdf', pdf);
      const gallery = await ok('GET', `/clients/${client.id}/files`, undefined, cookies.office);
      const byName = Object.fromEntries(gallery.items.map((file) => [file.fileName, file]));
      assert.deepEqual(byName['gate.png'].source, {
        kind: 'CLIENT',
        id: null,
        number: null,
        title: null,
        formName: null,
        note: true,
      });
      assert.deepEqual(
        byName['key safe.png'].source.kind,
        'CLIENT',
        "an unlinked client note's file is still the client's",
      );
      assert.deepEqual(
        [
          byName['request photo.png'].source.kind,
          byName['request photo.png'].source.id,
          byName['request photo.png'].source.note,
        ],
        ['REQUEST', request.id, true],
      );
      assert.deepEqual(
        [byName['scope.pdf'].source.kind, byName['scope.pdf'].source.number, byName['scope.pdf'].source.note],
        ['QUOTE', quote.number, true],
      );
      assert.deepEqual([byName['sketch.png'].source.kind, byName['sketch.png'].source.number], ['JOB', job.number]);
      assert.deepEqual([byName['copy 1.png'].source.kind, byName['copy 1.png'].source.id], ['INVOICE', invoice.id]);
      assert.equal(byName['hidden.png'].source.id, otherJob.id);
      assert.equal(
        gallery.items.some((file) => ['receipt.png', 'waiting.png', 'early.png'].includes(file.fileName)),
        false,
        'deleted notes and unfinished uploads are not listed',
      );
      assert.equal(gallery.items.filter((file) => file.source.note).length, 18);
      const image = await ok(
        'POST',
        '/item-images/copy',
        { kind: 'ATTACHMENT', id: byName['gate.png'].id },
        cookies.office,
      );
      assert.deepEqual([image.contentType, image.fileName, image.width, image.height], ['image/png', 'gate.png', 1, 1]);
      const deletedFile = await db.attachment.findFirst({ where: { companyId: company.id, fileName: 'receipt.png' } });
      assert.equal((await api('POST', '/item-images/copy', { kind: 'ATTACHMENT', id: deletedFile.id })).status, 404);
    },
  );

  await t.test('files on notes keep a client or job from being deleted, like their own files', async () => {
    const lone = await ok('POST', '/clients', { name: `Lone client ${suffix}` });
    const note = await add('CLIENT', lone.id, 'Only a note');
    assert.equal(
      (await ok('GET', `/clients/${lone.id}/deletion`)).deletable,
      true,
      'a note alone goes with the client',
    );
    await attach(note.id, 'lone.png');
    const impact = await ok('GET', `/clients/${lone.id}/deletion`);
    assert.deepEqual([impact.deletable, impact.blockers], [false, ['1 file']]);
    assert.equal((await api('DELETE', `/clients/${lone.id}`, { confirm: true })).status, 409);
    const spare = await ok('POST', '/jobs', { clientId: lone.id, title: `Spare job ${suffix}`, lineItems: lines });
    const jobNoteOnSpare = await add('JOB', spare.id, 'A file on the job');
    await attach(jobNoteOnSpare.id, 'spare.png');
    const refused = await api('DELETE', `/jobs/${spare.id}`);
    assert.deepEqual([refused.status, refused.data.code, refused.data.blockers], [409, 'JOB_HAS_RECORDS', ['1 file']]);
    assert.equal(await db.note.count({ where: { id: jobNoteOnSpare.id } }), 1);
  });

  // Migration 059.
  await t.test('removing a file hides it everywhere, keeps it for the record and frees its place', async () => {
    const note = await add('REQUEST', request.id, 'Photos to sort');
    const keep = await attach(note.id, 'keep.png');
    const wrong = await attach(note.id, 'wrong.png');
    assert.equal(
      (await api('DELETE', `/notes/${note.id}/attachments/${wrong.id}`, {}, cookies.viewer)).status,
      403,
      'a viewer',
    );
    assert.equal(
      (await api('DELETE', `/notes/${note.id}/attachments/${wrong.id}`, {}, cookies.foreign)).status,
      404,
      'another company',
    );
    assert.equal(
      (await api('DELETE', `/notes/${clientNote.id}/attachments/${wrong.id}`, {})).status,
      404,
      'a file of another note',
    );
    const after = await ok('DELETE', `/notes/${note.id}/attachments/${wrong.id}`, {}, cookies.office);
    assert.deepEqual(names(after.attachments), ['keep.png']);
    assert.equal((await api('DELETE', `/notes/${note.id}/attachments/${wrong.id}`, {})).status, 409, 'already removed');
    assert.deepEqual(names((await list('REQUEST', request.id)).notes.find((row) => row.id === note.id).attachments), [
      'keep.png',
    ]);
    assert.equal((await api('GET', `/attachments/${wrong.id}/download`)).status, 404, 'not opened');
    assert.equal(
      (await api('POST', '/item-images/copy', { kind: 'ATTACHMENT', id: wrong.id })).status,
      404,
      'not copied',
    );
    const gallery = await ok('GET', `/clients/${client.id}/files`, undefined, cookies.office);
    assert.deepEqual(
      [gallery.items.some((file) => file.id === wrong.id), gallery.items.some((file) => file.id === keep.id)],
      [false, true],
    );
    const row = await db.attachment.findUniqueOrThrow({ where: { id: wrong.id } });
    assert.deepEqual(
      [row.status, row.removedById, !!row.removedAt, row.objectKey.length > 0],
      ['READY', users.office.id, true, true],
      'kept for the record',
    );
    const activity = await ok('GET', `/requests/${request.id}/activity`);
    const entry = activity.items.find((item) => item.action === 'note.file_removed');
    assert.deepEqual(
      [entry.summary, entry.by, entry.changes],
      ['Removed a file from a note', 'nf-office', [{ field: 'noteFile', before: 'wrong.png', after: null }]],
    );
    // The invoice note was full (10 files); removing one makes room for another.
    const full = (await list('INVOICE', invoice.id)).notes.find((row) => row.attachments.length === 10);
    assert.equal((await begin(full.id, 'one more.png', 'image/png', pixel)).status, 409);
    await ok('DELETE', `/notes/${full.id}/attachments/${full.attachments[0].id}`, {});
    await attach(full.id, 'one more.png');
    assert.equal((await list('INVOICE', invoice.id)).notes.find((row) => row.id === full.id).attachments.length, 10);
    // A deleted note's files are not removed one by one.
    const gone = await add('REQUEST', request.id, 'Soon deleted');
    const goneFile = await attach(gone.id, 'gone.png');
    await ok('DELETE', `/notes/${gone.id}`, {});
    assert.equal((await api('DELETE', `/notes/${gone.id}/attachments/${goneFile.id}`, {})).status, 404);
  });
});
