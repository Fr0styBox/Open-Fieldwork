// Products and services catalog. Pure helpers; unit-tested.
export type CatalogFilters = {
  search: string;
  type: '' | 'SERVICE' | 'PRODUCT';
  status: 'active' | 'inactive' | 'all';
  sort: 'name' | 'type';
};

export function catalogQuery(filters: CatalogFilters) {
  const query = new URLSearchParams({ status: filters.status, sort: filters.sort });
  if (filters.search.trim()) query.set('search', filters.search.trim());
  if (filters.type) query.set('type', filters.type);
  return query.toString();
}

/** Markup over cost as a percentage label; a dash when there is no cost. */
export function markupLabel(bps: number | null | undefined) {
  if (bps === null || bps === undefined) return '—';
  return `${(bps / 100).toFixed(1).replace(/\.0$/, '')}%`;
}

/** Markup for the form's current price and cost text (currency units). */
export function formMarkup(price: string, cost: string) {
  const priceCents = Math.round(Number(price) * 100),
    costCents = Math.round(Number(cost) * 100);
  if (!Number.isFinite(priceCents) || !Number.isFinite(costCents) || costCents <= 0) return null;
  return Math.round(((priceCents - costCents) / costCents) * 10000);
}

/** The catalog item's booking defaults, or why they cannot be saved. */
export function bookingDefaults(input: {
  bookable: boolean;
  minutes: number | null;
  allowQuantity: boolean;
  minQuantity: number;
  maxQuantity: number;
}) {
  if (input.bookable && !input.minutes)
    return { problem: 'Choose how long the service takes before making it bookable.' };
  if (input.allowQuantity && input.maxQuantity < input.minQuantity)
    return { problem: 'The most a client can book must be at least the fewest.' };
  return {
    body: {
      bookable: input.bookable,
      bookingMinutes: input.minutes,
      allowQuantity: input.allowQuantity,
      minQuantity: input.allowQuantity ? input.minQuantity : 1,
      maxQuantity: input.allowQuantity ? input.maxQuantity : 1,
    },
  };
}

/** Catalog names compare like the import's. */
export const catalogNameKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
/** A typed line can be saved to the catalog when it has a name that is not there yet and is not a discount line. */
export function canAddToCatalog(line: { name: string; unitPriceCents: number }, items: { name: string }[]) {
  const key = catalogNameKey(line.name);
  return !!key && line.unitPriceCents >= 0 && !items.some((item) => catalogNameKey(item.name) === key);
}
/** The catalog item a typed line becomes: its name, price, cost, tax setting and (quotes) image. */
export function catalogItemFromLine(line: {
  name: string;
  unitPriceCents: number;
  unitCostCents?: number;
  taxable?: boolean;
  imageId?: string | null;
}) {
  return {
    name: line.name.normalize('NFKC').trim().replace(/\s+/g, ' '),
    type: 'SERVICE',
    unitPriceCents: line.unitPriceCents,
    unitCostCents: line.unitCostCents || 0,
    taxable: line.taxable !== false,
    ...(line.imageId ? { imageId: line.imageId } : {}),
  };
}
/** Who may save typed lines to the catalog: the catalog editor rule (Show pricing and editing quotes, jobs or invoices). */
export const catalogEditorRule = (
  can: (requirement: { switch: 'showPricing' } | { area: 'quotes' | 'jobs' | 'invoices'; level: 'EDIT' }) => boolean,
) =>
  can({ switch: 'showPricing' }) &&
  (['quotes', 'jobs', 'invoices'] as const).some((area) => can({ area, level: 'EDIT' }));
