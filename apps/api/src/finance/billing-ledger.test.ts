import assert from 'node:assert/strict';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import {
  billingRecipients,
  billingRecipientsForProperties,
  contactCoversProperties,
  propertyScope,
  type BillingClient,
  type BillingContact,
} from '../crm/contact-policy';
import { eligibleReminderRecipients, type ReminderClient } from '../reminders/reminder-policy';
import { renderDocumentPdf } from '../documents/pdf-renderer';
import { invoicePropertyScope, mergeJobInvoices, publicSources } from './billing-ledger';

// Open Fieldwork policy checks for combined-invoice attribution and recipient scope.
const contact = (
  id: string,
  properties: string[] = [],
  extra: Partial<BillingContact> = {},
): BillingContact & { quoteFollowupsEnabled: boolean; invoiceRemindersEnabled: boolean } => ({
  id,
  name: id,
  email: `${id}@example.invalid`,
  active: true,
  isBillingContact: true,
  properties: properties.map((propertyId) => ({ propertyId })),
  quoteFollowupsEnabled: true,
  invoiceRemindersEnabled: true,
  ...extra,
});
const client = (contacts: ReturnType<typeof contact>[]): ReminderClient => ({
  name: 'Synthetic client',
  email: 'primary@example.invalid',
  contacts,
  quoteFollowupsEnabled: true,
  invoiceRemindersEnabled: true,
});

test('source-sum invoices scope recipients to every distinct source property; documents keep their own', () => {
  assert.deepEqual(
    invoicePropertyScope({ pricingMode: 'DOCUMENT', propertyId: 'a', sourceJobs: [{ propertyId: 'b' }] }),
    ['a'],
  );
  assert.deepEqual(invoicePropertyScope({ pricingMode: 'DOCUMENT', propertyId: null, sourceJobs: [] }), [null]);
  assert.deepEqual(
    invoicePropertyScope({
      pricingMode: 'SOURCE_SUM',
      propertyId: null,
      sourceJobs: [{ propertyId: 'a' }, { propertyId: 'b' }, { propertyId: 'a' }],
    }),
    ['a', 'b'],
  );
  assert.deepEqual(
    invoicePropertyScope({
      pricingMode: 'SOURCE_SUM',
      propertyId: null,
      sourceJobs: [{ propertyId: 'a' }, { propertyId: null }],
    }),
    ['a', null],
  );
});

test('a single-property scope reproduces the legacy billing recipient rule exactly', () => {
  const data: BillingClient = client([
    contact('global'),
    contact('a-only', ['a']),
    contact('ab', ['a', 'b']),
    contact('inactive', ['a'], { active: false }),
    contact('not-billing', [], { isBillingContact: false }),
  ]);
  for (const property of ['a', 'b', 'c', null, undefined]) {
    assert.deepEqual(
      billingRecipientsForProperties(data, property),
      billingRecipients(data, property),
      String(property),
    );
    assert.deepEqual(
      billingRecipientsForProperties(data, [property ?? null]),
      billingRecipients(data, property),
      String(property),
    );
  }
});

test('property scope normalization never widens authorization', () => {
  assert.deepEqual(propertyScope(undefined), [null]);
  assert.deepEqual(propertyScope([]), [null]);
  assert.deepEqual(propertyScope('a'), ['a']);
  const scoped = contact('scoped', ['a', 'b']);
  assert.equal(contactCoversProperties(scoped, []), false, 'An empty scope must not authorize property contacts');
  assert.equal(contactCoversProperties(scoped, ['a', 'b']), true);
  assert.equal(contactCoversProperties(scoped, ['a', 'c']), false);
  assert.equal(contactCoversProperties(scoped, ['a', null]), false);
  assert.equal(contactCoversProperties(contact('global'), ['a', null]), true);
});

test('reminder delivery re-checks original recipients against every combined-invoice property', () => {
  const data = client([contact('global'), contact('a-only', ['a']), contact('ab', ['a', 'b'])]);
  const original = [
    { name: 'Synthetic client', email: 'primary@example.invalid', source: 'PRIMARY' as const },
    ...data.contacts.map((row) => ({
      name: row.name,
      email: row.email!,
      source: 'CONTACT' as const,
      contactId: row.id,
    })),
  ];
  assert.deepEqual(
    eligibleReminderRecipients(original, data, 'INVOICE', ['a', 'b']).map((row) => row.contactId ?? row.source),
    ['PRIMARY', 'global', 'ab'],
  );
  assert.deepEqual(
    eligibleReminderRecipients(original, data, 'INVOICE', 'a').map((row) => row.contactId ?? row.source),
    ['PRIMARY', 'global', 'a-only', 'ab'],
  );
  // Later authorization changes can only remove an original recipient, never add one.
  const narrowed = client([contact('global'), contact('a-only', ['a', 'b']), contact('ab', ['a'])]);
  assert.deepEqual(
    eligibleReminderRecipients(
      original.filter((row) => row.contactId !== 'a-only'),
      narrowed,
      'INVOICE',
      ['a', 'b'],
    ).map((row) => row.contactId ?? row.source),
    ['PRIMARY', 'global'],
  );
});

