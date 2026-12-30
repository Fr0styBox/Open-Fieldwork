import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  documentTax,
  snapshotData,
  snapshotOf,
  storedSnapshot,
  taxCreateInput,
  taxLines,
  taxUpdateInput,
  taxView,
} from './taxes';
import { renderDocumentPdf } from '../documents/pdf-renderer';
import type { PublicDocument } from '../documents/document-model';
import { termsChanged, type QuoteSnapshot } from '../work/quote-versions';

const rate = (id: string, name: string, rateBps: number) => ({
  id,
  name,
  kind: 'RATE' as const,
  rateBps,
  archived: false,
  members: [],
});
const group = {
  id: 'both',
  name: 'GST + PST',
  kind: 'GROUP' as const,
  rateBps: null,
  archived: false,
  members: [
    { position: 0, rate: { id: 'gst', name: 'GST', rateBps: 500 } },
    { position: 1, rate: { id: 'pst', name: 'PST', rateBps: 700 } },
  ],
};

test("a group's rate is the sum of its rates, each kept as a component", () => {
  assert.deepEqual(snapshotOf(group), {
    taxBps: 1200,
    taxName: 'GST + PST',
    taxComponents: [
      { name: 'GST', rateBps: 500 },
      { name: 'PST', rateBps: 700 },
    ],
  });
  assert.deepEqual(snapshotOf(rate('gst', 'GST', 500)), {
    taxBps: 500,
    taxName: 'GST',
    taxComponents: [{ name: 'GST', rateBps: 500 }],
  });
  const view = taxView(group, 'both');
  assert.deepEqual(
    [view.rateBps, view.isDefault, view.members.map((member) => member.id)],
    [1200, true, ['gst', 'pst']],
  );
});

test('component amounts add up exactly to the rounded tax', () => {
  assert.deepEqual(
    taxLines(1275, [
      { name: 'GST', rateBps: 500 },
      { name: 'PST', rateBps: 700 },
    ]).map((line) => line.cents),
    [531, 744],
  );
  assert.deepEqual(
    taxLines(1, [
      { name: 'A', rateBps: 500 },
      { name: 'B', rateBps: 500 },
    ]).map((line) => line.cents),
    [1, 0],
    'ties go to the first rate',
  );
  assert.deepEqual(
    taxLines(100, [
      { name: 'A', rateBps: 333 },
      { name: 'B', rateBps: 333 },
      { name: 'C', rateBps: 334 },
    ]).map((line) => line.cents),
    [33, 33, 34],
  );
  assert.deepEqual(
    taxLines(0, [{ name: 'Zero', rateBps: 0 }]).map((line) => line.cents),
    [0],
  );
  for (const cents of [1, 7, 999, 123457]) {
    const lines = taxLines(cents, [
      { name: 'A', rateBps: 500 },
      { name: 'B', rateBps: 700 },
      { name: 'C', rateBps: 125 },
    ]);
    assert.equal(
      lines.reduce((sum, line) => sum + line.cents, 0),
      cents,
    );
  }
});

test('tax input: rates, groups of 2-10 rates, and updates', () => {
  assert.equal(taxCreateInput.safeParse({ name: ' GST ', rateBps: 500 }).success, true);
  assert.equal(taxCreateInput.safeParse({ name: 'Both', memberIds: ['a', 'b'] }).success, true);
  for (const invalid of [
    { name: '', rateBps: 5 },
    { name: 'Over', rateBps: 10001 },
    { name: 'One', memberIds: ['a'] },
    { name: 'Mixed', rateBps: 5, memberIds: ['a', 'b'] },
    { name: 'x'.repeat(61), rateBps: 5 },
  ])
    assert.equal(taxCreateInput.safeParse(invalid).success, false, JSON.stringify(invalid).slice(0, 40));
  assert.equal(taxUpdateInput.safeParse({}).success, false);
  assert.equal(taxUpdateInput.safeParse({ archived: true }).success, true);
});

