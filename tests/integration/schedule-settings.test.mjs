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
const password = `Schedule-settings-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users = {},
  cookies = {};
async function api(method, path, body, cookie) {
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
    data: { name: `Schedule settings verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  for (const [key, role] of [
    ['admin', 'ADMIN'],
    ['field', 'FIELD'],
  ])
    users[key] = await db.user.create({
      data: {
        name: `${key} ${suffix}`,
        role,
        companyId: company.id,
        passwordHash,
        email: `${key}-settings-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Schedule settings API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Schedule settings API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test("schedule settings are each person's own", async () => {
  const defaults = {
    appointmentLayout: 'NESTED',
    completedStyle: 'GRAYED',
    dayOrientation: 'VERTICAL',
    showWeekends: true,
  };
  assert.deepEqual(
    (await api('GET', '/schedule-settings', undefined, cookies.admin)).data,
    defaults,
    'the defaults until saved',
  );
  const mine = {
    appointmentLayout: 'STACKED',
    completedStyle: 'STRIKETHROUGH',
    dayOrientation: 'HORIZONTAL',
    showWeekends: false,
  };
  assert.deepEqual((await api('PUT', '/schedule-settings', mine, cookies.admin)).data, mine);
  assert.deepEqual((await api('GET', '/schedule-settings', undefined, cookies.admin)).data, mine);
  assert.deepEqual(
    (await api('GET', '/schedule-settings', undefined, cookies.field)).data,
    defaults,
    "a teammate's view is unchanged",
  );
  const fieldOwn = { ...defaults, showWeekends: false };
  assert.equal(
    (await api('PUT', '/schedule-settings', fieldOwn, cookies.field)).status,
    200,
    'field users save their own too',
  );
  assert.deepEqual((await db.user.findUniqueOrThrow({ where: { id: users.field.id } })).scheduleSettings, fieldOwn);
  for (const body of [
    { ...mine, theme: 'dark' },
    { ...mine, appointmentLayout: 'GRID' },
    { appointmentLayout: 'NESTED' },
    { ...mine, showWeekends: 'no' },
  ])
    assert.equal((await api('PUT', '/schedule-settings', body, cookies.admin)).status, 400, JSON.stringify(body));
  assert.deepEqual(
    (await api('GET', '/schedule-settings', undefined, cookies.admin)).data,
    mine,
    'a refused save changes nothing',
  );
  assert.equal((await api('GET', '/schedule-settings')).status, 401);
});