test('job invoice history names each scalar or membership invoice once, newest first', () => {
  const invoice = (id: string, at: string) => ({ id, createdAt: new Date(at) });
  const merged = mergeJobInvoices(
    [invoice('legacy', '2026-01-01T00:00:00Z'), invoice('shared', '2026-03-01T00:00:00Z')],
    [{ invoice: invoice('shared', '2026-03-01T00:00:00Z') }, { invoice: invoice('batch', '2026-02-01T00:00:00Z') }],
  );
  assert.deepEqual(
    merged.map((row) => row.id),
    ['shared', 'batch', 'legacy'],
  );
});

test('public source projection omits internal job, property and charge identifiers', () => {
  const row = {
    id: 'member',
    companyId: 'company',
    clientId: 'client',
    invoiceId: 'invoice',
    jobId: 'job-secret',
    propertyId: 'property-secret',
    jobNumber: 12,
    serviceAddress: { name: 'North', address: '1 Synthetic Road', city: null, postalCode: null } as Prisma.JsonValue,
    snapshotOrigin: 'CREATION',
    subtotalCents: 1000,
    discountCents: 100,
    taxCents: 90,
    totalCents: 990,
    createdAt: new Date(),
    charges: [
      {
        id: 'charge-secret',
        companyId: 'company',
        invoiceId: 'invoice',
        jobId: 'job-secret',
        invoiceJobId: 'member',
        kind: 'FIXED_PERIOD',
        claimKey: null,
        taxBps: 1000,
        periodStart: new Date('2042-01-01T00:00:00Z'),
        periodEnd: new Date('2042-02-01T00:00:00Z'),
        subtotalCents: 1000,
        discountCents: 100,
        taxCents: 90,
        totalCents: 990,
        createdAt: new Date(),
      },
    ],
  };
  const [source] = publicSources([row]);
  const text = JSON.stringify(source);
  for (const hidden of ['job-secret', 'property-secret', 'charge-secret', 'invoiceJobId', 'claimKey'])
    assert.ok(!text.includes(hidden), hidden);
  assert.equal(source.jobNumber, 12);
  assert.equal(source.serviceAddress?.address, '1 Synthetic Road');
  assert.equal(source.charges[0].kind, 'FIXED_PERIOD');
});

test('combined invoice PDFs render every source and reject invalid source amounts', async () => {
  const base = {
    kind: 'invoice' as const,
    number: 41,
    status: 'DRAFT',
    createdAt: new Date('2026-10-15T08:00:00Z'),
    dueAt: null,
    generatedAt: new Date('2026-10-15T08:00:00Z'),
    company: {
      name: 'Greenway Services',
      email: null,
      phone: null,
      address: null,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
    },
    client: { name: 'Synthetic client', email: null, phone: null, billingAddress: null },
    property: null,
    lineItems: [
      { name: 'Service', quantity: '1', unitPriceCents: 1000, taxable: true, totalCents: 1000 },
      { name: 'Exempt', quantity: '1', unitPriceCents: 1000, taxable: false, totalCents: 1000 },
    ],
    subtotalCents: 2000,
    discountCents: 500,
    taxBps: 1000,
    taxCents: 50,
    totalCents: 1550,
    paidCents: 0,
  };
  const source = (
    jobNumber: number,
    address: string,
    amounts: { subtotalCents: number; discountCents: number; taxCents: number; totalCents: number },
  ) => ({
    jobNumber,
    serviceAddress: { name: address, address, city: null, postalCode: null },
    snapshotOrigin: 'CREATION',
    ...amounts,
    charges: [{ kind: 'WHOLE_JOB', taxBps: 1000, periodStart: null, periodEnd: null, ...amounts }],
  });
  const pdf = await renderDocumentPdf({
    ...base,
    sourceJobs: [
      source(7, 'North', { subtotalCents: 1000, discountCents: 500, taxCents: 50, totalCents: 550 }),
      source(8, 'South', { subtotalCents: 1000, discountCents: 0, taxCents: 0, totalCents: 1000 }),
    ],
  });
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1);
  await assert.rejects(
    renderDocumentPdf({
      ...base,
      sourceJobs: [source(7, 'North', { subtotalCents: -1, discountCents: 0, taxCents: 0, totalCents: -1 })],
    }),
    /invalid monetary amounts/,
  );
});
