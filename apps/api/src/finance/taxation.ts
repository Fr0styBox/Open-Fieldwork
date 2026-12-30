import { roundShare } from './progress-policy';
import { taxLines, type TaxComponent } from './taxes';

/**
 * How much of the business's income tax was
 * charged on, and the tax itself, per tax rate, in two views over company-local dates:
 * - Accrual: invoices sent (issued or marked as sent) in the range, with written-off (bad debt) invoices in a section of
 *   their own; voided and draft invoices are left out.
 * - Cash: money received in the range (payments, less refunds, plus deposits), each amount split in the proportions of
 *   the invoice it paid. Deposit credit not applied to an invoice cannot be split, so it is "unallocated".
 * Invoices keep their tax snapshot, so rows follow the snapshot (name, rate and components), not today's tax settings.
 */

export type TaxSnapshot = { taxBps: number; taxName: string | null; taxComponents: unknown };
export type TaxedLine = { totalCents: number; dueCents: number | null; taxable: boolean; chargeId: string | null };
export type TaxedInvoice = TaxSnapshot & {
  pricingMode: string;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  lineItems: TaxedLine[];
  charges: { id: string; discountCents: number }[];
};
export type Amounts = { taxableCents: number; nonTaxableCents: number; taxCents: number; totalCents: number };

/**
 * The value tax is charged on (docs/features/discounts.md): the positive taxable lines, less whatever the document
 * discount and the discount lines leave after using up the positive non-taxable lines first.
 */
export function taxBase(lines: { amountCents: number; taxable: boolean }[], discountCents: number) {
  let taxable = 0,
    nonTaxable = 0,
    lineDiscount = 0;
  for (const line of lines) {
    if (line.amountCents < 0) lineDiscount -= line.amountCents;
    else if (line.taxable) taxable += line.amountCents;
    else nonTaxable += line.amountCents;
  }
  return Math.max(0, taxable - Math.max(0, discountCents + lineDiscount - nonTaxable));
}

/**
 * An invoice's amount before tax split into taxable and non-taxable value, with its tax and total. The base is worked
 * out the way the invoice was priced: a combined invoice charge by charge (each with its own discount), a progress
 * installment from each line's share due on it, any other invoice from its lines and discount. With no rate, nothing
 * is taxable.
 */
export function invoiceAmounts(invoice: TaxedInvoice): Amounts {
  const net = invoice.subtotalCents - invoice.discountCents;
  const amountOf = (line: TaxedLine) => ({
    amountCents: invoice.pricingMode === 'PROGRESS' ? (line.dueCents ?? line.totalCents) : line.totalCents,
    taxable: line.taxable,
  });
  let base = 0;
  if (invoice.taxBps > 0) {
    base =
      invoice.pricingMode === 'SOURCE_SUM' && invoice.charges.length
        ? invoice.charges.reduce(
            (sum, charge) =>
              sum +
              taxBase(
                invoice.lineItems.filter((line) => line.chargeId === charge.id).map(amountOf),
                charge.discountCents,
              ),
            0,
          )
        : taxBase(invoice.lineItems.map(amountOf), invoice.discountCents);
  }
  const taxableCents = Math.min(Math.max(base, 0), Math.max(net, 0));
  return {
    taxableCents,
    nonTaxableCents: net - taxableCents,
    taxCents: invoice.taxCents,
    totalCents: invoice.totalCents,
  };
}

/**
 * The part of an invoice's taxable value, non-taxable value and tax that an amount paid on it (negative for a refund)
 * stands for, in the invoice's proportions (half up). The three parts add up to the amount exactly.
 */
