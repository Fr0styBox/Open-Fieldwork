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
const password = `Insights-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
const DAY = 86_400_000;
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  users,
  clients = {},
  invoices = {},
  quote,
  source;
async function api(method, path, body, cookie = adminCookie) {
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
async function ok(method, path, body, cookie = adminCookie) {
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
// Company-local (Asia/Kolkata) calendar dates.
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const shift = (day, count) => {
  const value = new Date(`${day}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
};
const yearEarlier = (day) => {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y - 1, m, 0)).getUTCDate();
  return `${y - 1}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
};
const localMonth = Number(today.slice(5, 7));
// 06:00 UTC is 11:30 in Kolkata, safely inside the local day.
const midday = (day) => new Date(`${day}T06:00:00Z`);
const sent = async (clientId, unitPriceCents, { taxBps = 0, discountCents = 0 } = {}) => {
  const invoice = await ok('POST', '/invoices', {
    clientId,
    title: 'Work',
    taxBps,
    discountCents,
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents }],
  });
  return ok('POST', `/invoices/${invoice.id}/mark-sent`, {});
};
const routes = [
  '/insights/overview',
  '/insights/revenue',
  '/insights/revenue-by-lead-source',
  '/insights/cashflow',
  '/insights/lead-conversion',
];

before(async () => {
  company = await db.company.create({
    data: { name: `Insights verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Insights isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, outsider] = await Promise.all([
    user('in-admin', 'ADMIN'),
    user('in-office', 'OFFICE'),
    user('in-field', 'FIELD'),
    user('in-outsider', 'ADMIN', foreign.id),
  ]);
  users = { admin, office, field, outsider };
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
    if (server.exitCode !== null) throw new Error(`Insights API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Insights API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  source = await ok('POST', '/lead-sources', { name: `Referral ${suffix}` });
  clients.asha = await ok('POST', '/clients', {
    name: `Asha ${suffix}`,
    email: `asha-${suffix}@example.invalid`,
    leadSourceId: source.id,
  });
  clients.bo = await ok('POST', '/clients', { name: `Bo ${suffix}`, email: `bo-${suffix}@example.invalid` });
  // A lead from the same day last year.
  clients.cy = await ok('POST', '/clients', { name: `Cy ${suffix}`, email: `cy-${suffix}@example.invalid` });
  await db.client.update({ where: { id: clients.cy.id }, data: { createdAt: midday(yearEarlier(today)) } });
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

test('insights dashboard', async (t) => {
  await t.test(
    'overview: new leads, requests, converted quotes and one-off and recurring jobs against the same dates last year',
    async () => {
      await ok('POST', '/requests', { clientId: clients.asha.id, title: `Survey ${suffix}` });
      quote = await ok('POST', '/quotes', {
        clientId: clients.asha.id,
        title: `Hedges ${suffix}`,
        lineItems: [{ name: 'Hedges', quantity: 1, unitPriceCents: 9000 }],
      });
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'approve' });
      await ok('POST', `/quotes/${quote.id}/convert`, {});
      await ok('POST', '/jobs', {
        clientId: clients.bo.id,
        title: 'Gutter clean',
        lineItems: [{ name: 'Gutters', quantity: 1, unitPriceCents: 4000 }],
      });
      const weekly = await ok('POST', '/jobs', {
        clientId: clients.bo.id,
        title: 'Weekly mowing',
        lineItems: [{ name: 'Mowing', quantity: 1, unitPriceCents: 5000 }],
      });
      await ok('POST', `/jobs/${weekly.id}/recurrence`, {
        startAt: `${shift(today, 30)}T04:30:00Z`,
        endAt: `${shift(today, 30)}T05:30:00Z`,
        frequency: 'WEEKLY',
        occurrences: 2,
        assignedUserIds: [],
      });

      const overview = await ok('GET', '/insights/overview');
      assert.deepEqual(
        [overview.period, overview.from, overview.to, overview.previous],
        [
          'MONTH_TO_DATE',
          `${today.slice(0, 8)}01`,
          today,
          { from: yearEarlier(`${today.slice(0, 8)}01`), to: yearEarlier(today) },
        ],
      );
      assert.deepEqual(
        overview.metrics.map((metric) => [metric.key, metric.value, metric.previous, metric.trendBps]),
        [
          ['newLeads', 2, 1, 10000],
          ['newRequests', 1, 0, null],
          ['convertedQuotes', 1, 0, null],
          ['newOneOffJobs', 2, 0, null],
          ['newRecurringJobs', 1, 0, null],
        ],
      );
      assert.equal(overview.metrics[0].label, 'New leads');
      const custom = await ok('GET', `/insights/overview?from=${today}&to=${today}`);
      assert.deepEqual([custom.period, custom.metrics.map((metric) => metric.value)], ['CUSTOM', [2, 1, 1, 2, 1]]);
      const lastMonth = await ok('GET', '/insights/overview?period=LAST_MONTH');
      assert.equal(lastMonth.to, shift(`${today.slice(0, 8)}01`, -1));
      assert.deepEqual(
        lastMonth.metrics.map((metric) => metric.value),
        [0, 0, 0, 0, 0],
      );
      for (const query of [
        'from=2026-01-01',
        `period=LAST_MONTH&from=${today}&to=${today}`,
        'from=2026-02-01&to=2026-01-01',
        'period=NEXT_YEAR',
        'from=2026-02-30&to=2026-03-01',
      ])
        assert.equal((await api('GET', `/insights/overview?${query}`)).status, 400, query);
    },
  );

  await t.test(
    'revenue: sent invoices after discounts and before tax, by week or month, with last year for this year',
    async () => {
      invoices.first = await sent(clients.asha.id, 10000, { taxBps: 1800, discountCents: 1000 });
      invoices.bo = await sent(clients.bo.id, 5000, { taxBps: 1800 });
      invoices.late = await sent(clients.asha.id, 2000);
      await ok('POST', '/invoices', {
        clientId: clients.bo.id,
        title: 'Draft',
        lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 70000 }],
      });
      const voided = await sent(clients.bo.id, 40000);
      await ok('POST', `/invoices/${voided.id}/void`, { reason: 'DUPLICATE' });
      invoices.lastYear = await sent(clients.cy.id, 3000);
      await db.invoice.update({
        where: { id: invoices.lastYear.id },
        data: { issuedAt: midday(yearEarlier(today)), dueAt: midday(shift(today, 20)) },
      });

      const year = await ok('GET', '/insights/revenue');
      assert.deepEqual(
        [year.range, year.unit, year.buckets.length, year.buckets[0].start, year.buckets[0].label],
        ['THIS_YEAR', 'MONTH', 12, `${today.slice(0, 4)}-01-01`, `Jan ${today.slice(0, 4)}`],
      );
      assert.deepEqual(
        [
          year.buckets[localMonth - 1].revenueCents,
          year.buckets[localMonth - 1].previousYearCents,
          year.totalCents,
          year.previousYearTotalCents,
        ],
        [16000, 3000, 16000, 3000],
      );
      assert.deepEqual(
        [year.yearToDateCents, year.previousYearToDateCents, year.yearToDateTrendBps],
        [16000, 3000, 43333],
      );
      const weeks = await ok('GET', '/insights/revenue?range=LAST_12_WEEKS');
      assert.deepEqual(
        [
          weeks.unit,
          weeks.buckets.length,
          weeks.buckets[11].revenueCents,
          weeks.totalCents,
          'yearToDateCents' in weeks,
        ],
        ['WEEK', 12, 16000, 16000, false],
      );
      assert.ok(
        weeks.buckets[11].start <= today && shift(weeks.buckets[11].start, 7) > today,
        'the last week holds today',
      );
      const twoYears = await ok('GET', '/insights/revenue?range=LAST_YEAR_TO_DATE');
      assert.deepEqual(
        [twoYears.buckets.length, twoYears.buckets[0].start, twoYears.totalCents],
        [12 + localMonth, `${Number(today.slice(0, 4)) - 1}-01-01`, 19000],
      );
      assert.equal((await api('GET', '/insights/revenue?range=FOREVER')).status, 400);
    },
  );

  await t.test(
    'revenue by lead source: first invoices of leads from the last 90 days, matching the lead source report',
    async () => {
      const insight = await ok('GET', '/insights/revenue-by-lead-source');
      assert.deepEqual([insight.from, insight.to, insight.totalCents], [shift(today, -89), today, 10620 + 5900]);
      assert.deepEqual(
        insight.sources.map((row) => [row.name, row.cents, row.leads, row.shareBps]),
        [
          [`Referral ${suffix}`, 10620, 1, 6429],
          ['No lead source', 5900, 1, 3571],
        ],
      );
      const report = await ok('GET', `/reports/lead-sources?from=${insight.from}&to=${insight.to}`);
      assert.deepEqual(
        insight.sources.map((row) => row.cents),
        report.rows.filter((row) => row.invoiceValueCents > 0).map((row) => row.invoiceValueCents),
      );
      assert.equal(insight.totalCents, report.totals.invoiceValueCents);
    },
  );

  await t.test('cashflow: receivables, projected income, invoice payment time and payment methods', async () => {
    await db.invoice.update({ where: { id: invoices.first.id }, data: { dueAt: midday(shift(today, 3)) } });
    await db.invoice.update({ where: { id: invoices.late.id }, data: { dueAt: midday(shift(today, -1)) } });
    await db.invoice.update({ where: { id: invoices.bo.id }, data: { issuedAt: new Date(Date.now() - 5 * DAY) } });
    await ok('POST', `/invoices/${invoices.bo.id}/payments`, {
      amountCents: 5900,
      method: 'CASH',
      idempotencyKey: randomUUID(),
    });
    await ok('POST', `/clients/${clients.asha.id}/deposits`, {
      amountCents: 500,
      method: 'CARD',
      idempotencyKey: randomUUID(),
    });

    const cash = await ok('GET', '/insights/cashflow');
    assert.deepEqual([cash.receivables.clients, cash.receivables.totalCents], [2, 12120 + 3000]);
    assert.deepEqual(
      cash.receivables.top.map((row) => [row.name, row.balanceCents, row.lateCents]),
      [
        [`Asha ${suffix}`, 12120, 2000],
        [`Cy ${suffix}`, 3000, 0],
      ],
    );
    const balances = await ok('GET', '/reports/client-balances?show=OWING');
    assert.deepEqual(
      [balances.overview.owing.count, balances.overview.owing.totalCents],
      [cash.receivables.clients, cash.receivables.totalCents],
      'the client balance summary agrees',
    );
    assert.deepEqual(cash.projectedIncome, { from: today, to: shift(today, 6), invoices: 1, balanceCents: 10620 });
    const none = { averageDays: null, invoices: 0, previousAverageDays: null, previousInvoices: 0 };
    assert.deepEqual(
      cash.paymentTime,
      {
        averageDays: 5,
        invoices: 1,
        previousAverageDays: null,
        previousInvoices: 0,
        residential: { ...none, averageDays: 5, invoices: 1 },
        commercial: none,
      },
      'clients with a single name are residential',
    );
    assert.deepEqual(
      [cash.paymentMethods.period, cash.paymentMethods.from, cash.paymentMethods.collectedCents],
      ['LAST_30_DAYS', shift(today, -29), 6400],
    );
    assert.deepEqual(
      cash.paymentMethods.methods.map((row) => [row.method, row.label, row.cents, row.shareBps]),
      [
        ['CASH', 'Cash', 5900, 9219],
        ['CARD', 'Card', 500, 781],
      ],
    );
    const yesterday = await ok('GET', `/insights/cashflow?from=${shift(today, -1)}&to=${shift(today, -1)}`);
    assert.deepEqual(
      [yesterday.paymentMethods.period, yesterday.paymentMethods.collectedCents, yesterday.paymentMethods.methods],
      ['CUSTOM', 0, []],
    );
    assert.equal((await api('GET', `/insights/cashflow?period=YEAR_TO_DATE&from=${today}&to=${today}`)).status, 400);
  });

  await t.test(
    'lead conversion: conversion and quote approval times in whole days, and the 90-day funnel',
    async () => {
      // Asha converted when her quote was approved; Bo when his first invoice was sent (five days ago, before his jobs).
      const approved = await db.quote.findUniqueOrThrow({ where: { id: quote.id }, select: { approvedAt: true } });
      const boSent = await db.invoice.findUniqueOrThrow({ where: { id: invoices.bo.id }, select: { issuedAt: true } });
      await db.client.update({
        where: { id: clients.asha.id },
        data: { createdAt: new Date(approved.approvedAt.getTime() - 4 * DAY) },
      });
      await db.client.update({
        where: { id: clients.bo.id },
        data: { createdAt: new Date(boSent.issuedAt.getTime() - 2 * DAY) },
      });
      const leads = await ok('GET', '/insights/lead-conversion');
      assert.deepEqual(leads.conversionTime, {
        averageDays: 3,
        clients: 2,
        previousAverageDays: null,
        previousClients: 0,
      });
      assert.deepEqual(leads.quoteApprovalTime, {
        averageDays: 0,
        quotes: 1,
        previousAverageDays: null,
        previousQuotes: 0,
      });
      assert.deepEqual(leads.funnel, { from: shift(today, -89), to: today, leads: 2, withSentQuote: 1, withJob: 2 });
    },
  );

  await t.test('office users with Reports and administrators; another company sees only its own', async () => {
    for (const route of routes) {
      assert.equal((await api('GET', route, undefined, officeCookie)).status, 200, `office ${route}`);
      assert.equal((await api('GET', route, undefined, fieldCookie)).status, 403, `field ${route}`);
      assert.equal((await api('GET', route, undefined, null)).status, 401, `signed out ${route}`);
    }
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'VIEWER' });
    try {
      for (const route of routes)
        assert.equal((await api('GET', route, undefined, officeCookie)).status, 403, `viewer ${route}`);
    } finally {
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    }
    const [overview, revenue, cash] = await Promise.all(
      ['/insights/overview', '/insights/revenue', '/insights/cashflow'].map((route) =>
        ok('GET', route, undefined, foreignCookie),
      ),
    );
    assert.deepEqual(
      [
        overview.metrics.map((metric) => metric.value),
        revenue.totalCents,
        cash.receivables.clients,
        cash.paymentMethods.collectedCents,
      ],
      [[0, 0, 0, 0, 0], 0, 0, 0],
    );
  });
});
