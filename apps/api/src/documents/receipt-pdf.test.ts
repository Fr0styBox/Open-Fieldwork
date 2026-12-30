import assert from 'node:assert/strict';
import test from 'node:test';
import { methodLabels, renderReceiptPdf, type PaymentReceipt } from './receipt-pdf';

const receipt = (patch: Partial<PaymentReceipt> = {}): PaymentReceipt => ({
  company: {
    name: 'Synthetic Gardens',
    email: 'office@example.invalid',
    phone: '+91 90000 00000',
    address: '12 Lake Road, Pune',
    website: null,
    currency: 'INR',
    timeZone: 'Asia/Kolkata',
    dateFormat: null,
    taxRegistration: 'GSTIN 27AAAAA0000A1Z5',
  },
  client: { name: 'Asha Rao', billingAddress: '4 Hill View, Pune', email: 'asha@example.invalid', phone: null },
  payment: {
    id: 'p1',
    receivedAt: new Date('2026-10-18T05:30:00Z'),
    amountCents: 125050,
    method: 'BANK_TRANSFER',
    reference: 'UTR 1234',
  },
  invoice: {
    number: 42,
    totalCents: 250000,
    paidCents: 125050,
    balanceCents: 124950,
    issuedAt: new Date('2026-10-01T05:30:00Z'),
  },
  received: null,
  refunds: [],
  generatedAt: new Date('2026-10-18T06:00:00Z'),
  ...patch,
});

test('A printable receipt for a payment, with refunds and a payment for several invoices', async () => {
  const plain = await renderReceiptPdf(receipt());
  assert.equal(plain.subarray(0, 5).toString(), '%PDF-');
  assert.ok(plain.length > 3000, 'embedded fonts');
  const detailed = await renderReceiptPdf(
    receipt({
      received: { amountCents: 300000, invoices: [42, 43] },
      refunds: [{ refundedAt: new Date('2026-10-19T05:30:00Z'), amountCents: 5000 }],
      invoice: { number: 42, totalCents: 250000, paidCents: 250000, balanceCents: 0, issuedAt: null },
    }),
  );
  assert.equal(detailed.subarray(0, 5).toString(), '%PDF-');
  assert.deepEqual(
    [methodLabels.CASH, methodLabels.BANK_TRANSFER, methodLabels.OTHER],
    ['Cash', 'Bank transfer', 'Other'],
  );
});
