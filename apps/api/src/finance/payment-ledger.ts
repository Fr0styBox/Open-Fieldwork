import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { parse } from '../common/validation';
import { calendarDate } from '../time/time-input';
import { addDays, localMidnight } from '../time/time-policy';
import { paymentMethods } from './client-payment-policy';

type Tx = Prisma.TransactionClient;
// One list of money received — invoice payments, payments for several invoices (shown once) and
// deposits — with method, status, kind and company-local date filters, a search, and totals over every matching row.
// Refunds are their own rows (kind REFUND, status REFUNDED) and a deposit returned to the client shows as
// REFUNDED; the totals keep money recorded, voided and refunded apart.
// Online payments clients started in the client hub that did not succeed are their
// own rows (kind ONLINE: PENDING, REVIEW, FAILED, CANCELED or EXPIRED); a succeeded one is the payment or deposit it recorded.
export const onlineStates = ['PENDING', 'REVIEW', 'FAILED', 'CANCELED', 'EXPIRED'] as const;
export const ledgerQuery = z
  .object({
    search: z.string().trim().max(100).optional(),
    kind: z.enum(['PAYMENT', 'DEPOSIT', 'REFUND', 'ONLINE']).optional(),
    status: z.enum(['RECORDED', 'VOIDED', 'REFUNDED', ...onlineStates]).optional(),
    method: z.enum(paymentMethods).optional(),
    from: calendarDate.optional(),
    to: calendarDate.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().min(0).max(1000000).default(0),
  })
  .strict();
export type LedgerQuery = z.infer<typeof ledgerQuery>;

/** Company-local inclusive dates to a half-open UTC window. */
export function ledgerWindow(input: Pick<LedgerQuery, 'from' | 'to'>, timeZone: string) {
  if (input.from && input.to && input.from > input.to) throw new Error('The start date must not be after the end date');
  return {
    start: input.from ? localMidnight(input.from, timeZone) : null,
    end: input.to ? localMidnight(addDays(input.to, 1), timeZone) : null,
  };
}

type LedgerRow = {
  kind: 'PAYMENT' | 'CLIENT_PAYMENT' | 'DEPOSIT' | 'REFUND' | 'ONLINE';
  id: string;
  clientId: string;
  clientName: string;
  receivedAt: Date;
  method: string;
  reference: string | null;
  amountCents: number;
  status: 'RECORDED' | 'VOIDED' | 'REFUNDED' | (typeof onlineStates)[number];
  quoteId: string | null;
  quoteNumber: number | null;
  appliedTo: { invoiceId: string; number: number; amountCents: number }[];
  /** Paid online (a succeeded online payment's payment or deposit, or an online attempt), and through the test gateway. */
  online: boolean;
  test: boolean;
};

