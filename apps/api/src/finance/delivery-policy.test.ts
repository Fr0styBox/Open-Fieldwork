import assert from 'node:assert/strict';
import test from 'node:test';
import { deliveryGroup, deliveryInputSchema, labelLines, planDelivery } from './delivery-policy';

// Batch delivery groups; the print-never-issues
// and resend rules are recorded in docs/features/invoice-delivery.md.
const todayStart = new Date('2026-10-14T18:30:00.000Z'); // 2026-10-15 00:00 in Asia/Kolkata
const invoice = (
  changes: Partial<{ status: string; totalCents: number; paidCents: number; dueAt: Date | null }> = {},
) => ({ status: 'ISSUED', totalCents: 1000, paidCents: 0, dueAt: null, ...changes });

test('delivery groups follow draft, awaiting payment and past due in company time', () => {
  assert.equal(deliveryGroup(invoice({ status: 'DRAFT' }), todayStart), 'DRAFT');
  assert.equal(deliveryGroup(invoice(), todayStart), 'AWAITING_PAYMENT', 'No due date is never past due');
  assert.equal(
    deliveryGroup(invoice({ dueAt: new Date('2026-10-14T06:30:00.000Z') }), todayStart),
    'PAST_DUE',
    'Due yesterday local time',
  );
  assert.equal(
    deliveryGroup(invoice({ dueAt: new Date('2026-10-15T06:30:00.000Z') }), todayStart),
    'AWAITING_PAYMENT',
    'Due today is not yet past due',
  );
  assert.equal(
    deliveryGroup(
      invoice({ status: 'PARTIALLY_PAID', paidCents: 400, dueAt: new Date('2026-10-01T06:30:00.000Z') }),
      todayStart,
    ),
    'PAST_DUE',
  );
  for (const changes of [
    { status: 'PAID', paidCents: 1000 },
    { status: 'VOID' },
    { status: 'ISSUED', paidCents: 1000 },
  ])
    assert.equal(deliveryGroup(invoice(changes), todayStart), null);
});

test('planning separates issue-and-email, re-send, print and explicit skips', () => {
  assert.deepEqual(planDelivery('EMAIL', 'DRAFT', 2), { outcome: 'ISSUE_AND_EMAIL', reason: null });
  assert.deepEqual(planDelivery('EMAIL', 'PAST_DUE', 1), { outcome: 'EMAIL', reason: null });
  assert.deepEqual(planDelivery('EMAIL', 'AWAITING_PAYMENT', 0), { outcome: 'SKIP', reason: 'NO_EMAIL_RECIPIENTS' });
  assert.deepEqual(
    planDelivery('EMAIL', 'DRAFT', 101),
    { outcome: 'SKIP', reason: 'TOO_MANY_RECIPIENTS' },
    'A draft is not issued when its original send would be rejected',
  );
  assert.deepEqual(planDelivery('EMAIL', 'DRAFT', 100), { outcome: 'ISSUE_AND_EMAIL', reason: null });
  assert.deepEqual(planDelivery('EMAIL', null, 3), { outcome: 'SKIP', reason: 'NOT_DELIVERABLE_STATUS' });
  assert.deepEqual(
    planDelivery('PRINT', 'AWAITING_PAYMENT', 0),
    { outcome: 'PRINT', reason: null },
    'Print needs no email recipient',
  );
  assert.deepEqual(planDelivery('PRINT', 'DRAFT', 3), { outcome: 'SKIP', reason: 'DRAFT_NOT_PRINTABLE' });
  assert.deepEqual(planDelivery('PRINT', null, 0), { outcome: 'SKIP', reason: 'NOT_DELIVERABLE_STATUS' });
});

test('labels use the client name and non-empty billing address lines only', () => {
  assert.deepEqual(labelLines({ name: ' Cedar Clinic ', billingAddress: '30 Synthetic Road\r\n\r\n  Pune 411001 ' }), [
    'Cedar Clinic',
    '30 Synthetic Road',
    'Pune 411001',
  ]);
  assert.equal(labelLines({ name: 'No address', billingAddress: null }), null);
  assert.equal(labelLines({ name: 'Blank address', billingAddress: ' \n  ' }), null);
});

test('delivery input is method-specific, bounded and duplicate-free', () => {
  const ids = ['inv1', 'inv2'];
  assert.deepEqual(deliveryInputSchema.parse({ method: 'EMAIL', invoiceIds: ids }), {
    method: 'EMAIL',
    attachPdf: false,
    invoiceIds: ids,
  });
  assert.equal(
    deliveryInputSchema.safeParse({ method: 'PRINT', labelFormat: 'AVERY_5160', invoiceIds: ids }).success,
    true,
  );
  for (const invalid of [
    { method: 'PRINT', invoiceIds: ids },
    { method: 'PRINT', labelFormat: 'AVERY_5160', attachPdf: true, invoiceIds: ids },
    { method: 'EMAIL', labelFormat: 'AVERY_5160', invoiceIds: ids },
    { method: 'EMAIL', invoiceIds: ['inv1', 'inv1'] },
    { method: 'EMAIL', invoiceIds: [] },
    { method: 'EMAIL', invoiceIds: Array.from({ length: 101 }, (_, index) => `inv${index}`) },
    { method: 'FAX', invoiceIds: ids },
  ])
    assert.equal(deliveryInputSchema.safeParse(invalid).success, false, JSON.stringify(invalid).slice(0, 80));
});