test('documents take a named tax, a custom rate, or keep their snapshot', async () => {
  const tx = {
    tax: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        where.id === 'both' ? group : where.id === 'old' ? { ...rate('old', 'Old', 300), archived: true } : null,
    },
  } as unknown as Prisma.TransactionClient;
  assert.deepEqual(
    await documentTax(tx, 'co', { taxId: 'both', taxBps: 0 }),
    snapshotOf(group),
    'a named tax wins over taxBps',
  );
  assert.deepEqual(await documentTax(tx, 'co', { taxBps: 800 }), { taxBps: 800, taxName: null, taxComponents: null });
  const current = {
    taxBps: 1200,
    taxName: 'GST + PST',
    taxComponents: [
      { name: 'GST', rateBps: 500 },
      { name: 'PST', rateBps: 700 },
    ],
  };
  assert.equal(await documentTax(tx, 'co', {}, current), current, 'a partial job edit keeps the snapshot');
  assert.deepEqual(await documentTax(tx, 'co', { taxId: null }, current), {
    taxBps: 0,
    taxName: null,
    taxComponents: null,
  });
  await assert.rejects(
    () => documentTax(tx, 'co', { taxId: 'old' }),
    BadRequestException,
    'archived taxes cannot be chosen',
  );
  await assert.rejects(() => documentTax(tx, 'co', { taxId: 'other-company' }), BadRequestException);
  assert.deepEqual(snapshotData({ taxBps: 0, taxName: null, taxComponents: null }), {
    taxName: null,
    taxComponents: Prisma.DbNull,
  });
  assert.deepEqual(
    storedSnapshot({ taxBps: 1200, taxName: 'GST + PST', taxComponents: current.taxComponents }),
    current,
  );
});

test('the named tax is part of the accepted terms; older snapshots read as custom rates', () => {
  const snapshot = {
    number: 1,
    title: 'T',
    description: null,
    propertyId: null,
    subtotalCents: 10000,
    discountCents: 0,
    discountBps: null,
    taxBps: 1200,
    taxName: 'GST + PST',
    taxComponents: [
      { name: 'GST', rateBps: 500 },
      { name: 'PST', rateBps: 700 },
    ],
    taxCents: 1200,
    totalCents: 11200,
    depositKind: 'NONE',
    depositValue: 0,
    depositCents: 0,
    lineItems: [
      {
        name: 'Service',
        quantity: '1',
        unitPriceCents: 10000,
        unitCostCents: 0,
        taxable: true,
        optional: false,
        selected: true,
        totalCents: 10000,
        position: 0,
      },
    ],
  } as unknown as QuoteSnapshot;
  const terms = {
    description: null,
    discountCents: 0,
    discountBps: null,
    taxBps: 1200,
    depositKind: 'NONE',
    depositValue: 0,
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 10000, unitCostCents: 0, taxable: true }],
  };
  assert.equal(
    termsChanged(snapshot, { ...terms, taxName: 'GST + PST', taxComponents: snapshot.taxComponents }),
    false,
  );
  assert.equal(
    termsChanged(snapshot, { ...terms, taxName: null, taxComponents: null }),
    true,
    'the same rate as a custom rate is a different term',
  );
  const older = { ...snapshot, taxName: undefined, taxComponents: undefined } as unknown as QuoteSnapshot;
  assert.equal(termsChanged(older, { ...terms, taxName: null, taxComponents: null }), false);
});

test('PDFs show each rate of a named tax with amounts that add up', async () => {
  const base: PublicDocument = {
    kind: 'invoice',
    number: 7,
    status: 'ISSUED',
    createdAt: new Date('2026-10-15T08:00:00Z'),
    dueAt: null,
    generatedAt: new Date('2026-10-15T08:00:00Z'),
    paidCents: 0,
    company: {
      name: 'Greenway',
      email: null,
      phone: null,
      address: null,
      currency: 'CAD',
      timeZone: 'America/Toronto',
    },
    client: { name: 'Rowan', email: null, phone: null, billingAddress: null },
    property: null,
    lineItems: [{ name: 'Service', quantity: '1', unitPriceCents: 10625, taxable: true, totalCents: 10625 }],
    subtotalCents: 10625,
    discountCents: 0,
    taxBps: 1200,
    taxCents: 1275,
    totalCents: 11900,
  };
  const custom = await renderDocumentPdf(base);
  const named = await renderDocumentPdf({
    ...base,
    taxComponents: [
      { name: 'GST', rateBps: 500 },
      { name: 'PST', rateBps: 700 },
    ],
  });
  assert.ok(named.length > custom.length, 'two component rows replace the single tax row');
  assert.equal((named.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1);
});
