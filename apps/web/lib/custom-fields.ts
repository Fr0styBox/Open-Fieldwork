// Field types, value display and form parsing. Pure helpers.
/** TEAM fields sit on team members (administrators only, migration 082). */
export type CustomFieldTarget = 'CLIENT' | 'PROPERTY' | 'QUOTE' | 'JOB' | 'INVOICE' | 'TEAM';
export type CustomValueType = 'BOOLEAN' | 'NUMBER' | 'AREA' | 'DROPDOWN' | 'TEXT';
export type AreaValue = { length: number; width: number };
export type CustomFieldValue = boolean | number | string | AreaValue | null;
export type CustomField = {
  id: string;
  target: CustomFieldTarget;
  name: string;
  valueType: CustomValueType;
  options: string[] | null;
  defaultValue: CustomFieldValue;
  transferable: boolean;
  clientFacing: boolean;
  position: number;
  archived: boolean;
};
export type RecordField = CustomField & { value: CustomFieldValue; isDefault: boolean; inherited: boolean };
/** A client-facing field as the portal receives it: display text only. */
export type PublicCustomField = { name: string; value: string };

export const targetLabels: Record<CustomFieldTarget, string> = {
  CLIENT: 'Clients',
  PROPERTY: 'Properties',
  QUOTE: 'Quotes',
  JOB: 'Jobs',
  INVOICE: 'Invoices',
  TEAM: 'Team',
};
export const targetSingular: Record<CustomFieldTarget, string> = {
  CLIENT: 'client',
  PROPERTY: 'property',
  QUOTE: 'quote',
  JOB: 'job',
  INVOICE: 'invoice',
  TEAM: 'team member',
};
/** 'Add an invoice field', 'Add a client field'. */
export const addFieldLabel = (target: CustomFieldTarget) =>
  `Add ${/^[aeiou]/.test(targetSingular[target]) ? 'an' : 'a'} ${targetSingular[target]} field`;
export const typeLabels: Record<CustomValueType, string> = {
  BOOLEAN: 'True/False',
  NUMBER: 'Numeric',
  AREA: 'Area',
  DROPDOWN: 'Drop down',
  TEXT: 'Text',
};
/** Transferable fields flow forward from properties, quotes and jobs. */
export const transferNote: Record<CustomFieldTarget, string | null> = {
  CLIENT: null,
  PROPERTY: 'Shows on quotes, jobs and invoices for the property.',
  QUOTE: 'Shows on the job and invoice created from the quote.',
  JOB: 'Shows on invoices for the job.',
  INVOICE: null,
  TEAM: null,
};

/** Quote and invoice fields can be client-facing; a job field reaches the client only on invoices it transfers to. */
export const mayBeClientFacing = (field: Pick<CustomField, 'target' | 'transferable'>) =>
  field.target === 'QUOTE' || field.target === 'INVOICE' || (field.target === 'JOB' && field.transferable);
export function clientFacingNote(field: Pick<CustomField, 'target' | 'transferable'>) {
  if (field.target === 'QUOTE')
    return field.transferable
      ? 'on quote and invoice PDFs and in the client portal'
      : 'on the quote PDF and in the client portal';
  return 'on invoice PDFs and in the client portal';
}

/** How a value reads on a record; blank numeric, area and text values are not shown. */
export function formatValue(field: Pick<CustomField, 'valueType'>, value: CustomFieldValue): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (field.valueType === 'BOOLEAN') return value ? 'Yes' : 'No';
  if (field.valueType === 'AREA') {
    const area = value as AreaValue;
    return `${area.length} × ${area.width}`;
  }
  return String(value);
}

/** The value a form input means for a field type; empty means "clear". */
export function parseValue(
  type: CustomValueType,
  raw: { text?: string; checked?: boolean; length?: string; width?: string },
): CustomFieldValue {
  if (type === 'BOOLEAN') return !!raw.checked;
  if (type === 'AREA') {
    const length = raw.length?.trim() ?? '',
      width = raw.width?.trim() ?? '';
    if (!length && !width) return null;
    if (!length || !width) throw new Error('Enter both a length and a width, or neither.');
    const area = { length: Number(length), width: Number(width) };
    if (!Number.isFinite(area.length) || !Number.isFinite(area.width) || area.length < 0 || area.width < 0)
      throw new Error('Enter a length and width of zero or more.');
    return area;
  }
  const text = raw.text?.trim() ?? '';
  if (!text) return null;
  if (type === 'NUMBER') {
    const number = Number(text);
    if (!Number.isFinite(number)) throw new Error('Enter a number.');
    return number;
  }
  return text;
}

/**
 * The values to save from the edit form: only fields the user changed. A field still showing its default stays on the
 * default, and an unticked box on a true/false field without a value stays unset.
 */
export function changedValues(
  fields: Pick<RecordField, 'id' | 'valueType' | 'value'>[],
  entered: Record<string, CustomFieldValue>,
) {
  const changes: Record<string, CustomFieldValue> = {};
  for (const field of fields) {
    if (!(field.id in entered)) continue;
    const next = entered[field.id];
    if (field.valueType === 'BOOLEAN' && field.value === null && next === false) continue;
    if (JSON.stringify(next) !== JSON.stringify(field.value ?? null)) changes[field.id] = next;
  }
  return changes;
}

/** Drop-down options typed one per line (or comma-separated), trimmed and without duplicates. */
export function parseOptions(raw: string) {
  const options = raw
    .split(/[\n,]/)
    .map((option) => option.trim())
    .filter(Boolean);
  if (new Set(options.map((option) => option.toLowerCase())).size !== options.length)
    throw new Error('Drop-down options must differ.');
  return options;
}

/** A field as a form's hidden `cf-definitions` input carries it: `value` is what its inputs start on. */
export type FormField = Pick<CustomField, 'id' | 'valueType'> & { value: CustomFieldValue };
/** The values changed in a form's `cf-` inputs (null clears a value). */
export function enteredValues(fields: FormField[], read: (name: string) => string, checked: (name: string) => boolean) {
  const entered = Object.fromEntries(
    fields.map((field) => [
      field.id,
      parseValue(field.valueType, {
        text: read(`cf-${field.id}`),
        checked: checked(`cf-${field.id}`),
        length: read(`cf-${field.id}-length`),
        width: read(`cf-${field.id}-width`),
      }),
    ]),
  );
  return changedValues(fields, entered);
}
/** The fields a create form offers. */
export type CreateField = Pick<CustomField, 'id' | 'valueType' | 'defaultValue'>;
/**
 * The values typed into a create form, as the create routes take them (`customFields`). Inputs start on each field's
 * default, and what still shows the default sends nothing, so the default keeps applying; an emptied input sends
 * nothing either.
 */
export function createdValues(
  fields: CreateField[],
  read: (name: string) => string,
  checked: (name: string) => boolean,
) {
  const changes = enteredValues(
    fields.map((field) => ({ id: field.id, valueType: field.valueType, value: field.defaultValue })),
    read,
    checked,
  );
  return Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== null));
}
