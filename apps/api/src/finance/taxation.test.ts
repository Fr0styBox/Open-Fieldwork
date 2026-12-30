import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateMoney } from '../common/money';
import { invoiceAmounts, shareOf, taxBase, TaxRows, taxRowOf, type TaxedInvoice } from './taxation';

const invoice = (overrides: Partial<TaxedInvoice>): TaxedInvoice => ({
  pricingMode: 'DOCUMENT',
  taxBps: 1000,
  taxName: null,
  taxComponents: null,
  subtotalCents: 0,
  discountCents: 0,
  taxCents: 0,
  totalCents: 0,
  lineItems: [],
  charges: [],
  ...overrides,
});

test('Taxation report: the taxable base is the one tax was charged on, discounts using non-taxable value first', () => {
  // docs/features/discounts.md example: ₹100 taxable, 2 × ₹10 exempt and a ₹30 discount line at 10%: base ₹90, tax ₹9.
  assert.equal(
    taxBase(
      [
        { amountCents: 10000, taxable: true },
        { amountCents: 2000, taxable: false },
        { amountCents: -3000, taxable: true },
      ],
      0,
    ),
    9000,
  );
  assert.equal(
    taxBase(
      [
        { amountCents: 5000, taxable: true },
        { amountCents: 5000, taxable: false },
      ],
      6000,
    ),
    4000,
    'a document discount uses the non-taxable value first',
  );
  assert.equal(taxBase([{ amountCents: 1000, taxable: true }], 5000), 0, 'never below zero');
  // Every combination calculateMoney prices reproduces its tax from the recomputed base.
  const cases: [Parameters<typeof calculateMoney>[0], number, number, number | null][] = [
    [
      [
        { name: 'a', quantity: 3, unitPriceCents: 3333, taxable: true },
        { name: 'b', quantity: 1, unitPriceCents: 1999, taxable: false },
      ],
      1800,
      0,
      null,
    ],
    [
      [
        { name: 'a', quantity: 1.5, unitPriceCents: 12345, taxable: true },
        { name: 'b', quantity: 2, unitPriceCents: 999, taxable: false },
        { name: 'off', quantity: 1, unitPriceCents: -2500 },
      ],
      825,
      1500,
      null,
    ],
    [[{ name: 'a', quantity: 7, unitPriceCents: 1111, taxable: true }], 1300, 0, 1250],
    [
      [
        { name: 'a', quantity: 1, unitPriceCents: 500, taxable: false },
        { name: 'b', quantity: 1, unitPriceCents: 501, taxable: true },
      ],
      2000,
      700,
      null,
    ],
  ];
  for (const [lines, bps, discount, discountBps] of cases) {
    const priced = calculateMoney(lines, bps, discount, discountBps);
    const base = taxBase(
      priced.lineItems.map((line) => ({ amountCents: line.totalCents, taxable: line.taxable !== false })),
      priced.discountCents,
    );
    assert.equal(Number((BigInt(base) * BigInt(bps) + 5000n) / 10000n), priced.taxCents, JSON.stringify(lines));
  }
});

test('An invoice splits into taxable and non-taxable value whatever way it was priced', () => {
  const document = invoice({
    subtotalCents: 12000,
    taxCents: 900,
    totalCents: 12900,
    lineItems: [
      { totalCents: 10000, dueCents: null, taxable: true, chargeId: null },
      { totalCents: 2000, dueCents: null, taxable: false, chargeId: null },
      { totalCents: -3000, dueCents: null, taxable: true, chargeId: null },
      { totalCents: 3000, dueCents: null, taxable: true, chargeId: null },
    ],
  });
  assert.deepEqual(invoiceAmounts(document), {
    taxableCents: 9000 + 3000,
    nonTaxableCents: 0,
    taxCents: 900,
    totalCents: 12900,
  });
  // A combined invoice: each charge has its own discount; they are never pooled.
  const combined = invoice({
    pricingMode: 'SOURCE_SUM',
    subtotalCents: 16000,
    discountCents: 500,
    taxCents: 1050,
    totalCents: 16550,
    charges: [
      { id: 'c1', discountCents: 500 },
      { id: 'c2', discountCents: 0 },
    ],
    lineItems: [
      { totalCents: 6000, dueCents: null, taxable: true, chargeId: 'c1' },
      { totalCents: 4000, dueCents: null, taxable: false, chargeId: 'c1' },
      { totalCents: 6000, dueCents: null, taxable: true, chargeId: 'c2' },
    ],
  });
  assert.deepEqual(invoiceAmounts(combined), {
    taxableCents: 12000,
    nonTaxableCents: 3500,
    taxCents: 1050,
    totalCents: 16550,
  });
  // A progress installment bills each line's due share.
  const installment = invoice({
    pricingMode: 'PROGRESS',
    subtotalCents: 3000,
    discountCents: 300,
    taxCents: 240,
    totalCents: 2940,
    lineItems: [
      { totalCents: 8000, dueCents: 2400, taxable: true, chargeId: 'i1' },
      { totalCents: 2000, dueCents: 600, taxable: false, chargeId: 'i1' },
    ],
  });
  assert.deepEqual(invoiceAmounts(installment), {
    taxableCents: 2400,
    nonTaxableCents: 300,
    taxCents: 240,
    totalCents: 2940,
  });
  assert.deepEqual(
    invoiceAmounts({ ...document, taxBps: 0, taxCents: 0, totalCents: 12000 }),
    { taxableCents: 0, nonTaxableCents: 12000, taxCents: 0, totalCents: 12000 },
    'no rate, nothing taxable',
  );
});

