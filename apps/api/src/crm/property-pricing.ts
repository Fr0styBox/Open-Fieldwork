import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma';

type Db = PrismaService | Prisma.TransactionClient;

/** How many products and services the property page lists. */
export const RECENT_PRICING_LIMIT = 20;
/** How many line items of each kind are read to find them (newest documents first). */
const SCAN = 300;

export type PricedItem = {
  name: string;
  unitPriceCents: number;
  quantity: number;
  at: Date;
  source: { kind: 'QUOTE' | 'JOB' | 'INVOICE'; id: string; number: number };
};

/**
 * Each product or service on this property's quotes, jobs and single-property invoices with the price it last had
 * there, newest first. An item is the same when its name matches ignoring case and spaces; archived quotes, quote
 * options the client left out and void invoices do not count; a quote counts from when it was sent (else created), an
 * invoice from when it was issued (else created), a job from when it was created.
 */
export function latestPrices(entries: PricedItem[], limit = RECENT_PRICING_LIMIT) {
  const newest = new Map<string, PricedItem>();
  for (const entry of [...entries].sort(
    (a, b) => b.at.getTime() - a.at.getTime() || a.source.number - b.source.number,
  )) {
    const key = entry.name.trim().replace(/\s+/g, ' ').toLowerCase();
    if (key && !newest.has(key)) newest.set(key, entry);
  }
  return [...newest.values()].slice(0, limit);
}

/** `sees` tells which areas the user may view: prices from a document in another area are left out. */
export async function recentPropertyPricing(
  db: Db,
  companyId: string,
  propertyId: string,
  sees: (area: 'quotes' | 'jobs' | 'invoices') => boolean,
) {
  const line = { name: true, quantity: true, unitPriceCents: true } as const;
  const [quoteItems, jobItems, invoiceItems] = await Promise.all([
    db.quoteLineItem.findMany({
      where: {
        ...(sees('quotes') ? {} : { id: { in: [] } }),
        quote: { companyId, propertyId, status: { not: 'ARCHIVED' } },
        OR: [{ optional: false }, { selected: true }],
      },
      select: { ...line, quote: { select: { id: true, number: true, sentAt: true, createdAt: true } } },
      orderBy: [{ quote: { createdAt: 'desc' } }, { position: 'asc' }],
      take: SCAN,
    }),
    db.jobLineItem.findMany({
      where: { ...(sees('jobs') ? {} : { id: { in: [] } }), job: { companyId, propertyId } },
      select: { ...line, job: { select: { id: true, number: true, createdAt: true } } },
      orderBy: [{ job: { createdAt: 'desc' } }, { position: 'asc' }],
      take: SCAN,
    }),
    db.invoiceLineItem.findMany({
      where: {
        ...(sees('invoices') ? {} : { id: { in: [] } }),
        invoice: { companyId, propertyId, status: { not: 'VOID' } },
      },
      select: { ...line, invoice: { select: { id: true, number: true, issuedAt: true, createdAt: true } } },
      orderBy: [{ invoice: { createdAt: 'desc' } }, { position: 'asc' }],
      take: SCAN,
    }),
  ]);
  const entries: PricedItem[] = [
    ...quoteItems.map((item) => ({
      name: item.name,
      unitPriceCents: item.unitPriceCents,
      quantity: Number(item.quantity),
      at: item.quote.sentAt ?? item.quote.createdAt,
      source: { kind: 'QUOTE' as const, id: item.quote.id, number: item.quote.number },
    })),
    ...jobItems.map((item) => ({
      name: item.name,
      unitPriceCents: item.unitPriceCents,
      quantity: Number(item.quantity),
      at: item.job.createdAt,
      source: { kind: 'JOB' as const, id: item.job.id, number: item.job.number },
    })),
    ...invoiceItems.map((item) => ({
      name: item.name,
      unitPriceCents: item.unitPriceCents,
      quantity: Number(item.quantity),
      at: item.invoice.issuedAt ?? item.invoice.createdAt,
      source: { kind: 'INVOICE' as const, id: item.invoice.id, number: item.invoice.number },
    })),
  ];
  return latestPrices(entries);
}
