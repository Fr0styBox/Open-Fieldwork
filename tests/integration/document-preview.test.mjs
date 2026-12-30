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
const password = `Document-preview-verification-${randomUUID()}`;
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
const pages = (bytes) => (bytes.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
/** The PDF's Title and Author, which PDFKit stores as plain strings in the document information. */
function info(bytes) {
  const raw = bytes.toString('latin1');
  const read = (key) => {
    const ref = raw.match(new RegExp(`/${key} (\\d+) 0 R`))?.[1];
    return ref ? raw.match(new RegExp(`\\n${ref} 0 obj\\n\\((.*)\\)\\nendobj`))?.[1] : undefined;
  };
  return { title: read('Title'), author: read('Author') };
}
async function preview(body, cookie = cookies.admin) {
  const response = await fetch(`${base}/settings/document-preview`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    type: response.headers.get('content-type'),
    disposition: response.headers.get('content-disposition'),
    cache: response.headers.get('cache-control'),
    bytes,
  };
}
async function pdf(body) {
  const result = await preview(body);
  assert.equal(result.status, 200, `${JSON.stringify(body)}: ${result.bytes.toString('utf8').slice(0, 300)}`);
  return result.bytes;
}

before(async () => {
  company = await db.company.create({
    data: {
      name: `Document preview verification ${suffix}`,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      address: '12 Garden Road, Pune 411001',
    },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  users = {
    admin: await user('dp-admin', 'ADMIN'),
    office: await user('dp-office', 'OFFICE'),
    field: await user('dp-field', 'FIELD'),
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
    if (server.exitCode !== null) throw new Error(`Document preview API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Document preview API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

// Docs/features/company-settings.md.
test('client document settings live preview', async (t) => {
  await t.test('administrators get a sample quote, invoice and job PDF with the company’s saved details', async () => {
    for (const [kind, title] of [
      ['QUOTE', 'Quote #0'],
      ['INVOICE', 'Invoice #0'],
      ['JOB', 'Job #0'],
    ]) {
      const result = await preview({ kind });
      assert.deepEqual(
        [result.status, result.type, result.disposition, result.cache],
        [200, 'application/pdf', `inline; filename="${kind.toLowerCase()}-preview.pdf"`, 'private, no-store'],
        kind,
      );
      assert.equal(result.bytes.subarray(0, 5).toString('latin1'), '%PDF-');
      assert.deepEqual(info(result.bytes), { title, author: `Document preview verification ${suffix}` });
      assert.equal(pages(result.bytes), 1, `${kind} fits one page`);
    }
  });

  await t.test('unsaved settings shape the sample, and previewing stores nothing', async () => {
    const settings = await ok('GET', '/settings');
    const audits = await db.auditLog.count({ where: { companyId: company.id } });
    assert.equal(
      info(await pdf({ kind: 'QUOTE', documents: { quoteAsEstimate: true } })).title,
      'Estimate #0',
      'the unsaved wording',
    );
    assert.equal(info(await pdf({ kind: 'QUOTE', documents: { quoteAsEstimate: false } })).title, 'Quote #0');
    const plain = await pdf({ kind: 'INVOICE' }),
      stubbed = await pdf({ kind: 'INVOICE', documents: { invoicePaymentStub: true } });
    assert.ok(
      stubbed.length > plain.length + 500,
      `the payment stub adds content (${plain.length} → ${stubbed.length} bytes)`,
    );
    const late = await pdf({ kind: 'INVOICE', documents: { invoiceShowLateStamp: true } }),
      balance = await pdf({ kind: 'INVOICE', documents: { invoiceShowAccountBalance: true } });
    assert.ok(
      late.length > plain.length && balance.length > plain.length,
      'the sample invoice is overdue with a balance, so both show',
    );
    const envelope = await pdf({
      kind: 'QUOTE',
      branding: {
        documentHeaderLayout: 'ENVELOPE_DUAL',
        documentHeaderStyle: 'MODERN',
        documentHeaderColor: '#AA0000',
      },
    });
    assert.notEqual(envelope.length, (await pdf({ kind: 'QUOTE' })).length, 'the unsaved layout changes the drawing');
    assert.deepEqual(await ok('GET', '/settings'), settings, 'the settings are unchanged');
    assert.equal(
      await db.auditLog.count({ where: { companyId: company.id } }),
      audits,
      'previews are not audited changes',
    );
    // What the preview shows is what saving would produce.
    const unsaved = {
      branding: { documentHeaderLayout: 'COMPACT', documentHeaderStyle: 'MODERN', logoSize: 'LARGE' },
      documents: { invoicePaymentStub: true, invoiceShowLateStamp: true },
    };
    const before = await pdf({ kind: 'INVOICE', ...unsaved });
    await ok('PATCH', '/settings', { ...unsaved.branding, ...unsaved.documents });
    const after = await pdf({ kind: 'INVOICE' });
    assert.deepEqual(
      [after.length, pages(after)],
      [before.length, pages(before)],
      'the saved settings draw the same sample',
    );
    await ok('PATCH', '/settings', {
      documentHeaderLayout: 'BASIC',
      documentHeaderStyle: 'CLEAN',
      logoSize: 'MEDIUM',
      invoicePaymentStub: false,
      invoiceShowLateStamp: false,
    });
    assert.equal((await pdf({ kind: 'INVOICE' })).length, plain.length, 'back to the defaults');
  });

  await t.test('only administrators preview, with the settings the settings page accepts', async () => {
    const statuses = async (bodies) =>
      Promise.all(bodies.map(async ([body, cookie]) => (await preview(body, cookie)).status));
    assert.deepEqual(
      await statuses([
        [{ kind: 'QUOTE' }, cookies.office],
        [{ kind: 'QUOTE' }, cookies.field],
        [{ kind: 'QUOTE' }, null],
      ]),
      [403, 403, 401],
    );
    assert.deepEqual(
      await statuses(
        [
          [{ kind: 'STATEMENT' }],
          [{}],
          [{ kind: 'QUOTE', extra: true }],
          [{ kind: 'QUOTE', branding: { brandColor: 'red' } }],
          [{ kind: 'QUOTE', branding: { documentHeaderLayout: 'ENVELOPE' } }],
          [{ kind: 'QUOTE', documents: { unknown: true } }],
          [{ kind: 'QUOTE', documents: { quoteDepositText: 'x'.repeat(1001) } }],
          [{ kind: 'INVOICE', documents: { invoicePaymentStub: 'yes' } }],
        ].map(([body]) => [body, cookies.admin]),
      ),
      [400, 400, 400, 400, 400, 400, 400, 400],
    );
  });
});
