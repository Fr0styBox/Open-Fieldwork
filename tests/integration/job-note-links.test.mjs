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
const password = `Job-note-links-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  admin,
  cookie;
async function api(method, path, body) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body) {
  const result = await api(method, path, body);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 400)}`,
  );
  return result.data;
}

before(async () => {
  company = await db.company.create({
    data: { name: `Job note links ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  admin = await db.user.create({
    data: {
      name: `admin ${suffix}`,
      role: 'ADMIN',
      companyId: company.id,
      passwordHash: await hashPassword(password),
      email: `admin-jnl-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Job note links API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Job note links API readiness failed: ${logs}`);
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: admin.email, password }),
  });
  assert.equal(response.status, 201);
  cookie = response.headers.get('set-cookie').split(';')[0];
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

test("job notes link to the job's invoices from the job page", async (t) => {
  let job, invoice;
  const onInvoice = async () =>
    (await ok('GET', `/notes?entityType=INVOICE&entityId=${invoice.id}`)).linked.map((note) => note.body);
  const jobNotes = async () =>
    Object.fromEntries(
      (await ok('GET', `/jobs/${job.id}`)).notes.map((note) => [note.body, [note.linked, note.linkedTo]]),
    );
  await t.test("by default a job note shows on the job's invoices; unticked, it stays on the job", async () => {
    const client = await ok('POST', '/clients', { name: `Links client ${suffix}` });
    job = await ok('POST', '/jobs', {
      clientId: client.id,
      title: `Links job ${suffix}`,
      lineItems: [{ name: 'Hedges', quantity: 1, unitPriceCents: 4000 }],
    });
    await ok('POST', `/jobs/${job.id}/notes`, { body: 'Gate code 4521' });
    await ok('POST', `/jobs/${job.id}/notes`, { body: 'Crew only: dog is friendly', linked: false });
    invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
    assert.deepEqual(await onInvoice(), ['Gate code 4521']);
    assert.deepEqual(await jobNotes(), {
      'Gate code 4521': [true, ['INVOICE']],
      'Crew only: dog is friendly': [false, []],
    });
    const audit = await db.auditLog.findMany({
      where: { companyId: company.id, action: 'note.created' },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      audit.map((row) => row.metadata?.linked ?? null),
      [null, false],
      'the activity record notes an unlinked job note',
    );
  });

  await t.test('editing a job note changes where it shows', async () => {
    const note = (await ok('GET', `/jobs/${job.id}`)).notes.find((row) => row.body.startsWith('Crew only'));
    await ok('PATCH', `/notes/${note.id}`, { linked: true });
    assert.deepEqual((await onInvoice()).sort(), ['Crew only: dog is friendly', 'Gate code 4521']);
    await ok('PATCH', `/notes/${note.id}`, { linked: false });
    assert.deepEqual(await onInvoice(), ['Gate code 4521']);
  });

  await t.test(
    'offline notes replay with their choice; notes queued before the choice existed replay unchanged',
    async () => {
      const key = `offline-${randomUUID()}`,
        clientAt = new Date(Date.now() - 60_000).toISOString();
      const first = await ok('POST', `/jobs/${job.id}/notes`, {
        body: 'Synced later',
        linked: false,
        idempotencyKey: key,
        clientAt,
      });
      const again = await ok('POST', `/jobs/${job.id}/notes`, {
        body: 'Synced later',
        linked: false,
        idempotencyKey: key,
        clientAt,
      });
      assert.equal(again.id, first.id);
      assert.equal(
        (await api('POST', `/jobs/${job.id}/notes`, { body: 'Synced later', idempotencyKey: key, clientAt })).status,
        409,
        'the same key with another choice',
      );
      const legacy = `legacy-${randomUUID()}`;
      const old = await ok('POST', `/jobs/${job.id}/notes`, {
        body: 'Queued long ago',
        idempotencyKey: legacy,
        clientAt,
      });
      assert.equal(
        (await ok('POST', `/jobs/${job.id}/notes`, { body: 'Queued long ago', idempotencyKey: legacy, clientAt })).id,
        old.id,
      );
      assert.equal((await api('POST', `/jobs/${job.id}/notes`, { body: 'x', linked: 'no' })).status, 400);
    },
  );
});
