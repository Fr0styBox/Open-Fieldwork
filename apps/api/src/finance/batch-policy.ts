import { z } from 'zod';
import { date, id } from '../common/validation';

export const batchLimits = {
  jobs: 25,
  charges: 25,
  invoices: 10,
  visits: 200,
  visitsPerJob: 52,
  linesPerInvoice: 100,
  lines: 500,
  reminders: 100,
} as const;
const refs = z
  .array(z.object({ id, version: z.number().int().min(1) }).strict())
  .min(1)
  .max(100)
  .refine((a) => new Set(a.map((x) => x.id)).size === a.length, 'Duplicate reminder');
const interval = z
  .object({ periodStart: date, periodEnd: date, reminders: refs.optional() })
  .strict()
  .refine((p) => {
    const n = Date.parse(p.periodEnd) - Date.parse(p.periodStart);
    return n > 0 && n <= 366 * 86400000;
  }, 'Period must be positive and at most 366 elapsed days');
export const batchInputSchema = z
  .object({
    selectionMode: z.enum(['DUE_REMINDERS', 'EXPLICIT_JOBS', 'CLIENT_JOBS']),
    clientId: id.optional(),
    selections: z
      .array(
        z.discriminatedUnion('kind', [
          z.object({ jobId: id, kind: z.literal('ONE_OFF'), reminders: refs.optional() }).strict(),
          z
            .object({
              jobId: id,
              kind: z.literal('PER_VISIT'),
              reminders: refs.optional(),
              visitIds: z.array(id).min(1).max(52).optional(),
              completeVisits: z
                .array(z.object({ id, completeAnyway: z.boolean() }).strict())
                .max(52)
                .optional(),
            })
            .strict(),
          z.object({ jobId: id, kind: z.literal('FIXED_PERIOD'), periods: z.array(interval).min(1).max(25) }).strict(),
        ]),
      )
      .min(1)
      .max(25),
    dueAt: date.optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    if (new Set(input.selections.map((s) => s.jobId)).size !== input.selections.length) fail('A job may appear once');
    if (input.selectionMode === 'CLIENT_JOBS' ? !input.clientId : input.clientId !== undefined)
      fail('clientId is required for client invoicing and accepted only there');
    const allRefs = input.selections.flatMap((s) =>
      s.kind === 'FIXED_PERIOD' ? s.periods.flatMap((p) => p.reminders ?? []) : (s.reminders ?? []),
    );
    if (allRefs.length > 100 || new Set(allRefs.map((r) => r.id)).size !== allRefs.length)
      fail('At most 100 distinct reminder references');
    let selectedCount = 0;
    for (const selection of input.selections) {
      if (
        input.selectionMode === 'DUE_REMINDERS' &&
        (selection.kind === 'FIXED_PERIOD'
          ? selection.periods.some((p) => !p.reminders?.length)
          : !selection.reminders?.length)
      )
        fail('Due-reminder selection requires reminder references for each source');
      if (
        input.selectionMode === 'CLIENT_JOBS' &&
        selection.kind === 'FIXED_PERIOD' &&
        selection.periods.some((p) => !p.reminders?.length)
      )
        fail('Client invoicing bills fixed periods only from their due reminders');
      if (selection.kind !== 'PER_VISIT') continue;
      const ids = selection.visitIds ?? [],
        actions = selection.completeVisits ?? [];
      selectedCount += ids.length;
      if (new Set(ids).size !== ids.length || new Set(actions.map((a) => a.id)).size !== actions.length)
        fail('Duplicate visit selection or completion');
      if (actions.some((a) => !ids.includes(a.id))) fail('Completion requires an explicitly selected visit');
    }
    if (selectedCount > 200) fail('At most 200 visits per batch');
  });
export type BatchInput = z.infer<typeof batchInputSchema>;
export const batchCreateSchema = z
  .object({
    input: batchInputSchema,
    previewToken: z.string().regex(/^[a-f0-9]{64}$/),
    idempotencyKey: z.string().min(8).max(150),
  })
  .strict();
export type ChargeTotals = { subtotalCents: number; discountCents: number; taxCents: number; totalCents: number };
/** Preserve independent source rounding and discounts; never pool their taxable bases. */
export function sumChargeTotals(charges: ChargeTotals[]): ChargeTotals {
  const total: ChargeTotals = { subtotalCents: 0, discountCents: 0, taxCents: 0, totalCents: 0 };
  for (const charge of charges) {
    for (const key of Object.keys(total) as (keyof ChargeTotals)[]) {
      if (!Number.isSafeInteger(charge[key]) || charge[key] < 0) throw new Error('Invalid source amounts');
      total[key] += charge[key];
      if (!Number.isSafeInteger(total[key]) || total[key] > 2000000000)
        throw new Error('Combined amount exceeds supported limit');
    }
    if (
      charge.discountCents > charge.subtotalCents ||
      charge.totalCents !== charge.subtotalCents - charge.discountCents + charge.taxCents
    )
      throw new Error('Source amounts do not reconcile');
  }
  return total;
}
