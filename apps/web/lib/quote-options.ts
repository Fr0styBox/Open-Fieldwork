// Optional quote items. The API calculates every total; these helpers only describe and request a selection.
type OptionalLine = {
  id?: string;
  name?: string;
  quantity?: number | string;
  unitPriceCents?: number;
  optional?: boolean;
  selected?: boolean;
};

export type QuoteLineState = 'required' | 'optional' | 'excluded';

/** Client-hub labels: "Optional" is included in the total, "Not included" is left out. */
export function quoteLineState(item: OptionalLine): QuoteLineState {
  if (!item.optional) return 'required';
  return item.selected === false ? 'excluded' : 'optional';
}

export function quoteLineLabel(item: OptionalLine) {
  return { required: '', optional: 'Optional', excluded: 'Not included' }[quoteLineState(item)];
}

export function hasOptionalItems(items: OptionalLine[] | undefined) {
  return !!items?.some((item) => item.optional);
}

/** Ids of optional items currently included; required items are never part of a selection. */
export function selectedOptionalIds(items: OptionalLine[] | undefined) {
  return (items ?? [])
    .filter((item) => item.id && item.optional && item.selected !== false)
    .map((item) => item.id as string);
}

export function withSelection(ids: string[], id: string, include: boolean) {
  const rest = ids.filter((current) => current !== id);
  return include ? [...rest, id] : rest;
}

export function optionalSummary(items: OptionalLine[] | undefined) {
  const optional = (items ?? []).filter((item) => item.optional);
  if (!optional.length) return '';
  const included = optional.filter((item) => item.selected !== false).length;
  return `${included} of ${optional.length} optional item${optional.length === 1 ? '' : 's'} included in the total`;
}

/** A line with a negative unit price is a discount line item; it always counts and is never optional. */
export const discountLine = (item: { unitPriceCents?: number }) => (item.unitPriceCents ?? 0) < 0;
export const discountLineNote = 'Discount line · taken off tax-exempt items first, then taxable items';
export const discountLineHint = 'For a discount line item, enter a negative unit price (for example −50).';

/** The same rounding as the API: quantity × unit price, half away from zero, so a discount line mirrors a positive one. */
export function lineCents(quantity: number, unitPriceCents: number) {
  const magnitude = Math.floor((Math.round(quantity * 1000) * Math.abs(unitPriceCents) + 500) / 1000);
  return unitPriceCents < 0 && magnitude ? -magnitude : magnitude;
}

/** Editor payload: required items are always selected; an optional item keeps its default selection. */
export function quoteLinePayload<T extends OptionalLine>(item: T) {
  const optional = item.optional === true && !discountLine(item);
  return { ...item, optional, selected: optional ? item.selected !== false : true };
}

/** Editor preview only (discount limit): value of the items that will count once saved. */
export function includedPreviewCents(items: OptionalLine[]) {
  return items
    .filter((item) => quoteLineState(item) !== 'excluded')
    .reduce((total, item) => total + lineCents(Number(item.quantity ?? 0), item.unitPriceCents ?? 0), 0);
}