export async function paymentLedger(tx: Tx, companyId: string, query: unknown) {
  const input = parse(ledgerQuery, query);
  const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
  let window: ReturnType<typeof ledgerWindow>;
  try {
    window = ledgerWindow(input, company.timeZone);
  } catch (error) {
    throw new BadRequestException((error as Error).message);
  }
  const search = input.search ? `%${input.search.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : null;
  const numeric = input.search && /^#?\d{1,9}$/.test(input.search) ? Number(input.search.replace('#', '')) : null;
  const filters = Prisma.sql`
    WHERE TRUE
    ${input.kind === 'PAYMENT' ? Prisma.sql`AND kind IN ('PAYMENT', 'CLIENT_PAYMENT')` : input.kind === 'DEPOSIT' ? Prisma.sql`AND kind = 'DEPOSIT'` : input.kind === 'REFUND' ? Prisma.sql`AND kind = 'REFUND'` : input.kind === 'ONLINE' ? Prisma.sql`AND kind = 'ONLINE'` : Prisma.empty}
    ${input.status ? Prisma.sql`AND status = ${input.status}` : Prisma.empty}
    ${input.method ? Prisma.sql`AND method = ${input.method}` : Prisma.empty}
    ${window.start ? Prisma.sql`AND "receivedAt" >= ${window.start}` : Prisma.empty}
    ${window.end ? Prisma.sql`AND "receivedAt" < ${window.end}` : Prisma.empty}
    ${search ? Prisma.sql`AND ("clientName" ILIKE ${search} OR coalesce(reference, '') ILIKE ${search}${numeric !== null ? Prisma.sql` OR ${numeric} = ANY(numbers) OR "quoteNumber" = ${numeric}` : Prisma.empty})` : Prisma.empty}`;
  const ledger = Prisma.sql`
    WITH ledger AS (
      SELECT 'PAYMENT' AS kind, p.id, i."clientId", c.name AS "clientName", p."createdAt" AS "receivedAt", p.method, p.reference, p."amountCents", 'RECORDED' AS status,
        NULL::text AS "quoteId", NULL::int AS "quoteNumber", ARRAY[i.number] AS numbers,
        jsonb_build_array(jsonb_build_object('invoiceId', i.id, 'number', i.number, 'amountCents', p."amountCents")) AS "appliedTo", EXISTS (SELECT 1 FROM "OnlinePayment" o WHERE o."paymentId" = p.id) AS online, EXISTS (SELECT 1 FROM "OnlinePayment" o WHERE o."paymentId" = p.id AND o.provider = 'simulated') AS test
      FROM "Payment" p JOIN "Invoice" i ON i.id = p."invoiceId" JOIN "Client" c ON c.id = i."clientId"
      WHERE p."companyId" = ${companyId} AND p."clientPaymentId" IS NULL
      UNION ALL
      SELECT 'CLIENT_PAYMENT', cp.id, cp."clientId", c.name, cp."createdAt", cp.method, cp.reference, cp."amountCents", 'RECORDED', NULL, NULL,
        (SELECT array_agg(i.number ORDER BY i.number) FROM "Payment" p JOIN "Invoice" i ON i.id = p."invoiceId" WHERE p."clientPaymentId" = cp.id),
        (SELECT jsonb_agg(jsonb_build_object('invoiceId', i.id, 'number', i.number, 'amountCents', p."amountCents") ORDER BY i.number) FROM "Payment" p JOIN "Invoice" i ON i.id = p."invoiceId" WHERE p."clientPaymentId" = cp.id), false, false
      FROM "ClientPayment" cp JOIN "Client" c ON c.id = cp."clientId"
      WHERE cp."companyId" = ${companyId}
      UNION ALL
      SELECT 'DEPOSIT', d.id, d."clientId", c.name, d."receivedAt", d.method, d.reference, d."amountCents", CASE WHEN d."voidedAt" IS NULL THEN 'RECORDED' WHEN d."voidReason" = 'REFUNDED' THEN 'REFUNDED' ELSE 'VOIDED' END,
        d."quoteId", q.number,
        coalesce((SELECT array_agg(i.number ORDER BY i.number) FROM "DepositApplication" a JOIN "Invoice" i ON i.id = a."invoiceId" WHERE a."depositId" = d.id AND a."releasedAt" IS NULL), ARRAY[]::int[]),
        coalesce((SELECT jsonb_agg(jsonb_build_object('invoiceId', i.id, 'number', i.number, 'amountCents', a."amountCents") ORDER BY i.number) FROM "DepositApplication" a JOIN "Invoice" i ON i.id = a."invoiceId" WHERE a."depositId" = d.id AND a."releasedAt" IS NULL), '[]'::jsonb), EXISTS (SELECT 1 FROM "OnlinePayment" o WHERE o."depositId" = d.id), EXISTS (SELECT 1 FROM "OnlinePayment" o WHERE o."depositId" = d.id AND o.provider = 'simulated')
      FROM "Deposit" d JOIN "Client" c ON c.id = d."clientId" LEFT JOIN "Quote" q ON q.id = d."quoteId"
      WHERE d."companyId" = ${companyId}
      UNION ALL
      SELECT 'REFUND', r.id, i."clientId", c.name, r."refundedAt", r.method, r.reference, r."amountCents", 'REFUNDED', NULL, NULL, ARRAY[i.number],
        jsonb_build_array(jsonb_build_object('invoiceId', i.id, 'number', i.number, 'amountCents', r."amountCents")), false, false
      FROM "PaymentRefund" r JOIN "Invoice" i ON i.id = r."invoiceId" JOIN "Client" c ON c.id = i."clientId"
      WHERE r."companyId" = ${companyId}
      UNION ALL
      -- Part of a deposit's credit returned to the client (the deposit itself stays as received).
      SELECT 'REFUND', dr.id, d."clientId", c.name, dr."refundedAt", dr.method, dr.reference, dr."amountCents", 'REFUNDED', d."quoteId", q.number, ARRAY[]::int[], '[]'::jsonb, false, false
      FROM "DepositRefund" dr JOIN "Deposit" d ON d.id = dr."depositId" JOIN "Client" c ON c.id = d."clientId" LEFT JOIN "Quote" q ON q.id = d."quoteId"
      WHERE dr."companyId" = ${companyId}
      UNION ALL
      -- Payment states: an online payment that did not succeed (a succeeded one is its payment or deposit above), by when
      -- it was started; the reference is the provider's payment id, or the failure code.
      SELECT 'ONLINE', o.id, o."clientId", c.name, o."createdAt", coalesce(o.method, 'CARD'), coalesce(o."providerPaymentId", o."failureCode"), o."amountCents", o.status, o."quoteId", q.number,
        CASE WHEN i.id IS NULL THEN ARRAY[]::int[] ELSE ARRAY[i.number] END,
        CASE WHEN i.id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('invoiceId', i.id, 'number', i.number, 'amountCents', o."amountCents")) END, true, o.provider = 'simulated'
      FROM "OnlinePayment" o JOIN "Client" c ON c.id = o."clientId" LEFT JOIN "Invoice" i ON i.id = o."invoiceId" LEFT JOIN "Quote" q ON q.id = o."quoteId"
      WHERE o."companyId" = ${companyId} AND o.status <> 'SUCCEEDED'
    )`;
  const rows = await tx.$queryRaw<LedgerRow[]>(Prisma.sql`${ledger}
    SELECT kind, id, "clientId", "clientName", "receivedAt", method, reference, "amountCents", status, "quoteId", "quoteNumber", "appliedTo", online, test
    FROM ledger ${filters} ORDER BY "receivedAt" DESC, id ASC LIMIT ${input.limit} OFFSET ${input.offset}`);
  const [summary] = await tx.$queryRaw<
    {
      total: bigint;
      recordedCents: bigint | null;
      voidedCents: bigint | null;
      refundedCents: bigint | null;
      pendingCents: bigint | null;
      reviewCents: bigint | null;
    }[]
  >(Prisma.sql`${ledger}
    SELECT count(*) AS total, sum("amountCents") FILTER (WHERE status = 'RECORDED') AS "recordedCents", sum("amountCents") FILTER (WHERE status = 'VOIDED') AS "voidedCents", sum("amountCents") FILTER (WHERE status = 'REFUNDED') AS "refundedCents", sum("amountCents") FILTER (WHERE status = 'PENDING') AS "pendingCents", sum("amountCents") FILTER (WHERE status = 'REVIEW') AS "reviewCents" FROM ledger ${filters}`);
  return {
    items: rows.map((row) => ({
      ...row,
      kind:
        row.kind === 'DEPOSIT'
          ? ('DEPOSIT' as const)
          : row.kind === 'REFUND'
            ? ('REFUND' as const)
            : row.kind === 'ONLINE'
              ? ('ONLINE' as const)
              : ('PAYMENT' as const),
      multiInvoice: row.kind === 'CLIENT_PAYMENT',
      amountCents: Number(row.amountCents),
    })),
    total: Number(summary?.total ?? 0),
    limit: input.limit,
    offset: input.offset,
    totals: {
      recordedCents: Number(summary?.recordedCents ?? 0),
      voidedCents: Number(summary?.voidedCents ?? 0),
      refundedCents: Number(summary?.refundedCents ?? 0),
      pendingCents: Number(summary?.pendingCents ?? 0),
      reviewCents: Number(summary?.reviewCents ?? 0),
    },
    timeZone: company.timeZone,
  };
}
