import { Prisma } from '@prisma/client';
import { documentInclude } from '../common/access';
import { canCloseAsBadDebt, canVoid, deletableDraft } from './invoice-closure';
import { canApplyDeposit } from './deposit-policy';
type Tx = Prisma.TransactionClient;
const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

export const sourceJobsInclude = {
  include: { charges: { orderBy: { createdAt: 'asc' as const } } },
  orderBy: { id: 'asc' as const },
};
// Applied and released deposits travel with every invoice projection so balances can be explained.
export const depositApplicationsInclude = {
  select: {
    id: true,
    depositId: true,
    amountCents: true,
    appliedAt: true,
    releasedAt: true,
    releaseReason: true,
    deposit: {
      select: {
        id: true,
        method: true,
        reference: true,
        receivedAt: true,
        quoteId: true,
        quote: { select: { number: true } },
      },
    },
  },
  orderBy: { appliedAt: 'asc' as const },
};
export const invoiceDocumentInclude = {
  ...documentInclude,
  sourceJobs: sourceJobsInclude,
  depositApplications: depositApplicationsInclude,
};
export type SourceAddress = { name: string; address: string; city: string | null; postalCode: string | null };
export function addressSnapshot(value: SourceAddress | null): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value
    ? json({ name: value.name, address: value.address, city: value.city, postalCode: value.postalCode })
    : Prisma.DbNull;
}
export function readAddress(value: Prisma.JsonValue | null): SourceAddress | null {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.name !== 'string' ||
    typeof value.address !== 'string'
  )
    return null;
  return {
    name: value.name,
    address: value.address,
    city: typeof value.city === 'string' ? value.city : null,
    postalCode: typeof value.postalCode === 'string' ? value.postalCode : null,
  };
}
export function projectedSources(rows: Prisma.InvoiceJobGetPayload<{ include: { charges: true } }>[]) {
  return rows.map((row) => ({
    jobId: row.jobId,
    jobNumber: row.jobNumber,
    propertyId: row.propertyId,
    serviceAddress: readAddress(row.serviceAddress),
    snapshotOrigin: row.snapshotOrigin,
    subtotalCents: row.subtotalCents,
    discountCents: row.discountCents,
    taxCents: row.taxCents,
    totalCents: row.totalCents,
    charges: row.charges.map((c) => ({
      id: c.id,
      kind: c.kind,
      taxBps: c.taxBps,
      periodStart: c.periodStart,
      periodEnd: c.periodEnd,
      subtotalCents: c.subtotalCents,
      discountCents: c.discountCents,
      taxCents: c.taxCents,
      totalCents: c.totalCents,
    })),
  }));
}
export function invoiceProjection<
  T extends {
    status: string;
    pricingMode: string;
    billingBasis: string | null;
    totalCents?: number;
    paidCents?: number;
    depositCents?: number;
    issuedAt?: Date | null;
    sourceJobs: Prisma.InvoiceJobGetPayload<{ include: { charges: true } }>[];
  },
