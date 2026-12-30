import assert from 'node:assert/strict';
import test from 'node:test';
import { documentPreviewInput, previewBrand, previewDocument, previewSettings } from './document-preview';
import type { DocumentBrand } from './document-model';
import type { DocumentSettings } from '../operations/document-settings';

const saved: DocumentBrand = {
  logo: null,
  logoSize: 'MEDIUM',
  headerColor: '#2F6B4F',
  showCompanyPhone: true,
  showCompanyEmail: true,
  showWebsite: true,
  showClientPhone: false,
  quoteAsEstimate: false,
  quoteDepositText: null,
  jobSignatureLine: false,
  invoicePaidDate: false,
  headerLayout: 'BASIC',
  headerStyle: 'CLEAN',
  footerSize: 'SMALL',
  showClientCustomFields: false,
  paymentStub: false,
};
const settings: DocumentSettings = {
  quoteAsEstimate: false,
  quoteShowQuantities: true,
  quoteShowUnitPrices: true,
  quoteShowLineTotals: true,
  quoteShowTotals: true,
  quoteShowSignatureLine: false,
  quoteDepositText: null,
  jobShowSignatureLine: false,
  invoiceShowQuantities: true,
  invoiceShowUnitPrices: true,
  invoiceShowLineTotals: true,
  invoiceShowLateStamp: false,
  invoiceShowAccountBalance: false,
  invoiceShowPaidDate: false,
  invoicePaymentStub: false,
};
const company = {
  name: 'Greenway',
  email: null,
  phone: null,
  address: null,
  currency: 'INR',
  timeZone: 'Asia/Kolkata',
};

test('Unsaved choices are laid over the saved brand and settings, and only those', () => {
  assert.deepEqual(
    previewBrand(saved, { brandColor: '#2F6B4F', documentHeaderColor: null }),
    saved,
    'nothing unsaved: the saved brand',
  );
  const brand = previewBrand(
    saved,
    { brandColor: '#2F6B4F', documentHeaderColor: null },
    { documentHeaderColor: '#AA0000', documentHeaderLayout: 'ENVELOPE_DUAL', pdfShowClientPhone: true },
    { quoteAsEstimate: true, invoicePaymentStub: true, jobShowSignatureLine: true },
  );
  assert.deepEqual(
    [
      brand.headerColor,
      brand.headerLayout,
      brand.showClientPhone,
      brand.quoteAsEstimate,
      brand.paymentStub,
      brand.jobSignatureLine,
      brand.logoSize,
    ],
    ['#AA0000', 'ENVELOPE_DUAL', true, true, true, true, 'MEDIUM'],
  );
  assert.equal(
    previewBrand(saved, { brandColor: '#2F6B4F', documentHeaderColor: '#AA0000' }, { documentHeaderColor: null })
      .headerColor,
    '#2F6B4F',
    'clearing the header color falls back to the brand color',
  );
  const merged = previewSettings({ ...settings, extra: 'not a setting' } as DocumentSettings, {
    invoiceShowLateStamp: true,
    quoteDepositText: 'Deposit secures the date.',
  });
  assert.deepEqual(
    [merged.invoiceShowLateStamp, merged.quoteDepositText, merged.quoteShowTotals, 'extra' in merged],
    [true, 'Deposit secures the date.', true, false],
  );
  assert.equal(
    documentPreviewInput.safeParse({
      kind: 'QUOTE',
      documents: { quoteAsEstimate: true },
      branding: { logoSize: 'LARGE' },
    }).success,
    true,
  );
  for (const body of [
    { kind: 'STATEMENT' },
    { kind: 'QUOTE', branding: { brandColor: 'red' } },
    { kind: 'QUOTE', documents: { unknown: true } },
    { kind: 'QUOTE', extra: 1 },
  ])
    assert.equal(documentPreviewInput.safeParse(body).success, false, JSON.stringify(body));
});

test('The sample documents are fixed placeholders with exact totals', () => {
  const now = new Date('2026-10-17T06:00:00Z');
  const quote = previewDocument(
    'quote',
    company,
    { taxBps: 1800, taxComponents: null },
    { ...settings, quoteShowSignatureLine: true },
    'Prices valid for 30 days.',
    now,
  );
  assert.deepEqual(
    [
      quote.number,
      quote.status,
      quote.client.name,
      quote.subtotalCents,
      quote.taxCents,
      quote.totalCents,
      quote.depositCents,
      quote.disclaimer,
      quote.clientView?.showSignatureLine,
    ],
    [0, 'SAMPLE_PREVIEW', 'Sample Client', 24500, 3780, 28280, 5656, 'Prices valid for 30 days.', true],
  );
  const invoice = previewDocument(
    'invoice',
    company,
    {
      taxBps: 1800,
      taxComponents: [
        { name: 'CGST', rateBps: 900 },
        { name: 'SGST', rateBps: 900 },
      ],
    },
    { ...settings, invoiceShowLateStamp: true, invoiceShowAccountBalance: true },
    null,
    now,
  );
  assert.deepEqual(
    [
      invoice.overdue,
      invoice.paidCents,
      invoice.accountBalanceCents,
      invoice.clientView?.showLateStamp,
      invoice.dueAt?.toISOString(),
      invoice.taxComponents?.length,
    ],
    [true, 5000, 28280 - 5000 + 15000, true, '2026-10-02T06:00:00.000Z', 2],
  );
  assert.equal(
    previewDocument('invoice', company, { taxBps: 0, taxComponents: null }, settings, null, now).accountBalanceCents,
    null,
  );
  const job = previewDocument('job', company, { taxBps: 0, taxComponents: null }, settings, null, now);
  assert.deepEqual([job.dueAt, job.taxCents, job.totalCents, job.clientView], [null, 0, 24500, undefined]);
  assert.ok([quote, invoice, job].every((document) => document.client.email?.endsWith('@example.invalid')));
});
