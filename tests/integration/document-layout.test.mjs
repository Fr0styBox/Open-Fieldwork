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
const password = `Document-layout-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users,
  cookies = {},
  client,
  quote,
  invoice;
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
async function pdf(path, cookie = cookies.admin) {
  const response = await fetch(base + path, { headers: { Origin: origin, Cookie: cookie } });
  assert.equal(response.status, 200, path);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  return Buffer.from(await response.arrayBuffer());
}
const pages = (bytes) => (bytes.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
const lines = [{ name: `Hedge trim ${suffix}`, quantity: 1, unitPriceCents: 4500 }];

before(async () => {
  company = await db.company.create({
    data: {
      name: `Document layout verification ${suffix}`,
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
  users = { admin: await user('dl-admin', 'ADMIN'), office: await user('dl-office', 'OFFICE') };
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
    if (server.exitCode !== null) throw new Error(`Document layout API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Document layout API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
  client = await ok('POST', '/clients', {
    name: `Layout client ${suffix}`,
    email: `dl-client-${suffix}@example.invalid`,
    billingAddress: 'PO Box 9\nPune 411002',
  });
  const field = await ok('POST', '/custom-fields', {
    target: 'CLIENT',
    name: `Gate code ${suffix}`,
    valueType: 'TEXT',
  });
  await ok('PUT', '/custom-fields/values', {
    entityType: 'CLIENT',
    entityId: client.id,
    values: { [field.id]: '2468' },
  });
  quote = await ok('POST', '/quotes', { clientId: client.id, title: `Layout quote ${suffix}`, lineItems: lines });
  invoice = await ok('POST', '/invoices', { clientId: client.id, title: `Layout invoice ${suffix}`, lineItems: lines });
  await ok('POST', `/invoices/${invoice.id}/issue`, {});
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

// Docs/features/company-settings.md.
test('client document layout', async (t) => {
  await t.test(
    "new companies keep today's look; administrators choose the layout, style, footer, client fields and stub",
    async () => {
      const before = await ok('GET', '/settings', undefined, cookies.office);
      assert.deepEqual(
        [
          before.documentHeaderLayout,
          before.documentHeaderStyle,
          before.documentFooterSize,
          before.pdfShowClientCustomFields,
          before.invoicePaymentStub,
        ],
        ['BASIC', 'CLEAN', 'SMALL', false, false],
      );
      const saved = await ok('PATCH', '/settings', {
        documentHeaderLayout: 'ENVELOPE_DUAL',
        documentHeaderStyle: 'MODERN',
        documentFooterSize: 'LARGE',
        pdfShowClientCustomFields: true,
        invoicePaymentStub: true,
      });
      assert.deepEqual(
        [
          saved.documentHeaderLayout,
          saved.documentHeaderStyle,
          saved.documentFooterSize,
          saved.pdfShowClientCustomFields,
          saved.invoicePaymentStub,
        ],
        ['ENVELOPE_DUAL', 'MODERN', 'LARGE', true, true],
      );
      assert.equal((await api('PATCH', '/settings', { documentHeaderLayout: 'BASIC' }, cookies.office)).status, 403);
      assert.deepEqual(
        await Promise.all(
          [
            { documentHeaderLayout: 'ENVELOPE' },
            { documentHeaderStyle: 'modern' },
            { documentFooterSize: 'HUGE' },
            { invoicePaymentStub: 'yes' },
            { pdfShowClientCustomFields: null },
          ].map(async (body) => (await api('PATCH', '/settings', body)).status),
        ),
        [400, 400, 400, 400, 400],
      );
    },
  );

  await t.test(
    'every layout and style renders the quote and invoice PDFs; the stub follows the invoice balance',
    async () => {
      for (const documentHeaderLayout of ['BASIC', 'COMPACT', 'ENVELOPE_SINGLE', 'ENVELOPE_DUAL'])
        for (const documentHeaderStyle of ['CLEAN', 'MODERN']) {
          await ok('PATCH', '/settings', { documentHeaderLayout, documentHeaderStyle, invoicePaymentStub: false });
          assert.equal(
            pages(await pdf(`/quotes/${quote.id}/pdf`)),
            1,
            `${documentHeaderLayout} ${documentHeaderStyle} quote`,
          );
          assert.equal(
            pages(await pdf(`/invoices/${invoice.id}/pdf`, cookies.office)),
            1,
            `${documentHeaderLayout} ${documentHeaderStyle} invoice`,
          );
        }
      // The stub adds its text and lines to an invoice with a balance (on the last page, or a page of its own when the
      // content reaches the stub area); it never changes a quote or a paid invoice.
      const both = async () => ({
        invoice: await pdf(`/invoices/${invoice.id}/pdf`),
        quote: await pdf(`/quotes/${quote.id}/pdf`),
      });
      await ok('PATCH', '/settings', {
        documentHeaderLayout: 'COMPACT',
        documentHeaderStyle: 'CLEAN',
        invoicePaymentStub: false,
      });
      const plain = await both();
      await ok('PATCH', '/settings', { invoicePaymentStub: true });
      const stubbed = await both();
      assert.ok(
        stubbed.invoice.length > plain.invoice.length + 500,
        `the stub adds content (${plain.invoice.length} → ${stubbed.invoice.length} bytes)`,
      );
      assert.equal(pages(stubbed.invoice), 1, 'Compact fits a short invoice and its stub on one page');
      assert.equal(stubbed.quote.length, plain.quote.length, 'quotes never carry a stub');
      await ok('PATCH', '/settings', { documentHeaderLayout: 'ENVELOPE_DUAL' });
      const envelope = await pdf(`/invoices/${invoice.id}/pdf`);
      assert.ok([1, 2].includes(pages(envelope)), 'the dual-window layout keeps the stub on the last page or its own');
      await ok('POST', `/invoices/${invoice.id}/payments`, {
        amountCents: 4500,
        method: 'CASH',
        idempotencyKey: randomUUID(),
      });
      const paidWith = await pdf(`/invoices/${invoice.id}/pdf`);
      await ok('PATCH', '/settings', { invoicePaymentStub: false });
      const paidWithout = await pdf(`/invoices/${invoice.id}/pdf`);
      assert.deepEqual(
        [pages(paidWith), paidWith.length],
        [pages(paidWithout), paidWithout.length],
        'a paid invoice has no stub',
      );
    },
  );

  await t.test('client custom fields appear in the header only when the company shows them', async () => {
    const defaults = {
      documentHeaderLayout: 'BASIC',
      documentHeaderStyle: 'CLEAN',
      documentFooterSize: 'SMALL',
      invoicePaymentStub: false,
      pdfShowClientCustomFields: false,
    };
    await ok('PATCH', '/settings', defaults);
    const hidden = await pdf(`/quotes/${quote.id}/pdf`);
    await ok('PATCH', '/settings', { pdfShowClientCustomFields: true });
    const shown = await pdf(`/quotes/${quote.id}/pdf`);
    // The PDF's text is compressed, so only the direction of the change is checked here; the unit suite checks the fields themselves.
    assert.ok(shown.length > hidden.length, `the field adds text (${hidden.length} → ${shown.length} bytes)`);
    await ok('PATCH', '/settings', defaults);
    assert.equal(
      (await pdf(`/quotes/${quote.id}/pdf`)).length,
      hidden.length,
      'back to the default look, the PDF is the same size',
    );
  });
});