>(invoice: T) {
  const closable =
    invoice.totalCents !== undefined &&
    invoice.paidCents !== undefined &&
    canCloseAsBadDebt({ status: invoice.status, totalCents: invoice.totalCents, paidCents: invoice.paidCents });
  return {
    ...invoice,
    sourceJobs: projectedSources(invoice.sourceJobs),
    capabilities: {
      canEditAmounts: invoice.status === 'DRAFT' && invoice.pricingMode === 'DOCUMENT' && !invoice.billingBasis,
      canDelete:
        invoice.issuedAt !== undefined &&
        deletableDraft({ status: invoice.status, issuedAt: invoice.issuedAt }) &&
        !(invoice.depositCents ?? 0),
      canCloseAsBadDebt: closable,
      canReopen: invoice.status === 'BAD_DEBT',
      canVoid:
        invoice.paidCents !== undefined &&
        canVoid({ status: invoice.status, paidCents: invoice.paidCents, depositCents: invoice.depositCents }),
      canApplyDeposit:
        invoice.totalCents !== undefined &&
        invoice.paidCents !== undefined &&
        canApplyDeposit({ status: invoice.status, totalCents: invoice.totalCents, paidCents: invoice.paidCents }),
    },
  };
}
export function publicSources(rows: Prisma.InvoiceJobGetPayload<{ include: { charges: true } }>[]) {
  return projectedSources(rows).map(({ jobId: _j, propertyId: _p, charges, ...row }) => ({
    ...row,
    charges: charges.map(({ id: _, ...charge }) => charge),
  }));
}
/** Scalar single-job links and source memberships name each invoice once, newest first. */
export function mergeJobInvoices<T extends { id: string; createdAt: Date }>(
  scalar: T[],
  memberships: { invoice: T }[],
) {
  return [...new Map([...scalar, ...memberships.map((row) => row.invoice)].map((row) => [row.id, row])).values()].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id),
  );
}
/** Invoices that bill a job. A voided invoice released its claims, so it no longer counts unless listing history. */
export const jobInvoiceWhere = (companyId: string, jobId: string, includeVoid = false): Prisma.InvoiceWhereInput => ({
  companyId,
  ...(includeVoid ? {} : { status: { not: 'VOID' } }),
  OR: [{ jobId }, { sourceJobs: { some: { companyId, jobId } } }],
});
export async function lockBillingJobs(tx: Tx, companyId: string, ids: string[]) {
  if (ids.length)
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM "Job" WHERE "companyId"=${companyId} AND id IN (${Prisma.join([...ids].sort())}) ORDER BY id FOR UPDATE`,
    );
}
export async function jobInvoices(tx: Tx, companyId: string, jobId: string) {
  const rows = await tx.invoice.findMany({
    where: jobInvoiceWhere(companyId, jobId, true),
    include: invoiceDocumentInclude,
    orderBy: { createdAt: 'desc' },
  });
  return rows.map(invoiceProjection);
}
/** Legacy and new individual routes write the same ledger; never infer old address/coverage. */
export async function syncIndividualInvoice(tx: Tx, invoiceId: string, newlyCreated = true) {
  const invoice = await tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: { job: { include: { property: true } }, sourceJobs: { include: { charges: true } } },
  });
  if (!invoice.jobId || !invoice.job) return;
  if (invoice.pricingMode !== 'DOCUMENT') throw new Error('Source invoices cannot be repriced');
  const totals = {
    subtotalCents: invoice.subtotalCents,
    discountCents: invoice.discountCents,
    taxCents: invoice.taxCents,
    totalCents: invoice.totalCents,
  };
  const membership = invoice.sourceJobs[0];
  const row = membership
    ? await tx.invoiceJob.update({ where: { id: membership.id }, data: totals })
    : await tx.invoiceJob.create({
        data: {
          companyId: invoice.companyId,
          clientId: invoice.clientId,
          invoiceId: invoice.id,
          jobId: invoice.jobId,
          propertyId: invoice.propertyId,
          jobNumber: newlyCreated ? invoice.job.number : null,
          serviceAddress: newlyCreated ? addressSnapshot(invoice.job.property) : Prisma.DbNull,
          snapshotOrigin: newlyCreated ? 'CREATION' : 'LEGACY_UNKNOWN',
          ...totals,
        },
      });
  const prior = membership?.charges[0];
  const kind =
    invoice.billingBasis === 'FIXED_PERIOD'
      ? 'FIXED_PERIOD'
      : invoice.billingBasis === 'PER_VISIT'
        ? 'PER_VISIT'
        : newlyCreated
          ? 'WHOLE_JOB'
          : 'LEGACY';
  const charge = prior
    ? await tx.invoiceCharge.update({ where: { id: prior.id }, data: { ...totals, taxBps: invoice.taxBps } })
    : await tx.invoiceCharge.create({
        data: {
          companyId: invoice.companyId,
          invoiceId,
          jobId: invoice.jobId,
          invoiceJobId: row.id,
          kind,
          claimKey: kind === 'WHOLE_JOB' ? `single:${invoice.jobId}` : null,
          taxBps: invoice.taxBps,
          periodStart: invoice.periodStart,
          periodEnd: invoice.periodEnd,
          ...totals,
        },
      });
  await tx.invoiceLineItem.updateMany({ where: { invoiceId }, data: { chargeId: charge.id } });
  await tx.invoiceVisit.updateMany({ where: { invoiceId }, data: { chargeId: charge.id, jobId: invoice.jobId } });
}
export async function fixedPeriodClaims(tx: Tx, companyId: string, jobId: string) {
  // Membership migration retains old exact period values; the fallback also supports
  // fixtures/imports with a scalar invoice inserted before ledger enrollment.
  const [charges, invoices] = await Promise.all([
    tx.invoiceCharge.findMany({
      where: { companyId, jobId, kind: 'FIXED_PERIOD', releasedAt: null, invoice: { status: { not: 'VOID' } } },
      select: { invoiceId: true, periodStart: true, periodEnd: true },
    }),
    tx.invoice.findMany({
      where: { companyId, jobId, billingBasis: 'FIXED_PERIOD', status: { not: 'VOID' } },
      select: { id: true, periodStart: true, periodEnd: true },
    }),
  ]);
  return [
    ...charges,
    ...invoices.map((i) => ({ invoiceId: i.id, periodStart: i.periodStart, periodEnd: i.periodEnd })),
  ].filter(
    (row, index, all) =>
      all.findIndex(
        (x) =>
          x.invoiceId === row.invoiceId &&
          x.periodStart?.getTime() === row.periodStart?.getTime() &&
          x.periodEnd?.getTime() === row.periodEnd?.getTime(),
      ) === index,
  );
}
/** Source-sum invoices are scoped to every source property; other documents keep their own property. */
export const invoiceScopeSelect = {
  pricingMode: true,
  propertyId: true,
  sourceJobs: { select: { propertyId: true } },
} as const;
export function invoicePropertyScope(invoice: {
  pricingMode: string;
  propertyId: string | null;
  sourceJobs: { propertyId: string | null }[];
}): (string | null)[] {
  return invoice.pricingMode === 'SOURCE_SUM' && invoice.sourceJobs.length
    ? [...new Set(invoice.sourceJobs.map((row) => row.propertyId))]
    : [invoice.propertyId];
}
