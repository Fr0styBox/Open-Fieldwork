import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  HttpCode,
  Module,
  NotFoundException,
  Post,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthRequest } from '../auth/auth.module';
import { accessibleJob } from '../common/access';
import { clientListOff, nameAndAddressOnly, ownScheduleOnly, requirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { id, parse } from '../common/validation';
import { assignedClients } from '../crm/client-scope';
import { bookingLabel } from '../intake/booking-policy';
import { signInUrl } from '../portal/client-hub-sign-in';
import { localDate } from '../time/time-policy';
import { clickToChatUrl, phoneHint, toE164, whatsappKinds, whatsappText, type WhatsappKind } from './whatsapp-policy';

const composeInput = z.object({ kind: z.enum(whatsappKinds), id }).strict();
type Target = {
  clientId: string;
  entityType: string;
  number?: number | null;
  title?: string | null;
  when?: Date | null;
  anytimeDay?: Date | null;
  address?: string | null;
  hub?: boolean;
};
const place = (property: { address: string; city: string | null } | null) =>
  property ? [property.address, property.city].filter(Boolean).join(', ') : null;

/**
 * Manual WhatsApp click-to-chat. Staff who may see a client, quote, job, visit, assessment or invoice get the
 * client's number in E.164 form, a message for the record and the wa.me link that opens WhatsApp with it; they review
 * it and press Send there. Open Fieldwork records only that WhatsApp was opened (audit `whatsapp.opened`, with the
 * number's last four digits), never that anything was sent or delivered.
 */
@ApiTags('Communications')
@Controller('whatsapp')
export class WhatsappController {
  constructor(private readonly db: PrismaService) {}

  @Post('messages')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Prepare a WhatsApp click-to-chat link for a client or record (opens WhatsApp; never sends or tracks delivery)',
  })
  async compose(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = parse(composeInput, body);
    const actor = req.actor,
      companyId = actor.companyId;
    // The client's contact details are outside the NAME_ADDRESS client level.
    if (nameAndAddressOnly(actor))
      throw new ForbiddenException('View full client and property info permission required');
    const target = await this.target(req, input.kind, input.id);
    const [client, company] = await Promise.all([
      this.db.client.findFirstOrThrow({
        where: { id: target.clientId, companyId },
        select: { name: true, firstName: true, phone: true },
      }),
      this.db.company.findUniqueOrThrow({
        where: { id: companyId },
        select: { name: true, country: true, timeZone: true, clientHubKey: true },
      }),
    ]);
    const phone = toE164(client.phone, company.country);
    if (!phone.ok) throw new ConflictException({ code: 'WHATSAPP_NUMBER', message: phone.problem });
    const when = target.when
      ? bookingLabel(target.when, company.timeZone)
      : target.anytimeDay
        ? `${localDate(target.anytimeDay, company.timeZone)}, any time that day`
        : null;
    const text = whatsappText({
      kind: input.kind,
      company: company.name,
      clientName: client.name,
      firstName: client.firstName,
      number: target.number,
      title: target.title,
      when,
      address: target.address,
      hubUrl: target.hub ? signInUrl(company.clientHubKey) : null,
    });
    await record(this.db, actor, 'whatsapp.opened', target.entityType, input.id, {
      kind: input.kind,
      clientId: target.clientId,
      phone: phoneHint(phone.e164),
    });
    return { phone: phone.e164, text, url: clickToChatUrl(phone.e164, text), status: 'OPENED' as const };
  }

  /** The record, if this person may see it (the same rules as its own screen), and what the message says about it. */
  private async target(req: AuthRequest, kind: WhatsappKind, recordId: string): Promise<Target> {
    const actor = req.actor,
      companyId = actor.companyId,
      field = actor.role === 'FIELD';
    const officeOnly = () => {
      if (field) throw new ForbiddenException('Office permission required');
    };
    if (kind === 'CLIENT') {
      officeOnly();
      const client = await this.db.client.findFirst({
        where: { id: recordId, companyId, ...(clientListOff(actor) ? assignedClients(actor.id) : {}) },
        select: { id: true },
      });
      if (!client) throw new NotFoundException('Client not found');
      return { clientId: client.id, entityType: 'client' };
    }
    if (kind === 'QUOTE') {
      officeOnly();
      requirePermission(actor, { area: 'quotes', level: 'VIEW' });
      const quote = await this.db.quote.findFirst({
        where: { id: recordId, companyId },
        select: { clientId: true, number: true, title: true, status: true },
      });
      if (!quote) throw new NotFoundException('Quote not found');
      return {
        clientId: quote.clientId,
        entityType: 'quote',
        number: quote.number,
        title: quote.title,
        hub: quote.status !== 'DRAFT',
      };
    }
    if (kind === 'INVOICE') {
      officeOnly();
      requirePermission(actor, { area: 'invoices', level: 'VIEW' });
      const invoice = await this.db.invoice.findFirst({
        where: { id: recordId, companyId },
        select: { clientId: true, number: true, title: true, status: true },
      });
      if (!invoice) throw new NotFoundException('Invoice not found');
      return {
        clientId: invoice.clientId,
        entityType: 'invoice',
        number: invoice.number,
        title: invoice.title,
        hub: !['DRAFT', 'VOID'].includes(invoice.status),
      };
    }
    if (kind === 'JOB') {
      const job = await this.db.$transaction((tx) => accessibleJob(tx, actor, recordId));
      return { clientId: job.clientId, entityType: 'job', number: job.number, title: job.title };
    }
    if (kind === 'VISIT') {
      if (!field) requirePermission(actor, { area: 'jobs', level: 'VIEW' });
      const visit = await this.db.visit.findFirst({
        where: {
          id: recordId,
          companyId,
          ...(ownScheduleOnly(actor) ? { assignments: { some: { userId: actor.id } } } : {}),
        },
        select: {
          startAt: true,
          anytime: true,
          job: { select: { clientId: true, title: true, property: { select: { address: true, city: true } } } },
        },
      });
      if (!visit) throw new NotFoundException('Visit not found');
      return {
        clientId: visit.job.clientId,
        entityType: 'visit',
        title: visit.job.title,
        when: visit.anytime ? null : visit.startAt,
        anytimeDay: visit.anytime ? visit.startAt : null,
        address: place(visit.job.property),
      };
    }
    if (!field) requirePermission(actor, { area: 'requests', level: 'VIEW' });
    const assessment = await this.db.requestAssessment.findFirst({
      where: {
        id: recordId,
        companyId,
        ...(ownScheduleOnly(actor) ? { assignments: { some: { userId: actor.id } } } : {}),
      },
      select: {
        startAt: true,
        anytime: true,
        request: { select: { clientId: true, title: true, property: { select: { address: true, city: true } } } },
      },
    });
    if (!assessment) throw new NotFoundException('Assessment not found');
    return {
      clientId: assessment.request.clientId,
      entityType: 'assessment',
      title: assessment.request.title,
      when: assessment.anytime ? null : assessment.startAt,
      anytimeDay: assessment.anytime ? assessment.startAt : null,
      address: place(assessment.request.property),
    };
  }
}

@Module({ controllers: [WhatsappController] })
export class WhatsappModule {}
