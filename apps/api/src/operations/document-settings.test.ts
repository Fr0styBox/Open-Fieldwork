import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import {
  clientInvoiceView,
  documentSettingsFields,
  invoiceOverdue,
  invoiceViewDefaults,
  quoteViewDefaults,
  quoteWords,
} from './document-settings';

const company = {
  quoteShowQuantities: true,
  quoteShowUnitPrices: false,
  quoteShowLineTotals: true,
  quoteShowTotals: true,
  quoteShowSignatureLine: true,
  invoiceShowQuantities: false,
  invoiceShowUnitPrices: true,
  invoiceShowLineTotals: true,
  invoiceShowLateStamp: true,
  invoiceShowAccountBalance: false,
};

test("new quotes and invoices start from the company's client-view defaults", () => {
  assert.deepEqual(quoteViewDefaults(company), {
    showQuantities: true,
    showUnitPrices: false,
    showLineTotals: true,
    showTotals: true,
    showSignatureLine: true,
  });
  assert.deepEqual(invoiceViewDefaults(company), {
    showQuantities: false,
    showUnitPrices: true,
    showLineTotals: true,
    showLateStamp: true,
    showAccountBalance: false,
  });
});

test('Estimate wording, and the deposit language is trimmed and optional', () => {
  assert.deepEqual(quoteWords(true), { one: 'estimate', One: 'Estimate', many: 'estimates', Many: 'Estimates' });
  assert.equal(quoteWords(false).One, 'Quote');
  const settings = z.object(documentSettingsFields).strict();
  assert.equal(
    settings.parse({ quoteDepositText: '  A deposit secures your date.  ' }).quoteDepositText,
    'A deposit secures your date.',
  );
  assert.equal(settings.parse({ quoteDepositText: '  ' }).quoteDepositText, null, 'empty clears it');
  assert.equal(settings.safeParse({ quoteDepositText: 'x'.repeat(1001) }).success, false);
  assert.equal(settings.safeParse({ invoiceShowLateStamp: 'yes' }).success, false);
});

test("An invoice is overdue once its due day has passed in the company's time zone and a balance remains", () => {
  const due = new Date('2026-10-16T18:29:00Z'); // 23:59 on Oct 16 in Kolkata
  const invoice = { status: 'ISSUED', dueAt: due, totalCents: 1000, paidCents: 0 };
  assert.equal(invoiceOverdue(invoice, new Date('2026-10-16T18:00:00Z'), 'Asia/Kolkata'), false, 'still the due day');
  assert.equal(invoiceOverdue(invoice, new Date('2026-10-16T18:31:00Z'), 'Asia/Kolkata'), true, 'the next local day');
  assert.equal(
    invoiceOverdue(
      { ...invoice, status: 'PARTIALLY_PAID', paidCents: 400 },
      new Date('2026-10-20T00:00:00Z'),
      'Asia/Kolkata',
    ),
    true,
  );
  for (const other of [
    { ...invoice, status: 'PAID', paidCents: 1000 },
    { ...invoice, status: 'DRAFT' },
    { ...invoice, status: 'VOID' },
    { ...invoice, dueAt: null },
  ])
    assert.equal(invoiceOverdue(other, new Date('2026-10-20T00:00:00Z'), 'Asia/Kolkata'), false, JSON.stringify(other));
});

test("The client hub withholds what an invoice's client view hides", () => {
  const view = clientInvoiceView({
    id: 'i1',
    showQuantities: false,
    showUnitPrices: true,
    showLineTotals: false,
    lineItems: [{ quantity: '2', unitPriceCents: 500, totalCents: 1000 }],
  });
  assert.deepEqual(view.lineItems, [{ quantity: null, unitPriceCents: 500, totalCents: null }]);
  assert.deepEqual(view.clientView, {
    showQuantities: false,
    showUnitPrices: true,
    showLineTotals: false,
    showTotals: true,
  });
  assert.equal('showQuantities' in view, false);
});
