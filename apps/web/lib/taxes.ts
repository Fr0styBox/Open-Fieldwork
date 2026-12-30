// Named tax rates and groups. Pure helpers shared by settings, editors and totals.
export type TaxComponent = { name: string; rateBps: number };
export type Tax = {
  id: string;
  name: string;
  kind: 'RATE' | 'GROUP';
  rateBps: number;
  archived: boolean;
  isDefault: boolean;
  components: TaxComponent[];
  members: { id: string; name: string; rateBps: number | null }[];
  propertyCount?: number;
};
export type TaxedDocument = {
  taxBps?: number;
  taxCents?: number;
  taxName?: string | null;
  taxComponents?: TaxComponent[] | null;
};

export const percent = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;
export const taxLabel = (tax: { name: string; rateBps: number }) => `${tax.name} · ${percent(tax.rateBps)}`;

/** Each component's share of the tax, largest remainders first, adding up to the total (same as the API). */
export function taxLines(taxCents: number, components: TaxComponent[]) {
  const total = components.reduce((sum, component) => sum + component.rateBps, 0);
  if (!total) return components.map((component) => ({ ...component, cents: 0 }));
  const exact = components.map((component) => (taxCents * component.rateBps) / total);
  const cents = exact.map(Math.floor);
  let left = taxCents - cents.reduce((sum, value) => sum + value, 0);
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    cents[index] += 1;
    left -= 1;
  }
  return components.map((component, index) => ({ ...component, cents: cents[index] }));
}

/** Totals rows for a document: one per named component, or a single custom-rate row. */
export function taxRows(document: TaxedDocument) {
  const taxCents = document.taxCents ?? 0;
  if (document.taxComponents?.length)
    return taxLines(taxCents, document.taxComponents).map((line) => ({
      label: `${line.name} (${percent(line.rateBps)})`,
      cents: line.cents,
    }));
  return [{ label: `Tax (${percent(document.taxBps ?? 0)})`, cents: taxCents }];
}

export const CUSTOM = 'custom';
/** The editor choice for a saved document: the active tax with its name and rate, otherwise a custom rate. */
export function taxChoice(document: TaxedDocument, taxes: Tax[]) {
  if (!document.taxName) return CUSTOM;
  const match = taxes.find(
    (tax) =>
      !tax.archived &&
      tax.name.toLowerCase() === document.taxName!.toLowerCase() &&
      tax.rateBps === (document.taxBps ?? 0),
  );
  return match ? match.id : CUSTOM;
}

/** Request fields for an editor choice: a named tax, or a custom rate in percent. */
export function taxBody(choice: string, customPercent: number) {
  if (choice !== CUSTOM) return { taxId: choice };
  if (!Number.isFinite(customPercent) || customPercent < 0 || customPercent > 100)
    throw new Error('Enter a tax rate between 0% and 100%.');
  return { taxId: null, taxBps: Math.round(customPercent * 100) };
}
