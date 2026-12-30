import { scheduleFits } from '../finance/progress-policy';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { calculateMoney, includedLine } from '../common/money';
import { id, quoteDocumentSchema } from '../common/validation';
import { depositRequirementInput, requiredDepositCents } from '../finance/deposit-policy';
import { quoteDetailsInput } from './quote-details';

// Optional items may be preselected, the client includes or leaves them out before
// approving, totals cover selected items only, and conversion carries only selected items to the job.
export const quoteSelectionInput = z.object({ selectedItemIds: z.array(id).max(200) }).strict();
/** Quote create/update body: document fields, optional items and an optional required deposit. */
/** Editing an approved quote's accepted terms requires acknowledging that the client's approval is removed. */
/** Salesperson, client message, contract/disclaimer and client view; omitted on update means unchanged. */
export const quoteInputSchema = quoteDocumentSchema
  .extend({
    deposit: depositRequirementInput.optional(),
    acknowledgeApprovalChange: z.boolean().optional(),
    ...quoteDetailsInput,
  })
  .strict();

type StoredLine = {
  id: string;
  name: string;
  quantity: Prisma.Decimal | number | string;
  unitPriceCents: number;
  unitCostCents: number;
  taxable: boolean;
  optional: boolean;
  selected: boolean;
  position: number;
};

/** Required items are always selected; an optional item is preselected unless it says otherwise. */
export function quoteLines<T extends { optional?: boolean; selected?: boolean }>(lines: T[]) {
  return lines.map((line) => ({
    ...line,
    optional: line.optional === true,
    selected: line.optional ? line.selected !== false : true,
  }));
}

/**
 * Recalculates a quote for the optional items the client chose; the tax rate and a fixed discount never change, a
 * percentage discount follows the new subtotal, and a required deposit follows the new total (a percentage of
 * it, or a fixed amount capped at it).
 */
export function planQuoteSelection(
  quote: {
    taxBps: number;
    discountCents: number;
    discountBps?: number | null;
    depositKind: string;
    depositValue: number;
    lineItems: StoredLine[];
    installments?: { position: number; kind: string; value: number }[];
  },
  selectedItemIds: string[],
) {
  const chosen = new Set(selectedItemIds);
  if (chosen.size !== selectedItemIds.length) throw new BadRequestException('Each optional item can be selected once');
  const optionalIds = new Set(quote.lineItems.filter((line) => line.optional).map((line) => line.id));
  if (selectedItemIds.some((itemId) => !optionalIds.has(itemId)))
    throw new BadRequestException("Only this quote's optional items can be selected");
  const lines = [...quote.lineItems].sort((a, b) => a.position - b.position);
  let totals: ReturnType<typeof calculateMoney>;
  try {
    totals = calculateMoney(
      lines.map((line) => ({
        name: line.name,
        quantity: Number(line.quantity),
        unitPriceCents: line.unitPriceCents,
        unitCostCents: line.unitCostCents,
        taxable: line.taxable,
        optional: line.optional,
        selected: line.optional ? chosen.has(line.id) : true,
      })),
      quote.taxBps,
      quote.discountCents,
      quote.discountBps ?? null,
    );
  } catch (error) {
    throw new ConflictException(
      error instanceof Error && error.message === 'Discount exceeds subtotal'
        ? "This selection costs less than the quote's discount. Choose more items or contact the company."
        : 'This selection cannot be priced. Contact the company.',
    );
  }
  // Every installment of the quote's payment schedule must still bill something of the new total.
  if (quote.installments && !scheduleFits(quote.installments, totals.totalCents))
    throw new ConflictException(
      "This selection does not fit the quote's payment schedule. Choose more items or contact the company.",
    );
  return {
    changes: lines
      .filter((line) => line.optional && line.selected !== chosen.has(line.id))
      .map((line) => ({ id: line.id, selected: chosen.has(line.id) })),
    selectedItemIds: lines.filter((line) => line.optional && chosen.has(line.id)).map((line) => line.id),
    subtotalCents: totals.subtotalCents,
    discountCents: totals.discountCents,
    taxCents: totals.taxCents,
    totalCents: totals.totalCents,
    depositCents: requiredDepositCents(quote.depositKind, quote.depositValue, totals.totalCents),
  };
}

/** Persists a planned selection; the database re-checks that the totals equal the selected items. */
export async function applyQuoteSelection(
  tx: Prisma.TransactionClient,
  quoteId: string,
  plan: ReturnType<typeof planQuoteSelection>,
) {
  if (!plan.changes.length) return false;
  for (const change of plan.changes)
    await tx.quoteLineItem.update({ where: { id: change.id }, data: { selected: change.selected } });
  await tx.quote.update({
    where: { id: quoteId },
    data: {
      subtotalCents: plan.subtotalCents,
      discountCents: plan.discountCents,
      taxCents: plan.taxCents,
      totalCents: plan.totalCents,
      depositCents: plan.depositCents,
    },
  });
  return true;
}

/** An approval must include at least one item. */
export function assertApprovable(lines: { optional: boolean; selected: boolean }[]) {
  if (!lines.some(includedLine)) throw new ConflictException('Select at least one item before approving this quote');
}
