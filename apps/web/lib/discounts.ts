// A document discount is a fixed amount or a percentage of the subtotal (before tax). Pure helpers.
export type DiscountKind = 'AMOUNT' | 'PERCENT';
type Discounted = { discountCents?: number | null; discountBps?: number | null };

/** Editor state for a saved document: a percentage when one is stored, otherwise the fixed amount in currency units. */
export function discountState(record: Discounted | null | undefined): { kind: DiscountKind; value: number } {
  if (record?.discountBps) return { kind: 'PERCENT', value: record.discountBps / 100 };
  return { kind: 'AMOUNT', value: (record?.discountCents ?? 0) / 100 };
}

/** Request fields: a percentage (0.01–100) in basis points, or a fixed amount in cents; zero means no discount. */
export function discountBody(kind: DiscountKind, value: number) {
  if (!Number.isFinite(value) || value < 0) throw new Error('Enter a discount of zero or more.');
  if (kind === 'PERCENT') {
    if (value > 100) throw new Error('A percentage discount is at most 100%.');
    const bps = Math.round(value * 100);
    return bps ? { discountCents: 0, discountBps: bps } : { discountCents: 0, discountBps: null };
  }
  return { discountCents: Math.round(value * 100), discountBps: null };
}

/** The same rounding as the API: half up to a cent. */
export function previewDiscountCents(subtotalCents: number, kind: DiscountKind, value: number) {
  if (kind === 'AMOUNT') return Math.round(value * 100);
  const bps = Math.round(value * 100);
  return Math.floor((subtotalCents * bps + 5000) / 10000);
}

/** "Discount (15%)" for a percentage, otherwise "Discount". */
export function discountLabel(record: Discounted | null | undefined) {
  return record?.discountBps ? `Discount (${Number((record.discountBps / 100).toFixed(2))}%)` : 'Discount';
}
