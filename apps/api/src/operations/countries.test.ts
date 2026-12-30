import assert from 'node:assert/strict';
import test from 'node:test';
import { countryCodes, currencyOf, leadingCountries } from './countries';
import { documentCompany } from '../documents/documents.service';
import { renderDocumentPdf } from '../documents/pdf-renderer';
import type { PublicDocument } from '../documents/document-model';

test('Country sets the currency: the country table', () => {
  assert.equal(countryCodes.length, 243);
  assert.deepEqual([...leadingCountries], ['AU', 'CA', 'GB', 'US']);
  assert.deepEqual(['AU', 'CA', 'GB', 'US', 'IN', 'IE', 'BG', 'HR', 'JP', 'PA', 'ZZ'].map(currencyOf), [
    'AUD',
    'CAD',
    'GBP',
    'USD',
    'INR',
    'EUR',
    'EUR',
    'EUR',
    'JPY',
    'USD',
    null,
  ]);
  for (const code of countryCodes) assert.match(code, /^[A-Z]{2}$/);
  assert.ok(!countryCodes.includes('AQ'), 'uninhabited territories are left out');
});

test('With a tax ID number and the country set to Australia, invoices say Tax Invoice', async () => {
  const row = {
    name: 'Wattle Gardens',
    email: null,
    phone: null,
    address: null,
    currency: 'AUD',
    timeZone: 'Australia/Sydney',
    website: null,
    keepAddressPrivate: false,
    taxRegistrationName: 'ABN',
    taxRegistrationNumber: '11 222 333 444',
    dateFormat: null,
    timeFormat: null,
  };
  assert.deepEqual(
    [
      documentCompany({ ...row, country: 'AU' }).taxInvoice,
      documentCompany({ ...row, country: 'AU', taxRegistrationNumber: null, taxRegistrationName: null }).taxInvoice,
      documentCompany({ ...row, country: 'NZ' }).taxInvoice,
      documentCompany({ ...row, country: null }).taxInvoice,
    ],
    [true, false, false, false],
  );
  const document: PublicDocument = {
    kind: 'invoice',
    number: 7,
    status: 'ISSUED',
    createdAt: new Date('2026-10-15T08:00:00Z'),
    dueAt: null,
    generatedAt: new Date('2026-10-15T08:00:00Z'),
    paidCents: 0,
    company: documentCompany({ ...row, country: 'AU' }),
    client: { name: 'Rowan', email: null, phone: null, billingAddress: null },
    property: null,
    lineItems: [{ name: 'Garden maintenance', quantity: '1', unitPriceCents: 10000, taxable: true, totalCents: 10000 }],
    subtotalCents: 10000,
    discountCents: 0,
    taxBps: 0,
    taxCents: 0,
    totalCents: 10000,
  };
  // PDFKit writes the Info Title as an indirect string object.
  const title = (pdf: Buffer) => {
    const text = pdf.toString('latin1');
    const ref = /\/Title (\d+) 0 R/.exec(text)?.[1];
    return ref ? (new RegExp(`\\n${ref} 0 obj\\n\\(([^)]*)\\)`).exec(text)?.[1] ?? null) : null;
  };
  assert.equal(title(await renderDocumentPdf(document)), 'Tax Invoice #7');
  assert.equal(
    title(await renderDocumentPdf({ ...document, company: documentCompany({ ...row, country: 'NZ' }) })),
    'Invoice #7',
  );
});