test("A payment or refund stands for the invoice's proportions, adding up exactly", () => {
  const parts = { taxableCents: 10000, nonTaxableCents: 2000, taxCents: 1800, totalCents: 13800 };
  assert.deepEqual(shareOf(13800, parts), { ...parts });
  assert.deepEqual(shareOf(5000, parts), { taxableCents: 3623, nonTaxableCents: 725, taxCents: 652, totalCents: 5000 });
  assert.deepEqual(
    shareOf(-5000, parts),
    { taxableCents: -3623, nonTaxableCents: -725, taxCents: -652, totalCents: -5000 },
    'a refund mirrors a payment',
  );
  for (const amount of [1, 2, 3, 7, 99, 1001, 13799]) {
    const share = shareOf(amount, parts);
    assert.equal(share.taxableCents + share.nonTaxableCents + share.taxCents, amount);
    assert.ok(share.nonTaxableCents >= 0);
  }
  assert.deepEqual(shareOf(500, { taxableCents: 0, nonTaxableCents: 0, taxCents: 0, totalCents: 0 }), {
    taxableCents: 0,
    nonTaxableCents: 500,
    taxCents: 0,
    totalCents: 500,
  });
});

test("Rows follow the stored tax snapshot and split each row's tax into its components", () => {
  const gst = {
    taxBps: 1800,
    taxName: 'GST',
    taxComponents: [
      { name: 'CGST', rateBps: 900 },
      { name: 'SGST', rateBps: 900 },
    ],
  };
  assert.deepEqual(
    [
      taxRowOf(gst).label,
      taxRowOf({ taxBps: 825, taxName: null, taxComponents: null }).label,
      taxRowOf({ taxBps: 0, taxName: 'GST', taxComponents: null }).label,
    ],
    ['GST (18%)', 'Tax (8.25%)', 'No tax'],
  );
  const rows = new TaxRows();
  rows.add(gst, { taxableCents: 10000, nonTaxableCents: 0, taxCents: 1801, totalCents: 11801 });
  rows.add(gst, { taxableCents: 5000, nonTaxableCents: 500, taxCents: 901, totalCents: 6401 });
  rows.add(
    { taxBps: 1800, taxName: null, taxComponents: null },
    { taxableCents: 100, nonTaxableCents: 0, taxCents: 18, totalCents: 118 },
  );
  rows.add(
    { taxBps: 0, taxName: null, taxComponents: null },
    { taxableCents: 0, nonTaxableCents: 700, taxCents: 0, totalCents: 700 },
  );
  rows.add(gst, { taxableCents: -1000, nonTaxableCents: 0, taxCents: -181, totalCents: -1181 }, 0);
  const list = rows.list();
  assert.deepEqual(
    list.map((row) => [row.label, row.count, row.taxableCents, row.taxCents]),
    [
      ['GST (18%)', 2, 14000, 2521],
      ['Tax (18%)', 1, 100, 18],
      ['No tax', 1, 0, 0],
    ],
  );
  assert.deepEqual(
    list[0].componentTax.map((row) => [row.name, row.cents]),
    [
      ['CGST', 1261],
      ['SGST', 1260],
    ],
  );
  assert.equal(
    list[0].componentTax.reduce((sum, row) => sum + row.cents, 0),
    list[0].taxCents,
  );
  assert.deepEqual(rows.totals(), {
    taxableCents: 14100,
    nonTaxableCents: 1200,
    taxCents: 2539,
    totalCents: 17839,
    count: 4,
  });
});
