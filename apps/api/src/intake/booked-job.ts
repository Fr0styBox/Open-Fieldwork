import { Prisma } from '@prisma/client';
import { attachNewJobChecklists } from '../checklists/checklist-hooks';
import { nextNumber } from '../common/access';
import { calculateMoney } from '../common/money';
import { record } from '../common/prisma';
import { defaultTaxFor } from '../finance/taxes';
import { defaultJobInvoicing } from '../invoicing/invoicing-hooks';
import { transferCustomFields } from '../operations/custom-fields';
import { insertVisit } from '../scheduling/scheduling.module';
import { bookedJobTitle, type FormService } from './booking-policy';

type Tx = Prisma.TransactionClient;

/**
 * What a job booking creates once its time is reserved: a one-off job priced from the form's services with the
 * property's (or company's) default tax, and one timed visit for the chosen member carrying the job's lines. New-job
 * checklists, custom fields and the invoicing default apply as for a job staff create. Nothing here has a signed-in
 * actor, so the audit entries name none.
 */
export async function createBookedJob(
  tx: Tx,
  input: {
    companyId: string;
    clientId: string;
    propertyId: string;
    formTitle: string;
    now: Date;
    lines: (FormService & { quantity: number })[];
    startAt: Date;
    endAt: Date;
    userId: string;
  },
) {
  const actor = { id: null, companyId: input.companyId };
  const tax = await defaultTaxFor(tx, input.companyId, input.propertyId);
  const { lineItems, ...totals } = calculateMoney(
    input.lines.map((line) => ({
      name: line.name,
      quantity: line.quantity,
      unitPriceCents: line.unitPriceCents,
      unitCostCents: line.unitCostCents,
      taxable: line.taxable,
    })),
    tax.taxBps,
  );
  const job = await tx.job.create({
    data: {
      companyId: input.companyId,
      number: await nextNumber(tx, input.companyId, 'job'),
      clientId: input.clientId,
      propertyId: input.propertyId,
      title: bookedJobTitle(input.lines.map((line) => line.name)),
      description: `Booked online through "${input.formTitle}".`,
      ...totals,
      discountBps: null,
      taxName: tax.taxName,
      taxComponents: tax.taxComponents ?? Prisma.DbNull,
      bookedAt: input.now,
      lineItems: {
        create: lineItems.map(({ name, quantity, unitPriceCents, unitCostCents, taxable, totalCents, position }) => ({
          name,
          quantity,
          unitPriceCents,
          unitCostCents,
          taxable,
          totalCents,
          position,
        })),
      },
    },
    include: { lineItems: { orderBy: { position: 'asc' } } },
  });
  await transferCustomFields(tx, input.companyId, [{ type: 'PROPERTY', id: input.propertyId }], {
    type: 'JOB',
    id: job.id,
  });
  await record(tx, actor, 'job.created', 'job', job.id, { bookedOnline: true });
  await attachNewJobChecklists(tx, actor, job.id);
  await defaultJobInvoicing(tx, actor, job.id);
  const visit = await insertVisit(tx, actor, job, { startAt: input.startAt, endAt: input.endAt, anytime: false }, [
    input.userId,
  ]);
  return { job, visit };
}
