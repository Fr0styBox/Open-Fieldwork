import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// A Break timer may have a length for its
// reminder; nothing else may. The reminder itself is shown by the web app.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Break-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  cookies = {},
  users = {},
  categories = [];
async function api(method, path, body, cookie = cookies.field) {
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
async function ok(method, path, body, cookie) {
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
const category = (code) => categories.find((row) => row.code === code);
const key = () => `break-${randomUUID()}`;
const active = async () => (await ok('GET', `/timers/active?userId=${users.field.id}`)).entry;

before(async () => {
  company = await db.company.create({ data: { name: `Break reminders ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const user = async (name, role) =>
    db.user.create({
      data: {
        name: `${name}-${suffix}`,
        role,
        companyId: company.id,
        active: true,
        passwordHash: await hashPassword(password),
        email: `break-${name}-${suffix}@example.invalid`,
      },
    });
  users = { admin: await user('admin', 'ADMIN'), field: await user('field', 'FIELD') };
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled', MAPS_SWEEP_INTERVAL_MS: '0' },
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
    if (server.exitCode !== null) throw new Error(`Break API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Break API readiness failed: ${logs}`);
  for (const [name, row] of Object.entries(users)) cookies[name] = await login(row);
  categories = await ok('GET', '/time-categories');
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('a Break timer keeps the length chosen for its reminder; other activities refuse one', async () => {
  const general = await ok('POST', '/timers/start', {
    categoryId: category('GENERAL').id,
    idempotencyKey: key(),
    expectedActiveId: null,
  });
  assert.equal(general.entry.breakMinutes, null);
  const refused = await api('POST', '/timers/start', {
    categoryId: category('OFFICE').id,
    idempotencyKey: key(),
    expectedActiveId: general.entry.id,
    breakMinutes: 15,
  });
  assert.deepEqual([refused.status, refused.data.message], [400, 'A reminder length is only for breaks']);
  for (const breakMinutes of [0, 241, 2.5, '15'])
    assert.equal(
      (
        await api('POST', '/timers/start', {
          categoryId: category('BREAK').id,
          idempotencyKey: key(),
          expectedActiveId: general.entry.id,
          breakMinutes,
        })
      ).status,
      400,
      String(breakMinutes),
    );
  assert.equal((await active()).id, general.entry.id, 'refused starts change nothing');
  // Switching to a break with a length: the general timer stops and the break runs with it.
  const startKey = key();
  const brk = await ok('POST', '/timers/start', {
    categoryId: category('BREAK').id,
    idempotencyKey: startKey,
    expectedActiveId: general.entry.id,
    breakMinutes: 15,
  });
  assert.deepEqual(
    [brk.entry.categoryCode, brk.entry.breakMinutes, brk.entry.payable, brk.stoppedEntry.id],
    ['BREAK', 15, false, general.entry.id],
  );
  assert.equal((await active()).breakMinutes, 15, 'the running timer reports it');
  const replay = await ok('POST', '/timers/start', {
    categoryId: category('BREAK').id,
    idempotencyKey: startKey,
    expectedActiveId: general.entry.id,
    breakMinutes: 15,
  });
  assert.equal(replay.entry.id, brk.entry.id, 'a repeated start (an offline retry) is the same break');
  const audit = await db.auditLog.findFirstOrThrow({
    where: { companyId: company.id, entityId: brk.entry.id, action: 'time.started' },
  });
  assert.equal(audit.metadata.after.breakMinutes, 15);
  await ok('POST', `/timers/${brk.entry.id}/stop`, { idempotencyKey: key() });
  // A break with no reminder.
  const plain = await ok('POST', '/timers/start', {
    categoryId: category('BREAK').id,
    idempotencyKey: key(),
    expectedActiveId: null,
    breakMinutes: null,
  });
  assert.equal(plain.entry.breakMinutes, null);
  await ok('POST', `/timers/${plain.entry.id}/stop`, { idempotencyKey: key() });
  // An administrator changes the stopped break into another activity: its length goes with it.
  const entry = await db.timeEntry.findUniqueOrThrow({ where: { id: brk.entry.id } });
  const edited = await ok(
    'PATCH',
    `/time-entries/${brk.entry.id}`,
    { version: entry.version, categoryId: category('OFFICE').id },
    cookies.admin,
  );
  assert.deepEqual([edited.categoryCode, edited.breakMinutes], ['OFFICE', null]);
});
