import { Controller, Get, NotFoundException, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { accessibleJob, office } from '../common/access';
import { requirePermission } from '../common/permissions';
import { PrismaService } from '../common/prisma';
import { id, parse } from '../common/validation';
import { billingRecipientsForProperties } from '../crm/contact-policy';
import { reminderDocument } from '../reminders/reminder-hooks';
import { followUpRecipients } from '../work/job-follow-up-policy';
import { MAX_OTHER_ADDRESSES } from './recipient-choice';

// The recipients the send dialogs offer. The rules for a choice are in recipient-choice.ts.

/** A quote's or invoice's usual recipients now: the client and the billing contacts for every property it covers. */
export async function documentRecipients(
  db: Parameters<typeof reminderDocument>[0],
  companyId: string,
  kind: 'QUOTE' | 'INVOICE',
  documentId: string,
) {
  const document = await reminderDocument(db, companyId, kind, documentId);
  if (!document) throw new NotFoundException(kind === 'QUOTE' ? 'Quote not found' : 'Invoice not found');
  return { document, recipients: billingRecipientsForProperties(document.client, document.propertyScope) };
}

const otherEmailList = (value: unknown) =>
  (Array.isArray(value) ? value : []).flatMap((entry) =>
    entry && typeof entry === 'object' && typeof (entry as { address?: unknown }).address === 'string'
      ? [
          {
            address: (entry as { address: string }).address,
            type: String((entry as { type?: unknown }).type ?? 'OTHER'),
          },
        ]
      : [],
  );
const optionsQuery = z.object({ kind: z.enum(['QUOTE', 'INVOICE', 'JOB_FOLLOW_UP']), id }).strict();

@ApiTags('Email templates')
@Controller('email-recipients')
export class EmailRecipientsController {
  constructor(private readonly db: PrismaService) {}

  /** Who one email of a quote, invoice or job follow-up would go to, and the client's other addresses to add. */
  @Get() async options(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    const input = parse(optionsQuery, query);
    const companyId = req.actor.companyId;
    let recipients: { name: string | null; email: string; source: 'PRIMARY' | 'CONTACT' }[], clientId: string;
    if (input.kind === 'JOB_FOLLOW_UP') {
      requirePermission(req.actor, { switch: 'clientCommunications' });
      await accessibleJob(this.db, req.actor, input.id);
      const job = await this.db.job.findFirst({
        where: { id: input.id, companyId },
        select: {
          clientId: true,
          propertyId: true,
          client: {
            select: {
              email: true,
              jobFollowUpsEnabled: true,
              contacts: {
                select: {
                  email: true,
                  active: true,
                  jobFollowUpsEnabled: true,
                  properties: { select: { propertyId: true } },
                },
              },
            },
          },
        },
      });
      if (!job) throw new NotFoundException('Job not found');
      const primary = job.client.email?.trim().toLowerCase();
      recipients = followUpRecipients(job.client, job.propertyId).map((email) => ({
        name: null,
        email,
        source: email.toLowerCase() === primary ? ('PRIMARY' as const) : ('CONTACT' as const),
      }));
      clientId = job.clientId;
    } else {
      requirePermission(req.actor, { area: input.kind === 'QUOTE' ? 'quotes' : 'invoices', level: 'VIEW' });
      const { document, recipients: usual } = await documentRecipients(this.db, companyId, input.kind, input.id);
      recipients = usual.map((recipient) => ({
        name: recipient.name,
        email: recipient.email,
        source: recipient.source,
      }));
      clientId = document.clientId;
    }
    const client = await this.db.client.findFirstOrThrow({
      where: { id: clientId, companyId },
      select: { otherEmails: true },
    });
    const taken = new Set(recipients.map((recipient) => recipient.email.toLowerCase()));
    const clientEmails = otherEmailList(client.otherEmails).filter((entry) => !taken.has(entry.address.toLowerCase()));
    return { recipients, clientEmails, maxOthers: MAX_OTHER_ADDRESSES };
  }
}
