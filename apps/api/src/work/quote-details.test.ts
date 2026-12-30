import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { applyDefaultDisclaimer, assertSalesperson, clientQuoteView, resolveQuoteDetails } from './quote-details';
import { quoteInputSchema } from './quote-options';
import { termsChanged, type QuoteSnapshot } from './quote-versions';

const base = {
  clientId: 'client-a',
  title: 'Spring clean-up',
  lineItems: [{ name: 'Garden clean-up', quantity: 1, unitPriceCents: 10000 }],
};
const shown = {
  showQuantities: true,
  showUnitPrices: true,
  showLineTotals: true,
  showTotals: true,
  showSignatureLine: false,
};
// new quotes start from the company's defaults (the disclaimer and the client view).
const defaults = (disclaimer: string | null, view = shown) => ({ disclaimer, view });

test('a new quote starts with the company disclaimer, no salesperson and everything shown', () => {
  assert.deepEqual(resolveQuoteDetails({}, null, defaults('Payment due within 14 days.')), {
    salespersonId: null,
    clientMessage: null,
    disclaimer: 'Payment due within 14 days.',
    ...shown,
  });
  // An explicit empty disclaimer leaves the default out; explicit values win.
  assert.equal(resolveQuoteDetails({ disclaimer: null }, null, defaults('Default')).disclaimer, null);
  assert.deepEqual(
    resolveQuoteDetails({ salespersonId: 'user-b', clientMessage: 'Thanks!', showTotals: false }, null, defaults(null)),
    { salespersonId: 'user-b', clientMessage: 'Thanks!', disclaimer: null, ...shown, showTotals: false },
  );
  // The company defaults decide the view unless the quote says otherwise.
  assert.deepEqual(
    resolveQuoteDetails(
      { showUnitPrices: true },
      null,
      defaults(null, { ...shown, showUnitPrices: false, showSignatureLine: true }),
    ),
    { salespersonId: null, clientMessage: null, disclaimer: null, ...shown, showSignatureLine: true },
  );
});

test('an update keeps details it does not mention and clears those sent empty', () => {
  const current = {
    salespersonId: 'user-a',
    clientMessage: 'Hello',
    disclaimer: 'Terms',
    ...shown,
    showUnitPrices: false,
  };
  assert.deepEqual(resolveQuoteDetails({}, current, defaults('Ignored default')), current);
  assert.deepEqual(
    resolveQuoteDetails({ salespersonId: null, clientMessage: null, showUnitPrices: true }, current, null),
    { ...current, salespersonId: null, clientMessage: null, showUnitPrices: true },
  );
});

test('quote input trims client texts, empties them to null and bounds them', () => {
  const parsed = quoteInputSchema.parse({
    ...base,
    clientMessage: '  Thank you  ',
    disclaimer: '   ',
    salespersonId: 'user-a',
    showQuantities: false,
    applyDisclaimerToFutureQuotes: true,
  });
  assert.equal(parsed.clientMessage, 'Thank you');
  assert.equal(parsed.disclaimer, null);
  assert.equal(parsed.showQuantities, false);
  assert.equal(quoteInputSchema.safeParse({ ...base, clientMessage: 'x'.repeat(4001) }).success, false);
  assert.equal(quoteInputSchema.safeParse({ ...base, disclaimer: 'x'.repeat(5001) }).success, false);
  assert.equal(quoteInputSchema.safeParse({ ...base, disclaimer: 'x'.repeat(5000) }).success, true);
  assert.equal(quoteInputSchema.safeParse({ ...base, showTotals: 'no' }).success, false);
});

test('client texts must be printable on the quote PDF', () => {
  const result = quoteInputSchema.safeParse({ ...base, clientMessage: 'Thanks 😀' });
  assert.equal(result.success, false);
  assert.match(JSON.stringify(result.error?.issues), /cannot print/);
  assert.equal(quoteInputSchema.safeParse({ ...base, clientMessage: 'Zoë García — कविता\nதமிழ்' }).success, true);
});

test('a quote supports up to 100 line items', () => {
  const lines = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ name: `Item ${i + 1}`, quantity: 1, unitPriceCents: 100 }));
  assert.equal(quoteInputSchema.safeParse({ ...base, lineItems: lines(100) }).success, true);
  const over = quoteInputSchema.safeParse({ ...base, lineItems: lines(101) });
  assert.equal(over.success, false);
  assert.match(JSON.stringify(over.error?.issues), /up to 100 line items/);
});

