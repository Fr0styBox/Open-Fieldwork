import { quoteScheduleView, type QuoteScheduleSource } from '../finance/progress-policy';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { id } from '../common/validation';
import { assertDocumentTextSupported } from '../documents/pdf-renderer';

// The salesperson who sold the work (carried to the job and its invoices), a client message,
// a contract/disclaimer that defaults from the company setting, and the client view: whether the client sees quantities,
// unit prices, line item totals and totals.

/** Printed on the quote PDF, so it must use characters the document fonts support. */
function printable(value: string) {
  try {
    assertDocumentTextSupported(value);
    return true;
  } catch {
    return false;
  }
}
/** Trimmed client-facing text; an empty value clears it. */
export const clientText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} must be ${max} characters or fewer`)
    .refine(printable, `${label} uses characters the quote PDF cannot print`)
    .nullable()
    .optional()
    .transform((value) => (value === '' ? null : value));
export const quoteDisclaimerSetting = clientText(5000, 'The default contract/disclaimer');
export const quoteDetailsInput = {
  salespersonId: id.nullable().optional(),
  clientMessage: clientText(4000, 'The client message'),
  disclaimer: clientText(5000, 'The contract/disclaimer'),
  showQuantities: z.boolean().optional(),
  showUnitPrices: z.boolean().optional(),
  showLineTotals: z.boolean().optional(),
  showTotals: z.boolean().optional(),
  /** A client signature line on the quote PDF. */
  showSignatureLine: z.boolean().optional(),
  /** The disclaimer also replaces the company default for new quotes (administrators). */
  applyDisclaimerToFutureQuotes: z.boolean().optional(),
};

export const clientViewKeys = [
  'showQuantities',
  'showUnitPrices',
  'showLineTotals',
  'showTotals',
  'showSignatureLine',
] as const;
export type ClientView = Record<(typeof clientViewKeys)[number], boolean>;
export type QuoteDetails = ClientView & {
  salespersonId: string | null;
  clientMessage: string | null;
  disclaimer: string | null;
};
type DetailsInput = Partial<{ [K in keyof QuoteDetails]: QuoteDetails[K] | null }>;

/**
 * The details to store. Omitted fields keep the quote's current values; a new quote starts with no salesperson or
 * message, the company's default disclaimer and the company's client-view defaults.
 */
export function resolveQuoteDetails(
  input: DetailsInput,
  current: QuoteDetails | null,
  defaults: { disclaimer: string | null; view: ClientView } | null,
): QuoteDetails {
  const base: QuoteDetails = current ?? {
    salespersonId: null,
    clientMessage: null,
    disclaimer: defaults?.disclaimer ?? null,
    ...(defaults?.view ?? {
      showQuantities: true,
      showUnitPrices: true,
      showLineTotals: true,
      showTotals: true,
      showSignatureLine: false,
    }),
  };
  const pick = <K extends keyof QuoteDetails>(key: K) =>
    input[key] === undefined ? base[key] : (input[key] as QuoteDetails[K]);
  return {
    salespersonId: pick('salespersonId') ?? null,
    clientMessage: pick('clientMessage') ?? null,
    disclaimer: pick('disclaimer') ?? null,
    showQuantities: pick('showQuantities') ?? true,
    showUnitPrices: pick('showUnitPrices') ?? true,
    showLineTotals: pick('showLineTotals') ?? true,
    showTotals: pick('showTotals') ?? true,
    showSignatureLine: pick('showSignatureLine') ?? false,
  };
}

/** A newly chosen salesperson must be an active user of the company; keeping a deactivated one is allowed. */
export async function assertSalesperson(
  tx: Prisma.TransactionClient,
  companyId: string,
  salespersonId: string | null,
  currentId: string | null = null,
) {
  if (!salespersonId || salespersonId === currentId) return;
  const user = await tx.user.findFirst({ where: { id: salespersonId, companyId, active: true }, select: { id: true } });
  if (!user) throw new BadRequestException('The salesperson must be an active user of this company');
}

/** Using a disclaimer for all future quotes changes a company setting, so it is limited to administrators like other settings. */
export async function applyDefaultDisclaimer(
  tx: Prisma.TransactionClient,
  actor: { companyId: string; role: string },
  disclaimer: string | null,
) {
  if (actor.role !== 'ADMIN')
    throw new ForbiddenException('Only administrators can change the default contract/disclaimer');
  await tx.company.update({ where: { id: actor.companyId }, data: { quoteDisclaimer: disclaimer } });
}

type ViewLine = { quantity: unknown; unitPriceCents: number; totalCents: number };
type ViewQuote = Partial<ClientView> & {
  lineItems: ViewLine[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
};
/**
 * Client view for the portal: values the business hides are withheld from the client's data, not just from the page.
 * Hidden values become null; the flags travel with the quote as `clientView`.
 */
export function clientQuoteView<Q extends ViewQuote>(quote: Q) {
  const {
    showQuantities: quantities,
    showUnitPrices: unitPrices,
    showLineTotals: lineTotals,
    showTotals: totals,
    ...rest
  } = quote;
  // The payment schedule is shown with the totals, as amounts of the current total.
  const schedule = 'installments' in quote ? (quote as unknown as QuoteScheduleSource) : null;
  // The client sees how much of the required deposit is paid (deposits recorded and not voided), not the deposits.
  const {
    installments: _installments,
    scheduleDeposit: _scheduleDeposit,
    deposits,
    ...shown
  } = rest as typeof rest & { installments?: unknown; scheduleDeposit?: unknown; deposits?: { amountCents: number }[] };
  // Shown unless switched off.
  const showQuantities = quantities !== false,
    showUnitPrices = unitPrices !== false,
    showLineTotals = lineTotals !== false,
    showTotals = totals !== false;
  return {
    ...(shown as unknown as typeof rest),
    ...(schedule
      ? { quoteSchedule: totals !== false && schedule.installments.length ? quoteScheduleView(schedule) : null }
      : {}),
    ...(deposits ? { depositPaidCents: deposits.reduce((sum, row) => sum + row.amountCents, 0) } : {}),
    clientView: { showQuantities, showUnitPrices, showLineTotals, showTotals },
    lineItems: quote.lineItems.map((line) => ({
      ...line,
      quantity: showQuantities ? line.quantity : null,
      unitPriceCents: showUnitPrices ? line.unitPriceCents : null,
      totalCents: showLineTotals ? line.totalCents : null,
    })),
    subtotalCents: showTotals ? quote.subtotalCents : null,
    discountCents: showTotals ? quote.discountCents : null,
    ...('discountBps' in quote
      ? { discountBps: showTotals ? ((quote as { discountBps?: number | null }).discountBps ?? null) : null }
      : {}),
    taxCents: showTotals ? quote.taxCents : null,
    totalCents: showTotals ? quote.totalCents : null,
  };
}
