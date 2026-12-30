// Template editing and applying a template to a new quote. Pure helpers.
export type TemplateLine = {
  name: string;
  quantity: number;
  unitPriceCents: number;
  unitCostCents?: number;
  taxable?: boolean;
  optional?: boolean;
  selected?: boolean;
  linked?: boolean;
};
export type QuoteTemplate = {
  id: string;
  name: string;
  title: string;
  clientMessage: string | null;
  disclaimer: string | null;
  deposit: { kind: 'NONE' | 'FIXED' | 'PERCENT'; value: number };
  lineItems: TemplateLine[];
  updatedAt?: string;
};
export const maxTemplates = 30;

/** What a template fills in and what it leaves to each quote. */
export const templateScope =
  'A template fills in the quote title, line items, deposit, client message and disclaimer. Discount, tax and internal details are set on each quote.';
export const catalogLinkNote =
  'Lines named like an item in Products & services use that item’s current price, cost and tax setting when the template is applied.';

/** The new-quote form state a template fills in (deposits are edited as a percent or an amount in currency units). */
export function applyTemplate(template: QuoteTemplate) {
  return {
    title: template.title,
    items: template.lineItems.map(({ linked: _linked, ...line }) => ({
      ...line,
      unitCostCents: line.unitCostCents ?? 0,
      taxable: line.taxable !== false,
    })),
    depositKind: template.deposit.kind,
    depositAmount:
      template.deposit.kind === 'PERCENT'
        ? String(template.deposit.value / 100)
        : template.deposit.kind === 'FIXED'
          ? String(template.deposit.value / 100)
          : '',
    clientMessage: template.clientMessage ?? '',
    disclaimer: template.disclaimer,
    linkedCount: template.lineItems.filter((line) => line.linked).length,
  };
}

/** "3 of 30 templates" under the template list. */
export const templateCount = (count: number) => `${count} of ${maxTemplates} templates`;

/** The request body for saving a template from the editor. */
export function templateBody(form: {
  name: string;
  title: string;
  clientMessage: string;
  disclaimer: string;
  depositKind: 'NONE' | 'FIXED' | 'PERCENT';
  depositAmount: string;
  lineItems: TemplateLine[];
}) {
  if (!form.name.trim()) throw new Error('Name the template.');
  if (!form.title.trim()) throw new Error('Give the quote a title.');
  if (!form.lineItems.length || form.lineItems.some((line) => !line.name.trim()))
    throw new Error('Every line item needs a name.');
  const amount = Number(form.depositAmount);
  const deposit =
    form.depositKind === 'NONE'
      ? { kind: 'NONE' as const, value: 0 }
      : form.depositKind === 'PERCENT'
        ? { kind: 'PERCENT' as const, value: Math.round(amount * 100) }
        : { kind: 'FIXED' as const, value: Math.round(amount * 100) };
  if (deposit.kind !== 'NONE' && (!Number.isFinite(amount) || deposit.value < 1))
    throw new Error('Enter the deposit, or choose no deposit.');
  return {
    name: form.name.trim(),
    title: form.title.trim(),
    ...(form.clientMessage.trim() ? { clientMessage: form.clientMessage.trim() } : {}),
    ...(form.disclaimer.trim() ? { disclaimer: form.disclaimer.trim() } : {}),
    deposit,
    lineItems: form.lineItems.map((line) => ({
      name: line.name.trim(),
      quantity: line.quantity,
      unitPriceCents: line.unitPriceCents,
      unitCostCents: line.unitCostCents ?? 0,
      taxable: line.taxable !== false,
      optional: line.optional === true && line.unitPriceCents >= 0,
      selected: line.optional ? line.selected !== false : true,
    })),
  };
}