test('the client message and disclaimer are accepted terms; a missing value in an older snapshot reads as none', () => {
  const snapshot = {
    number: 1,
    title: 'T',
    description: null,
    propertyId: null,
    subtotalCents: 10000,
    discountCents: 0,
    taxBps: 0,
    taxCents: 0,
    totalCents: 10000,
    depositKind: 'NONE',
    depositValue: 0,
    depositCents: 0,
    lineItems: [
      {
        name: 'Garden clean-up',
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
    taxBps: 0,
    depositKind: 'NONE',
    depositValue: 0,
    lineItems: [{ name: 'Garden clean-up', quantity: 1, unitPriceCents: 10000, unitCostCents: 0, taxable: true }],
  };
  assert.equal(termsChanged(snapshot, { ...terms, clientMessage: null, disclaimer: null }), false);
  assert.equal(termsChanged(snapshot, { ...terms, clientMessage: 'New message', disclaimer: null }), true);
  assert.equal(
    termsChanged(
      { ...snapshot, clientMessage: 'A', disclaimer: 'B' },
      { ...terms, clientMessage: 'A', disclaimer: 'B' },
    ),
    false,
  );
  assert.equal(
    termsChanged(
      { ...snapshot, clientMessage: 'A', disclaimer: 'B' },
      { ...terms, clientMessage: 'A', disclaimer: 'C' },
    ),
    true,
  );
});

test('the portal projection withholds the amounts the client view hides', () => {
  const quote = {
    id: 'quote-a',
    subtotalCents: 10000,
    discountCents: 500,
    taxCents: 950,
    totalCents: 10450,
    depositCents: 2000,
    lineItems: [{ id: 'line-a', name: 'Clean-up', quantity: '2', unitPriceCents: 5000, totalCents: 10000 }],
  };
  const hidden = clientQuoteView({
    ...quote,
    showQuantities: false,
    showUnitPrices: false,
    showLineTotals: false,
    showTotals: false,
  });
  assert.deepEqual(hidden.lineItems[0], {
    id: 'line-a',
    name: 'Clean-up',
    quantity: null,
    unitPriceCents: null,
    totalCents: null,
  });
  assert.deepEqual(
    [hidden.subtotalCents, hidden.discountCents, hidden.taxCents, hidden.totalCents],
    [null, null, null, null],
  );
  assert.equal(hidden.depositCents, 2000, 'a required deposit stays stated');
  assert.deepEqual(hidden.clientView, {
    showQuantities: false,
    showUnitPrices: false,
    showLineTotals: false,
    showTotals: false,
  });
  assert.equal('showTotals' in hidden, false);
  const partial = clientQuoteView({ ...quote, ...shown, showUnitPrices: false });
  assert.deepEqual(partial.lineItems[0], {
    id: 'line-a',
    name: 'Clean-up',
    quantity: '2',
    unitPriceCents: null,
    totalCents: 10000,
  });
  assert.equal(partial.totalCents, 10450);
  // Unset flags (older callers) show everything.
  assert.equal(clientQuoteView(quote).totalCents, 10450);
});

test('a new salesperson must be an active company user; keeping a deactivated one is allowed', async () => {
  const queries: unknown[] = [];
  const tx = {
    user: {
      findFirst: async (query: { where: { id: string } }) => {
        queries.push(query);
        return query.where.id === 'active-a' ? { id: 'active-a' } : null;
      },
    },
  } as unknown as Prisma.TransactionClient;
  await assertSalesperson(tx, 'company-a', 'active-a');
  assert.deepEqual(queries[0], {
    where: { id: 'active-a', companyId: 'company-a', active: true },
    select: { id: true },
  });
  await assert.rejects(() => assertSalesperson(tx, 'company-a', 'other-company-user'), BadRequestException);
  await assertSalesperson(tx, 'company-a', 'inactive-b', 'inactive-b');
  await assertSalesperson(tx, 'company-a', null, 'inactive-b');
  assert.equal(queries.length, 2);
});

test('only administrators make a quote disclaimer the company default', async () => {
  const updates: unknown[] = [];
  const tx = {
    company: {
      update: async (query: unknown) => {
        updates.push(query);
      },
    },
  } as unknown as Prisma.TransactionClient;
  await assert.rejects(
    () => applyDefaultDisclaimer(tx, { companyId: 'company-a', role: 'OFFICE' }, 'Terms'),
    ForbiddenException,
  );
  assert.equal(updates.length, 0);
  await applyDefaultDisclaimer(tx, { companyId: 'company-a', role: 'ADMIN' }, 'Terms');
  assert.deepEqual(updates, [{ where: { id: 'company-a' }, data: { quoteDisclaimer: 'Terms' } }]);
});
