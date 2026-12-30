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
const password = `Mentions-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users = {},
  cookies = {},
  client,
  job;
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
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 300)}`,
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
const names = (rows) => rows.map((row) => row.name).sort();

before(async () => {
  company = await db.company.create({
    data: { name: `Mentions verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Mentions isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({
      data: {
        name: `${name} ${suffix}`,
        role,
        companyId,
        passwordHash,
        email: `${name.toLowerCase()}-${suffix}@example.invalid`,
      },
    });
  for (const [key, role, companyId] of [
    ['admin', 'ADMIN'],
    ['second', 'ADMIN'],
    ['office', 'OFFICE'],
    ['jobsOnly', 'OFFICE'],
    ['field', 'FIELD'],
    ['otherField', 'FIELD'],
    ['outsider', 'ADMIN', foreign.id],
  ])
    users[key] = await user(key, role, companyId);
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
    if (server.exitCode !== null) throw new Error(`Mentions API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Mentions API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
  // An office user whose notes permission reads job notes only.
  await ok('PUT', `/users/${users.jobsOnly.id}/permissions`, {
    permissions: {
      clients: 'VIEW',
      requests: 'VIEW',
      quotes: 'VIEW',
      jobs: 'VIEW',
      invoices: 'VIEW',
      schedule: 'VIEW_ALL',
      timesheets: 'OWN',
      showPricing: false,
      payments: false,
      jobCosting: false,
      reports: false,
      clientCommunications: false,
      filesAndMedia: false,
      notes: 'JOBS',
    },
  });
  client = await ok('POST', '/clients', { name: `Mentions client ${suffix}` });
  job = await ok('POST', '/jobs', {
    clientId: client.id,
    title: `Mentions job ${suffix}`,
    lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 1000 }],
  });
  await ok('POST', `/jobs/${job.id}/visits`, {
    startAt: '2027-03-01T04:30:00.000Z',
    endAt: '2027-03-01T05:30:00.000Z',
    assignedUserIds: [users.field.id],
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

test('note mentions', async (t) => {
  let clientNote;
  await t.test("only teammates who can read the record's notes can be mentioned", async () => {
    const onClient = await ok('GET', `/notes/mentionable?entityType=CLIENT&entityId=${client.id}`);
    assert.deepEqual(
      names(onClient),
      names([users.second, users.office]),
      'administrators and office users who read client notes; not field users, a jobs-only office user or the person asking',
    );
    const onJob = await ok('GET', `/notes/mentionable?entityType=JOB&entityId=${job.id}`);
    assert.deepEqual(
      names(onJob),
      names([users.second, users.office, users.jobsOnly, users.field]),
      'the assigned field user too, not the other one',
    );
    assert.equal(
      (await api('GET', `/notes/mentionable?entityType=CLIENT&entityId=${client.id}`, undefined, cookies.field)).status,
      403,
    );
    assert.equal(
      (await api('GET', `/notes/mentionable?entityType=CLIENT&entityId=${client.id}`, undefined, cookies.outsider))
        .status,
      404,
    );
  });

  await t.test(
    'a note mentions people and @admins; the author is not notified; refusals name who cannot be mentioned',
    async () => {
      clientNote = await ok('POST', '/notes', {
        entityType: 'CLIENT',
        entityId: client.id,
        body: `@office ${suffix} and @admins: the gate code changed`,
        mentionUserIds: [users.office.id],
        mentionAdmins: true,
      });
      assert.deepEqual(
        clientNote.mentions.map((row) => [row.name, row.viaAdmins, row.readAt]),
        [
          [users.office.name, false, null],
          [users.second.name, true, null],
        ],
      );
      for (const [ids, label] of [
        [[users.field.id], 'a field user on a client note'],
        [[users.jobsOnly.id], 'a jobs-only office user on a client note'],
        [[users.outsider.id], "another company's user"],
      ]) {
        const refused = await api('POST', '/notes', {
          entityType: 'CLIENT',
          entityId: client.id,
          body: 'Refused',
          mentionUserIds: ids,
        });
        assert.deepEqual([refused.status, refused.data.userIds], [400, ids], label);
      }
      assert.equal(
        await db.note.count({ where: { companyId: company.id, body: 'Refused' } }),
        0,
        'a refused mention saves no note',
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'note.created', entityId: clientNote.id },
      });
      assert.equal(audit.metadata.mentioned, 2);
    },
  );

  await t.test(
    "each person's feed lists their mentions; reading marks them read and the note shows who read it",
    async () => {
      const feed = await ok('GET', '/mentions', undefined, cookies.office);
      assert.equal(feed.unread, 1);
      assert.deepEqual(
        [
          feed.items[0].noteId,
          feed.items[0].mentionedBy,
          feed.items[0].viaAdmins,
          feed.items[0].record.kind,
          feed.items[0].record.label,
          feed.items[0].record.clientName,
        ],
        [clientNote.id, users.admin.name, false, 'CLIENT', 'Client', client.name],
      );
      assert.match(feed.items[0].preview, /gate code changed/);
      assert.deepEqual(
        (await ok('GET', '/mentions', undefined, cookies.second)).items.map((item) => item.viaAdmins),
        [true],
      );
      assert.deepEqual(
        await ok('GET', '/mentions', undefined, cookies.admin),
        { unread: 0, items: [] },
        'not your own mention',
      );
      assert.deepEqual(
        await ok('POST', '/mentions/read', { ids: [feed.items[0].id] }, cookies.second),
        { read: 0 },
        "someone else's mention is untouched",
      );
      assert.deepEqual(await ok('POST', '/mentions/read', { ids: [feed.items[0].id] }, cookies.office), { read: 1 });
      assert.deepEqual(
        [
          (await ok('GET', '/mentions?status=UNREAD', undefined, cookies.office)).items.length,
          (await ok('GET', '/mentions', undefined, cookies.office)).unread,
        ],
        [0, 0],
      );
      const listed = await ok('GET', `/notes?entityType=CLIENT&entityId=${client.id}`);
      const receipts = listed.notes.find((note) => note.id === clientNote.id).mentions;
      assert.deepEqual(
        receipts.map((row) => [row.name, !!row.readAt]),
        [
          [users.office.name, true],
          [users.second.name, false],
        ],
      );
      assert.equal((await api('POST', '/mentions/read', {}, cookies.office)).status, 400);
      assert.deepEqual(await ok('POST', '/mentions/read', { all: true }, cookies.second), { read: 1 });
    },
  );

  await t.test('field users mention teammates in notes on their jobs, and only there', async () => {
    const people = await ok('GET', `/notes/mentionable?entityType=JOB&entityId=${job.id}`, undefined, cookies.field);
    assert.deepEqual(
      [people.some((person) => person.id === users.admin.id), people.some((person) => person.id === users.field.id)],
      [true, false],
      'teammates, not themselves',
    );
    assert.equal(
      (await api('GET', `/notes/mentionable?entityType=JOB&entityId=${job.id}`, undefined, cookies.otherField)).status,
      404,
      'not their job',
    );
    assert.equal(
      (await api('GET', `/notes/mentionable?entityType=CLIENT&entityId=${client.id}`, undefined, cookies.field)).status,
      403,
    );
    const note = await ok(
      'POST',
      `/jobs/${job.id}/notes`,
      { body: '@admins the side gate is broken', mentionAdmins: true },
      cookies.field,
    );
    const adminFeed = await ok('GET', '/mentions', undefined, cookies.admin);
    assert.deepEqual(
      [adminFeed.items[0].noteId, adminFeed.items[0].viaAdmins, adminFeed.items[0].mentionedBy],
      [note.id, true, users.field.name],
    );
    const detail = await ok('GET', `/jobs/${job.id}`, undefined, cookies.field);
    assert.deepEqual(
      detail.notes
        .find((row) => row.id === note.id)
        .mentions.map((row) => `${row.name}:${row.viaAdmins}`)
        .sort(),
      [`${users.admin.name}:true`, `${users.second.name}:true`],
      "the job's own note list carries the receipts",
    );
    assert.equal(
      (
        await api(
          'POST',
          `/jobs/${job.id}/notes`,
          { body: 'Refused', mentionUserIds: [users.otherField.id] },
          cookies.field,
        )
      ).status,
      400,
      'an unassigned field user cannot be mentioned on the job',
    );
    await ok('POST', '/mentions/read', { all: true }, cookies.admin);
    await ok('POST', '/mentions/read', { all: true }, cookies.second);
  });

  await t.test(
    'job notes reach the assigned field user; an edit adds mentions; deleting or losing access removes them from the feed',
    async () => {
      const jobNote = await ok('POST', '/notes', {
        entityType: 'JOB',
        entityId: job.id,
        body: 'Bring the long ladder',
        mentionUserIds: [users.field.id],
      });
      const fieldFeed = await ok('GET', '/mentions', undefined, cookies.field);
      assert.deepEqual([fieldFeed.unread, fieldFeed.items[0].record.label], [1, `Job #${job.number}`]);
      const edited = await ok('PATCH', `/notes/${jobNote.id}`, { mentionUserIds: [users.field.id, users.jobsOnly.id] });
      assert.deepEqual(
        edited.mentions.map((row) => row.name),
        [users.field.name, users.jobsOnly.name],
        'the repeated mention is kept once',
      );
      assert.equal((await ok('GET', '/mentions', undefined, cookies.jobsOnly)).unread, 1);
      await db.visitAssignment.deleteMany({ where: { userId: users.field.id, visit: { jobId: job.id } } });
      assert.deepEqual(
        await ok('GET', '/mentions', undefined, cookies.field),
        { unread: 0, items: [] },
        'no longer assigned: the note is not shown',
      );
      await ok('DELETE', `/notes/${jobNote.id}`, {});
      assert.deepEqual(
        await ok('GET', '/mentions', undefined, cookies.jobsOnly),
        { unread: 0, items: [] },
        'a deleted note leaves the feed',
      );
      assert.equal((await api('GET', '/mentions', undefined, null)).status, 401);
      assert.deepEqual(await ok('GET', '/mentions', undefined, cookies.outsider), { unread: 0, items: [] });
    },
  );
});
