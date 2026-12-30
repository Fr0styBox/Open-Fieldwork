import { calculateMoney, MoneyLine } from '../common/money';

export interface VisitPriceSnapshot {
  id: string;
  startAt: Date;
  taxBps: number;
  lineItems: MoneyLine[];
}
export function priceVisitCycle(
  visits: VisitPriceSnapshot[],
  discountCents: number,
  discountBps: number | null = null,
) {
  if (!visits.length) throw new Error('Select at least one completed unbilled visit');
  const taxBps = visits[0].taxBps;
  if (visits.some((visit) => visit.taxBps !== taxBps))
    throw new Error('Visits with different tax rates require separate invoices');
  if (visits.some((visit) => !visit.lineItems.length)) throw new Error('Every billed visit must have a price snapshot');
  const lines = visits.flatMap((visit) =>
    visit.lineItems.map((line) => ({
      ...line,
      sourceVisitId: visit.id,
      serviceDate: visit.startAt,
    })),
  );
  if (lines.length > 200) throw new Error('Split this selection into invoices with at most 200 line items');
  // A job's percentage discount applies to each cycle's own subtotal.
  const priced = calculateMoney(lines, taxBps, discountCents, discountBps);
  return {
    ...priced,
    lineItems: priced.lineItems.map((line, index) => ({
      ...line,
      sourceVisitId: lines[index].sourceVisitId,
      serviceDate: lines[index].serviceDate,
    })),
  };
}
export function periodsOverlap(startA: Date, endA: Date, startB: Date, endB: Date) {
  return startA < endB && endA > startB;
}
