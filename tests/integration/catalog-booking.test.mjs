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
const password = `Catalog-booking-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users,
  cookies = {};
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
const booking = (row) => [row.bookable, row.bookingMinutes, row.allowQuantity, row.minQuantity, row.maxQuantity];
const headers = [
  'Name',
  'Description',
  'Unit Price',
  'Unit Cost',
  'Taxable',
  'Category',
  'Active',
  'Bookable',
  'Duration mins',
  'Quantity enabled',
  'Minimum quantity',
  'Maximum quantity',
];

before(async () => {
  company = await db.company.create({
    data: { name: `Catalog booking verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  users = { admin: await user('cb-admin', 'ADMIN') };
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
    if (server.exitCode !== null) throw new Error(`Catalog booking API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Catalog booking API readiness failed: ${logs}`);
  cookies.admin = await login(users.admin);
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

// docs/features/catalog.md.
test('catalog items carry online booking defaults', async (t) => {
  let gutter;
  await t.test('an item is bookable with a duration, and clients may choose a quantity within a range', async () => {
    gutter = await ok('POST', '/products', {
      name: `Gutter clean ${suffix}`,
      type: 'SERVICE',
      unitPriceCents: 6000,
      bookable: true,
      bookingMinutes: 90,
      allowQuantity: true,
      minQuantity: 1,
      maxQuantity: 4,
    });
    assert.deepEqual(booking(gutter), [true, 90, true, 1, 4]);
    const plain = await ok('POST', '/products', {
      name: `Mulch ${suffix}`,
      unitPriceCents: 900,
      minQuantity: 3,
      maxQuantity: 7,
    });
    assert.deepEqual(
      booking(plain),
      [false, null, false, 1, 1],
      'new items are not bookable; without quantities the range is 1',
    );
    assert.deepEqual(booking((await ok('GET', '/products')).find((row) => row.id === gutter.id)), [
      true,
      90,
      true,
      1,
      4,
    ]);
  });

  await t.test(
    'booking defaults are refused without a duration, off quarter hours or with an inverted range',
    async () => {
      const refused = async (method, path, body, message) => {
        const result = await api(method, path, body);
        assert.equal(result.status, 400, JSON.stringify(result.data));
        if (message) assert.equal(result.data.message, message);
      };
      await refused(
        'POST',
        '/products',
        { name: `No length ${suffix}`, unitPriceCents: 100, bookable: true },
        'A bookable item needs a service duration',
      );
      await refused('POST', '/products', { name: `Odd length ${suffix}`, unitPriceCents: 100, bookingMinutes: 50 });
      await refused('POST', '/products', { name: `Too long ${suffix}`, unitPriceCents: 100, bookingMinutes: 735 });
      await refused(
        'PATCH',
        `/products/${gutter.id}`,
        { minQuantity: 6 },
        'The most a client can book must be at least the fewest',
      );
      await refused(
        'PATCH',
        `/products/${gutter.id}`,
        { bookingMinutes: null },
        'A bookable item needs a service duration',
      );
      assert.deepEqual(
        booking(await db.product.findUniqueOrThrow({ where: { id: gutter.id } })),
        [true, 90, true, 1, 4],
        'refusals change nothing',
      );
    },
  );

  await t.test(
    'edits keep the other defaults, reset the range when quantities are turned off, and are audited',
    async () => {
      assert.deepEqual(booking(await ok('PATCH', `/products/${gutter.id}`, { bookingMinutes: 120 })), [
        true,
        120,
        true,
        1,
        4,
      ]);
      assert.deepEqual(booking(await ok('PATCH', `/products/${gutter.id}`, { allowQuantity: false })), [
        true,
        120,
        false,
        1,
        1,
      ]);
      const audit = await db.auditLog.findFirst({
        where: { companyId: company.id, action: 'product.updated', entityId: gutter.id },
        orderBy: { createdAt: 'desc' },
      });
      assert.deepEqual(
        [audit.metadata.changed.sort(), audit.metadata.before.maxQuantity, audit.metadata.after.maxQuantity],
        [['allowQuantity', 'maxQuantity'], 4, 1],
      );
      assert.deepEqual(
        booking(await ok('PATCH', `/products/${gutter.id}`, { unitPriceCents: 6500 })),
        [true, 120, false, 1, 1],
        'a price edit leaves them alone',
      );
    },
  );

  await t.test(
    "the CSV import and export carry the online booking columns; blank cells keep the item's values",
    async () => {
      const rows = [
        [`Window wash ${suffix}`, '', '25.00', '', '', 'Service', '', 'TRUE', '45', 'TRUE', '1', '3'],
        [`Gutter clean ${suffix}`, '', '65.00', '', '', 'Service', '', '', '60', '', '', ''],
        [`Pressure wash ${suffix}`, '', '80.00', '', '', 'Service', '', 'TRUE', '', '', '', ''],
        [`Edging ${suffix}`, '', '15.00', '', '', 'Service', '', 'maybe', '50', '', '0', ''],
      ];
      const preview = await ok('POST', '/products/import/preview', { headers, rows, updateExisting: true });
      assert.deepEqual(preview.ignored, []);
      assert.deepEqual(
        preview.items.map((item) => [item.status, item.changes, item.errors]),
        [
          ['NEW', [], []],
          ['UPDATE', ['bookingMinutes'], []],
          ['INVALID', [], ['A bookable item needs a service duration.']],
          [
            'INVALID',
            [],
            [
              'Bookable must be TRUE or FALSE.',
              'Duration mins must be 15 to 720 in steps of 15.',
              'Minimum quantity must be a whole number from 1 to 99.',
            ],
          ],
        ],
      );
      const valid = rows.slice(0, 2);
      const checked = await ok('POST', '/products/import/preview', { headers, rows: valid, updateExisting: true });
      assert.deepEqual(
        await ok('POST', '/products/import', {
          headers,
          rows: valid,
          updateExisting: true,
          previewToken: checked.previewToken,
        }),
        { created: 1, updated: 1, unchanged: 0, skipped: 0 },
      );
      assert.deepEqual(
        booking(await db.product.findFirstOrThrow({ where: { companyId: company.id, name: `Window wash ${suffix}` } })),
        [true, 45, true, 1, 3],
      );
      assert.deepEqual(
        booking(await db.product.findUniqueOrThrow({ where: { id: gutter.id } })),
        [true, 60, false, 1, 1],
        'only the filled-in duration changed',
      );
      const exported = await fetch(`${base}/products/export.csv`, {
        headers: { Origin: origin, Cookie: cookies.admin },
      });
      const csv = await exported.text();
      assert.ok(csv.startsWith(`"${headers.join('","')}"\r\n`));
      assert.ok(
        csv.includes(`"Window wash ${suffix}","","25.00","0.00","TRUE","Service","TRUE","TRUE","45","TRUE","1","3"`),
      );
      assert.ok(csv.includes(`"Mulch ${suffix}","","9.00","0.00","TRUE","Service","TRUE","FALSE","","FALSE","1","1"`));
      const lines = csv
        .trim()
        .split('\r\n')
        .slice(1)
        .map((line) => line.slice(1, -1).split('","'));
      const again = await ok('POST', '/products/import/preview', { headers, rows: lines, updateExisting: true });
      assert.deepEqual(
        [again.summary.unchanged, again.summary.new, again.summary.update, again.summary.invalid],
        [lines.length, 0, 0, 0],
        'the export re-imports unchanged',
      );
    },
  );
});
