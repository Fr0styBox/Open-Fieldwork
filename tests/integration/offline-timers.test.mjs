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
const password = `Offline-timer-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  fieldCookie,
  otherCookie,
  users;
async function api(method, path, body, cookie = fieldCookie) {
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
async function ok(method, path, body, cookie = fieldCookie) {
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

before(async () => {
  company = await db.company.create({
    data: { name: `Offline timer verification ${suffix}`, timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  users = { field: await user('ot-field', 'FIELD'), other: await user('ot-other', 'FIELD') };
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
    if (server.exitCode !== null) throw new Error(`Offline timer API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Offline timer API readiness failed: ${logs}`);
  [fieldCookie, otherCookie] = await Promise.all([users.field, users.other].map(login));
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

// Timer changes made offline keep the time they were tapped (docs/features/offline.md).
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const iso = (value) => new Date(value).toISOString();

test('offline timers', async (t) => {
  let first, second;
  await t.test(
    'a start, switch and stop made offline keep their tap times, once, and are marked in the audit',
    async () => {
      const startKey = randomUUID(),
        startAt = ago(120);
      const started = await ok('POST', '/timers/start', {
        expectedActiveId: null,
        idempotencyKey: startKey,
        clientAt: startAt,
      });
      first = started.entry;
      assert.equal(iso(first.startedAt), iso(startAt), 'the timer starts when it was tapped');
      assert.ok(first.elapsedSeconds >= 7190, 'and has been running since then');
      const switchAt = ago(60);
      const switched = await ok('POST', '/timers/start', {
        expectedActiveId: first.id,
        idempotencyKey: randomUUID(),
        clientAt: switchAt,
      });
      second = switched.entry;
      assert.deepEqual(
        [iso(switched.stoppedEntry.endedAt), iso(second.startedAt), switched.stoppedEntry.durationSeconds],
        [iso(switchAt), iso(switchAt), 3600],
        'switching closes the first timer at the same moment',
      );
      const stopKey = randomUUID(),
        stopAt = ago(30);
      const stopped = await ok('POST', `/timers/${second.id}/stop`, { idempotencyKey: stopKey, clientAt: stopAt });
      assert.deepEqual([iso(stopped.entry.endedAt), stopped.entry.durationSeconds], [iso(stopAt), 1800]);
      const again = await ok('POST', `/timers/${second.id}/stop`, { idempotencyKey: stopKey, clientAt: stopAt });
      assert.equal(iso(again.entry.endedAt), iso(stopAt), 'syncing the same change twice changes nothing');
      const replay = await ok('POST', '/timers/start', {
        expectedActiveId: null,
        idempotencyKey: startKey,
        clientAt: startAt,
      });
      assert.equal(replay.entry.id, first.id, 'a repeated start is the same entry');
      const audit = await db.auditLog.findMany({
        where: { companyId: company.id, entityId: { in: [first.id, second.id] } },
        orderBy: { createdAt: 'asc' },
      });
      assert.deepEqual(
        audit.map((row) => [row.action, row.metadata.recordedOffline, row.metadata.clientAt]),
        [
          ['time.started', true, startAt],
          ['time.stopped', true, switchAt],
          ['time.started', true, switchAt],
          ['time.stopped', true, stopAt],
        ],
      );
    },
  );

  await t.test(
    'device clocks are trusted only within limits; a stale switch or overlapping time is refused',
    async () => {
      const future = await api('POST', '/timers/start', {
        expectedActiveId: null,
        idempotencyKey: randomUUID(),
        clientAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      });
      assert.equal(future.status, 400);
      assert.match(future.data.message, /device clock is ahead/);
      const old = await api('POST', '/timers/start', {
        expectedActiveId: null,
        idempotencyKey: randomUUID(),
        clientAt: ago(8 * 24 * 60),
      });
      assert.equal(old.status, 400);
      assert.match(old.data.message, /more than seven days old/);
      const aheadAt = Date.now() + 60_000;
      const ahead = await ok(
        'POST',
        '/timers/start',
        { expectedActiveId: null, idempotencyKey: randomUUID(), clientAt: new Date(aheadAt).toISOString() },
        otherCookie,
      );
      // Clamped to the server's time, not the device's; compared with a margin, not to the millisecond across two processes
      // (a full run once failed `startedAt <= Date.now()` here).
      assert.ok(
        new Date(ahead.entry.startedAt).getTime() <= aheadAt - 30_000,
        'a clock a minute ahead is clamped to the server time',
      );
      assert.equal(ahead.entry.startedAt, ahead.serverNow, 'started at the server time');
      // While the device was offline the timer changed elsewhere: its queued switch no longer applies.
      const stale = await api(
        'POST',
        '/timers/start',
        { expectedActiveId: null, idempotencyKey: randomUUID(), clientAt: ago(1) },
        otherCookie,
      );
      assert.deepEqual([stale.status, stale.data.message], [409, 'Active timer changed; refresh before switching']);
      // A start inside time already recorded is refused rather than overlapping it.
      const overlap = await api('POST', '/timers/start', {
        expectedActiveId: null,
        idempotencyKey: randomUUID(),
        clientAt: ago(90),
      });
      assert.equal(overlap.status, 409, JSON.stringify(overlap.data));
      const early = await ok(
        'POST',
        `/timers/${ahead.entry.id}/stop`,
        { idempotencyKey: randomUUID(), clientAt: ago(10) },
        otherCookie,
      );
      assert.equal(
        early.entry.endedAt,
        early.entry.startedAt,
        'a stop tapped before the timer started ends it where it started',
      );
    },
  );
});
