import { ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../common/prisma';
import { DocumentsService } from '../documents/documents.service';
import { mergePdfs, renderMailingLabels } from '../documents/print-outputs';

/** A delivery result row as stored with the delivery (only what the label file needs). */
type StoredItem = { outcome: string; clientId: string; labelAddress: string[] | null };

/**
 * The two print files of a print delivery, rendered on request: the printed invoices merged into one PDF, and one
 * mailing label per client with a billing address. Used by the downloads and by the email of the files to the person
 * who asks.
 */
export async function deliveryPrintFile(
  db: PrismaService,
  documents: DocumentsService,
  companyId: string,
  deliveryId: string,
  kind: 'invoices' | 'labels',
) {
  const delivery = await db.invoiceDelivery.findFirst({
    where: { id: deliveryId, companyId },
    select: {
      method: true,
      labelFormat: true,
      result: true,
      items: { where: { outcome: 'PRINTED' }, orderBy: { position: 'asc' }, select: { invoiceId: true } },
    },
  });
  if (!delivery) throw new NotFoundException('Delivery not found');
  if (delivery.method !== 'PRINT') throw new ConflictException('Only print deliveries have printable files');
  const suffix = deliveryId.slice(-8);
  if (kind === 'invoices') {
    const buffers: Buffer[] = [];
    for (const item of delivery.items) buffers.push((await documents.invoicePdf(companyId, item.invoiceId)).buffer);
    return {
      buffer: await mergePdfs(buffers, `Invoices for mailing ${suffix}`),
      filename: `invoice-delivery-${suffix}-invoices.pdf`,
      count: delivery.items.length,
    };
  }
  const stored = (delivery.result as { items?: StoredItem[] }).items ?? [],
    seen = new Set<string>(),
    addresses: string[][] = [];
  for (const item of stored)
    if (item.outcome === 'PRINTED' && item.labelAddress?.length && !seen.has(item.clientId)) {
      seen.add(item.clientId);
      addresses.push(item.labelAddress);
    }
  if (!addresses.length) throw new ConflictException('No client in this delivery has a billing address for a label');
  const company = await db.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { name: true, address: true },
  });
  const returnAddress = [
    company.name,
    ...(company.address ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  ];
  const buffer = await renderMailingLabels(
    delivery.labelFormat as 'AVERY_5160' | 'AVERY_7160' | 'ENVELOPE_10',
    addresses,
    { title: `Mailing labels ${suffix}`, author: company.name, returnAddress },
  );
  return { buffer, filename: `invoice-delivery-${suffix}-labels.pdf`, count: addresses.length };
}

/** The largest the two files may be together in one email (the local mail limit); bigger runs are downloaded. */
export const MAX_PRINT_EMAIL_BYTES = 10 * 1024 * 1024;
