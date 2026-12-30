import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { clientText } from '../work/quote-details';

type Tx = Prisma.TransactionClient;

/**
 * Client Document Settings. Administrators choose:
 * - "Estimate" wording for quotes in the client hub, PDFs and emails;
 * - the client-view defaults new quotes start from (quantities, unit prices, line totals, totals and tax, a client
 *   signature line) and new invoices start from (quantities, unit prices, line totals, a late stamp when overdue, the
 *   client's account balance); each document can then change its own view, and changing a default never updates
 *   existing documents;
 * - the deposit language shown on quotes that require a deposit;
 * - a client signature line on job PDFs (when no signature was captured);
 * - the paid date on paid invoice PDFs.
 */
export const documentSettingsFields = {
  quoteAsEstimate: z.boolean().optional(),
  quoteShowQuantities: z.boolean().optional(),
  quoteShowUnitPrices: z.boolean().optional(),
  quoteShowLineTotals: z.boolean().optional(),
  quoteShowTotals: z.boolean().optional(),
  quoteShowSignatureLine: z.boolean().optional(),
  quoteDepositText: clientText(1000, 'The deposit language'),
  jobShowSignatureLine: z.boolean().optional(),
  invoiceShowQuantities: z.boolean().optional(),
  invoiceShowUnitPrices: z.boolean().optional(),
  invoiceShowLineTotals: z.boolean().optional(),
  invoiceShowLateStamp: z.boolean().optional(),
  invoiceShowAccountBalance: z.boolean().optional(),
  invoiceShowPaidDate: z.boolean().optional(),
  invoicePaymentStub: z.boolean().optional(),
};
export const documentSettingsSelect = Object.fromEntries(
  Object.keys(documentSettingsFields).map((key) => [key, true]),
) as { [K in keyof typeof documentSettingsFields]: true };
export type DocumentSettings = {
  [K in keyof typeof documentSettingsFields]-?: K extends 'quoteDepositText' ? string | null : boolean;
};

/** The client view a new quote starts with. */
export const quoteViewDefaults = (
  company: Pick<
    DocumentSettings,
    'quoteShowQuantities' | 'quoteShowUnitPrices' | 'quoteShowLineTotals' | 'quoteShowTotals' | 'quoteShowSignatureLine'
  >,
) => ({
  showQuantities: company.quoteShowQuantities,
  showUnitPrices: company.quoteShowUnitPrices,
  showLineTotals: company.quoteShowLineTotals,
  showTotals: company.quoteShowTotals,
  showSignatureLine: company.quoteShowSignatureLine,
});
/** The client view a new invoice starts with. */
export const invoiceViewDefaults = (
  company: Pick<
    DocumentSettings,
    | 'invoiceShowQuantities'
    | 'invoiceShowUnitPrices'
    | 'invoiceShowLineTotals'
    | 'invoiceShowLateStamp'
    | 'invoiceShowAccountBalance'
  >,
) => ({
  showQuantities: company.invoiceShowQuantities,
  showUnitPrices: company.invoiceShowUnitPrices,
  showLineTotals: company.invoiceShowLineTotals,
  showLateStamp: company.invoiceShowLateStamp,
  showAccountBalance: company.invoiceShowAccountBalance,
});
export const invoiceViewSelect = {
  invoiceShowQuantities: true,
  invoiceShowUnitPrices: true,
  invoiceShowLineTotals: true,
  invoiceShowLateStamp: true,
  invoiceShowAccountBalance: true,
} as const;
/** For every path that creates an invoice: the company's invoice client-view defaults. */
export async function newInvoiceView(tx: Tx, companyId: string) {
  return invoiceViewDefaults(
    await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: invoiceViewSelect }),
  );
}
export const invoiceViewKeys = [
  'showQuantities',
  'showUnitPrices',
  'showLineTotals',
  'showLateStamp',
  'showAccountBalance',
] as const;
export const invoiceViewInput = Object.fromEntries(invoiceViewKeys.map((key) => [key, z.boolean().optional()])) as {
  [K in (typeof invoiceViewKeys)[number]]: z.ZodOptional<z.ZodBoolean>;
};

/** The client-facing words for a quote. */
export function quoteWords(estimate: boolean) {
  return estimate
    ? { one: 'estimate', One: 'Estimate', many: 'estimates', Many: 'Estimates' }
    : { one: 'quote', One: 'Quote', many: 'quotes', Many: 'Quotes' };
}

/** Late stamp: an issued invoice with a balance whose due date has passed (company calendar day). */
export function invoiceOverdue(
  invoice: { status: string; dueAt: Date | null; totalCents: number; paidCents: number },
  now: Date,
  timeZone: string,
) {
  if (
    !['ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) ||
    !invoice.dueAt ||
    invoice.paidCents >= invoice.totalCents
  )
    return false;
  const day = (value: Date) =>
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(value);
  return day(invoice.dueAt) < day(now);
}
export const quoteViewSelect = {
  quoteShowQuantities: true,
  quoteShowUnitPrices: true,
  quoteShowLineTotals: true,
  quoteShowTotals: true,
  quoteShowSignatureLine: true,
} as const;

type ViewLine = { quantity: unknown; unitPriceCents: number; totalCents: number };
/**
 * The client hub shows an invoice's line items as its client view asks. Hidden values are withheld from
 * the client's data, not just from the page; the flags travel as `clientView`.
 */
export function clientInvoiceView<
  I extends { showQuantities: boolean; showUnitPrices: boolean; showLineTotals: boolean; lineItems: ViewLine[] },
>(invoice: I) {
  const { showQuantities, showUnitPrices, showLineTotals, ...rest } = invoice;
  return {
    ...rest,
    clientView: { showQuantities, showUnitPrices, showLineTotals, showTotals: true },
    lineItems: invoice.lineItems.map((line) => ({
      ...line,
      quantity: showQuantities ? line.quantity : null,
      unitPriceCents: showUnitPrices ? line.unitPriceCents : null,
      totalCents: showLineTotals ? line.totalCents : null,
    })),
  };
}