export function shareOf(amountCents: number, invoice: Amounts): Amounts {
  const sign = amountCents < 0 ? -1 : 1,
    amount = Math.abs(amountCents);
  if (invoice.totalCents <= 0)
    return { taxableCents: 0, nonTaxableCents: amountCents, taxCents: 0, totalCents: amountCents };
  const tax = Math.min(amount, roundShare(amount, invoice.taxCents, invoice.totalCents));
  const taxable = Math.min(amount - tax, roundShare(amount, invoice.taxableCents, invoice.totalCents));
  return {
    taxableCents: sign * taxable,
    nonTaxableCents: sign * (amount - tax - taxable),
    taxCents: sign * tax,
    totalCents: amountCents,
  };
}

const percent = (bps: number) => `${(bps / 100).toFixed(4).replace(/\.?0+$/, '')}%`;
function componentsOf(snapshot: TaxSnapshot): TaxComponent[] {
  if (snapshot.taxBps <= 0) return [];
  const stored = Array.isArray(snapshot.taxComponents)
    ? (snapshot.taxComponents as TaxComponent[]).filter(
        (row) => row && typeof row.name === 'string' && Number.isInteger(row.rateBps),
      )
    : [];
  return stored.length ? stored : [{ name: snapshot.taxName ?? 'Tax', rateBps: snapshot.taxBps }];
}
/** The report row a tax snapshot belongs to: "GST (18%)", a custom "Tax (8.25%)", or "No tax". */
export function taxRowOf(snapshot: TaxSnapshot) {
  if (snapshot.taxBps <= 0)
    return { key: 'none', label: 'No tax', taxName: null, taxBps: 0, components: [] as TaxComponent[] };
  const components = componentsOf(snapshot);
  return {
    key: JSON.stringify([snapshot.taxName, snapshot.taxBps, components.map((row) => [row.name, row.rateBps])]),
    label: `${snapshot.taxName ?? 'Tax'} (${percent(snapshot.taxBps)})`,
    taxName: snapshot.taxName,
    taxBps: snapshot.taxBps,
    components,
  };
}

export type TaxRow = ReturnType<typeof taxRowOf> &
  Amounts & { count: number; componentTax: (TaxComponent & { cents: number })[] };
const zero = (): Amounts => ({ taxableCents: 0, nonTaxableCents: 0, taxCents: 0, totalCents: 0 });
function addTo(target: Amounts, amounts: Amounts) {
  target.taxableCents += amounts.taxableCents;
  target.nonTaxableCents += amounts.nonTaxableCents;
  target.taxCents += amounts.taxCents;
  target.totalCents += amounts.totalCents;
}

/** Rows by tax snapshot, each with its components' share of the tax (largest remainders, as on documents). */
export class TaxRows {
  private rows = new Map<string, TaxRow>();
  add(snapshot: TaxSnapshot, amounts: Amounts, count = 1) {
    const shape = taxRowOf(snapshot);
    const row = this.rows.get(shape.key) ?? {
      ...shape,
      ...zero(),
      count: 0,
      componentTax: shape.components.map((component) => ({ ...component, cents: 0 })),
    };
    addTo(row, amounts);
    row.count += count;
    const split = taxLines(Math.abs(amounts.taxCents), shape.components);
    split.forEach((component, index) => {
      row.componentTax[index].cents += Math.sign(amounts.taxCents) * component.cents;
    });
    this.rows.set(shape.key, row);
  }
  /** Highest rate first, named before custom at the same rate, "No tax" last. */
  list(): TaxRow[] {
    return [...this.rows.values()].sort(
      (a, b) =>
        b.taxBps - a.taxBps ||
        Number(a.taxName === null) - Number(b.taxName === null) ||
        a.label.localeCompare(b.label),
    );
  }
  totals(): Amounts & { count: number } {
    const total = { ...zero(), count: 0 };
    for (const row of this.rows.values()) {
      addTo(total, row);
      total.count += row.count;
    }
    return total;
  }
}

/** Accrual statuses: sent and not voided; bad debt is reported apart. */
export const accrualStatuses = ['ISSUED', 'PARTIALLY_PAID', 'PAID', 'BAD_DEBT'] as const;
