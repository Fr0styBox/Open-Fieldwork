import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { id } from '../common/validation';

// Named tax rates and groups (a group's rate is the sum of its rates, each shown
// separately), one company default, and property custom taxes. Documents keep a snapshot of the named tax.
type Tx = Prisma.TransactionClient;
export type TaxComponent = { name: string; rateBps: number };
export type TaxSnapshot = { taxBps: number; taxName: string | null; taxComponents: TaxComponent[] | null };

const name = z.string().trim().min(1, 'Enter a tax name').max(60, 'Tax names are at most 60 characters');
const rateBps = z.number().int().min(0).max(10000, 'A tax rate is at most 100%');
export const taxCreateInput = z.union([
  z.object({ name, rateBps }).strict(),
  z
    .object({
      name,
      memberIds: z
        .array(id)
        .min(2, 'A tax group combines at least two rates')
        .max(10, 'A tax group combines at most ten rates'),
    })
    .strict(),
]);
export const taxUpdateInput = z
  .object({
    name: name.optional(),
    rateBps: rateBps.optional(),
    memberIds: z
      .array(id)
      .min(2, 'A tax group combines at least two rates')
      .max(10, 'A tax group combines at most ten rates')
      .optional(),
    archived: z.boolean().optional(),
  })
  .strict()
  .refine((input) => Object.keys(input).length > 0, 'Change at least one field');

export const taxSelect = {
  id: true,
  name: true,
  kind: true,
  rateBps: true,
  archived: true,
  members: {
    select: { position: true, rate: { select: { id: true, name: true, rateBps: true } } },
    orderBy: { position: 'asc' as const },
  },
} as const;
type TaxRow = Prisma.TaxGetPayload<{ select: typeof taxSelect }>;

/** A rate's own percentage, or a group's member rates in order. */
export function taxComponents(tax: TaxRow): TaxComponent[] {
  return tax.kind === 'RATE'
    ? [{ name: tax.name, rateBps: tax.rateBps ?? 0 }]
    : tax.members.map((member) => ({ name: member.rate.name, rateBps: member.rate.rateBps ?? 0 }));
}
export function snapshotOf(tax: TaxRow): TaxSnapshot {
  const components = taxComponents(tax);
  return {
    taxBps: components.reduce((sum, component) => sum + component.rateBps, 0),
    taxName: tax.name,
    taxComponents: components,
  };
}
/** List view: the effective rate and whether it is the default. */
export function taxView(tax: TaxRow, defaultTaxId: string | null) {
  const snapshot = snapshotOf(tax);
  return {
    id: tax.id,
    name: tax.name,
    kind: tax.kind,
    rateBps: snapshot.taxBps,
    archived: tax.archived,
    isDefault: tax.id === defaultTaxId,
    components: snapshot.taxComponents,
    members: tax.members.map((member) => member.rate),
  };
}

/** An active tax of the company, as a document snapshot; 400 when it is unknown or archived. */
export async function resolveTax(tx: Tx, companyId: string, taxId: string): Promise<TaxSnapshot> {
  const tax = await tx.tax.findFirst({ where: { id: taxId, companyId }, select: taxSelect });
  if (!tax || tax.archived) throw new BadRequestException('Choose an active tax of this company');
  return snapshotOf(tax);
}

/**
 * Tax for a document edit: a named tax when \`taxId\` is given, otherwise a custom rate (\`taxBps\`). With neither,
 * the current snapshot stays (partial job edits) or the rate is custom.
 */
export async function documentTax(
  tx: Tx,
  companyId: string,
  input: { taxId?: string | null; taxBps?: number },
  current?: TaxSnapshot,
): Promise<TaxSnapshot> {
  if (input.taxId) return resolveTax(tx, companyId, input.taxId);
  if (input.taxBps !== undefined || input.taxId === null)
    return { taxBps: input.taxBps ?? 0, taxName: null, taxComponents: null };
  return current ?? { taxBps: 0, taxName: null, taxComponents: null };
}
/** Prisma data for a snapshot (JSON null needs Prisma.DbNull). */
export const snapshotData = (snapshot: TaxSnapshot) => ({
  taxName: snapshot.taxName,
  taxComponents: snapshot.taxComponents ?? Prisma.DbNull,
});
/** A stored snapshot read back from a document. */
export function storedSnapshot(document: {
  taxBps: number;
  taxName: string | null;
  taxComponents: Prisma.JsonValue | null;
}): TaxSnapshot {
  return {
    taxBps: document.taxBps,
    taxName: document.taxName,
    taxComponents: (document.taxComponents as TaxComponent[] | null) ?? null,
  };
}

/** The default for a new document: the property's custom tax, else the company default, else the company's rate. */
export async function defaultTaxFor(tx: Tx, companyId: string, propertyId?: string | null) {
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { taxBps: true, defaultTaxId: true },
  });
  const property = propertyId
    ? await tx.property.findFirst({ where: { id: propertyId, companyId }, select: { taxId: true } })
    : null;
  if (propertyId && !property) throw new NotFoundException('Property not found');
  const taxId = property?.taxId ?? company.defaultTaxId;
  if (!taxId)
    return {
      taxId: null,
      source: 'COMPANY_RATE' as const,
      ...({ taxBps: company.taxBps, taxName: null, taxComponents: null } as TaxSnapshot),
    };
  return {
    taxId,
    source: property?.taxId ? ('PROPERTY' as const) : ('COMPANY_DEFAULT' as const),
    ...(await resolveTax(tx, companyId, taxId)),
  };
}

/**
 * Component amounts for display: each rate's share of the document's tax, largest remainders first so the lines add
 * up to the rounded total exactly.
 */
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

/** Keeps Company.taxBps equal to the default named tax's rate after any tax change. */
export async function syncCompanyDefaultRate(tx: Tx, companyId: string) {
  const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { defaultTaxId: true } });
  if (!company.defaultTaxId) return;
  const snapshot = await resolveTax(tx, companyId, company.defaultTaxId);
  await tx.company.update({ where: { id: companyId }, data: { taxBps: snapshot.taxBps } });
}

/** Group members must be active rates of the company, each once. */
export async function checkMembers(tx: Tx, companyId: string, memberIds: string[]) {
  if (new Set(memberIds).size !== memberIds.length) throw new BadRequestException('Each rate can be in a group once');
  const rates = await tx.tax.findMany({
    where: { id: { in: memberIds }, companyId, kind: 'RATE', archived: false },
    select: { id: true },
  });
  if (rates.length !== memberIds.length)
    throw new BadRequestException('A tax group combines active tax rates of this company');
}

/** Why a tax cannot be archived, or null. */
export async function archiveBlocker(tx: Tx, companyId: string, taxId: string) {
  const [company, properties, groups] = await Promise.all([
    tx.company.findFirst({ where: { id: companyId, defaultTaxId: taxId }, select: { id: true } }),
    tx.property.count({ where: { companyId, taxId } }),
    tx.taxGroupMember.count({ where: { companyId, rateId: taxId, group: { archived: false } } }),
  ]);
  if (company) return 'Choose another default tax before archiving this one';
  if (properties)
    return `${properties} ${properties === 1 ? 'property uses' : 'properties use'} this tax; change them first`;
  if (groups) return 'This rate is part of an active tax group; remove it from the group first';
  return null;
}
export const conflict = (message: string) => new ConflictException(message);
