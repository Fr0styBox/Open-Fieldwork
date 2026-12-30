import {
  Body,
  ConflictException,
  Controller,
  Get,
  Module,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { admin, office } from '../common/access';
import { RequirePermission } from '../common/permissions';
import { enqueue, PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { fieldChanges } from '../crm/request-activity';
import { memberHoursInput, readHours, readMemberHours, serviceAreaInput } from './booking-policy';

const declineInput = z
  .object({ message: z.string().trim().max(2000).optional(), notify: z.boolean().optional().default(true) })
  .strict();
export const DECLINED_REASON = 'Booking declined';

/**
 * The service area and each member's online-booking hours, set by administrators. Contract:
 * docs/features/online-booking.md.
 */
@ApiTags('Online booking')
@Controller('booking')
class BookingSettingsController {
  constructor(private readonly db: PrismaService) {}

  @Get('settings') async settings(@Req() req: AuthRequest) {
    admin(req.actor);
    const [company, users, forms] = await Promise.all([
      this.db.company.findUniqueOrThrow({
        where: { id: req.actor.companyId },
        select: { timeZone: true, businessHours: true, serviceAreaCodes: true },
      }),
      this.db.user.findMany({
        where: { companyId: req.actor.companyId, active: true },
        select: { id: true, name: true, role: true, bookingHours: true },
        orderBy: { name: 'asc' },
      }),
      this.db.requestForm.findMany({
        where: { companyId: req.actor.companyId, serviceAreaOnly: true },
        select: { id: true, title: true },
      }),
    ]);
    return {
      timeZone: company.timeZone,
      businessHours: readHours(company.businessHours),
      serviceArea: company.serviceAreaCodes,
      areaForms: forms,
      members: users.map((user) => ({
        id: user.id,
        name: user.name,
        role: user.role,
        hours: readMemberHours(user.bookingHours),
      })),
    };
  }

  @Put('service-area')
  @ApiOperation({ summary: 'Replace the company service area (postal codes; a trailing * covers a prefix)' })
  saveArea(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const codes = parse(serviceAreaInput, body);
    return this.db.serial(async (tx) => {
      const before = await tx.company.findUniqueOrThrow({
        where: { id: req.actor.companyId },
        select: { serviceAreaCodes: true },
      });
      if (!codes.length) {
        const forms = await tx.requestForm.findMany({
          where: { companyId: req.actor.companyId, serviceAreaOnly: true },
          select: { title: true },
        });
        if (forms.length)
          throw new ConflictException({
            code: 'SERVICE_AREA_IN_USE',
            message: `Turn off "Only clients in the service area" on ${forms.map((form) => `"${form.title}"`).join(', ')} first`,
          });
      }
      await tx.company.update({ where: { id: req.actor.companyId }, data: { serviceAreaCodes: codes } });
      await record(tx, req.actor, 'booking.service_area_updated', 'company', req.actor.companyId, {
        before: before.serviceAreaCodes.length,
        after: codes.length,
        added: codes.filter((code) => !before.serviceAreaCodes.includes(code)).slice(0, 50),
        removed: before.serviceAreaCodes.filter((code) => !codes.includes(code)).slice(0, 50),
      });
      return { serviceArea: codes };
    });
  }

  @Put('members/:id/hours')
  @ApiOperation({ summary: 'Set when a team member can be booked online; null follows the business hours' })
  saveHours(@Req() req: AuthRequest, @Param('id') userId: string, @Body() body: unknown) {
    admin(req.actor);
    const { hours } = parse(memberHoursInput, body);
    return this.db.serial(async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: userId, companyId: req.actor.companyId },
        select: { id: true, name: true },
      });
      if (!user) throw new NotFoundException('Team member not found');
      await tx.user.update({ where: { id: userId }, data: { bookingHours: hours === null ? Prisma.DbNull : hours } });
      await record(tx, req.actor, 'booking.member_hours_updated', 'user', userId, {
        name: user.name,
        followsBusinessHours: hours === null,
      });
      return { id: user.id, hours };
    });
  }
}

/**
 * Review and approve booking requests: a booking held for approval is accepted, which confirms it and emails
 * the client, or declined, which marks the request lost, frees the time and can email the client a note.
 */
@ApiTags('Online booking')
@Controller('requests/:id/booking')
class BookingApprovalController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ area: 'requests', level: 'EDIT' })
  @Post('accept')
  @ApiOperation({
    summary: 'Accept a booking awaiting approval; the client gets a booking confirmation (local mailbox)',
  })
  accept(@Req() req: AuthRequest, @Param('id') requestId: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const request = await this.booked(tx, req.actor.companyId, requestId);
      if (!request.approvalPending) {
        if (request.approvedAt) return { accepted: true, approvedAt: request.approvedAt, emailed: false };
        throw new ConflictException({ code: 'NOT_PENDING', message: 'This booking is not waiting for approval' });
      }
      const assessment = request.assessment;
      if (!assessment?.startAt || assessment.status !== 'SCHEDULED')
        throw new ConflictException({
          code: 'BOOKING_NOT_SCHEDULED',
          message: 'This booking no longer has a scheduled assessment',
        });
      const approvedAt = new Date();
      await tx.serviceRequest.update({
        where: { id: requestId },
        data: { approvalPending: false, approvedAt, approvedById: req.actor.id },
      });
      const emailed = !!request.client.email;
      if (emailed)
        await enqueue(tx, req.actor.companyId, 'request.booking_confirmed', { requestId, senderId: req.actor.id });
      await record(tx, req.actor, 'request.booking_accepted', 'request', requestId, {
        assessmentId: assessment.id,
        startAt: assessment.startAt.toISOString(),
        emailed,
      });
      return { accepted: true, approvedAt, emailed };
    });
  }

  @RequirePermission({ area: 'requests', level: 'EDIT' })
  @Post('decline')
  @ApiOperation({
    summary:
      'Decline a booking awaiting approval: the request is marked lost, the held time is freed and the client can be emailed',
  })
  decline(@Req() req: AuthRequest, @Param('id') requestId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(declineInput, body ?? {});
    return this.db.serial(async (tx) => {
      const request = await this.booked(tx, req.actor.companyId, requestId);
      if (!request.approvalPending) {
        if (request.lostReason === DECLINED_REASON && request.status === 'ARCHIVED')
          return { declined: true, lostAt: request.lostAt, emailed: false };
        throw new ConflictException({ code: 'NOT_PENDING', message: 'This booking is not waiting for approval' });
      }
      const now = new Date();
      const cancelled = await tx.requestAssessment.updateMany({
        where: { requestId, status: { in: ['SCHEDULED', 'IN_PROGRESS'] } },
        data: { status: 'CANCELLED' },
      });
      // Like Mark as lost, open sales tasks are completed.
      await tx.opportunityTask.updateMany({
        where: { companyId: req.actor.companyId, requestId, completedAt: null },
        data: { completedAt: now, completedById: req.actor.id },
      });
      await tx.serviceRequest.update({
        where: { id: requestId },
        data: {
          status: 'ARCHIVED',
          approvalPending: false,
          lostAt: now,
          lostById: req.actor.id,
          lostReason: DECLINED_REASON,
        },
      });
      const emailed = input.notify && !!request.client.email && !!input.message;
      if (emailed)
        await enqueue(tx, req.actor.companyId, 'request.booking_declined', {
          requestId,
          message: input.message!,
          senderId: req.actor.id,
        });
      await record(tx, req.actor, 'request.booking_declined', 'request', requestId, {
        cancelledAssessments: cancelled.count,
        emailed,
        changes: fieldChanges([['status', request.status, 'ARCHIVED']]),
      });
      return { declined: true, lostAt: now, emailed };
    });
  }

  private async booked(tx: Prisma.TransactionClient, companyId: string, requestId: string) {
    const request = await tx.serviceRequest.findFirst({
      where: { id: requestId, companyId },
      select: {
        id: true,
        status: true,
        bookedAt: true,
        approvalPending: true,
        approvedAt: true,
        lostAt: true,
        lostReason: true,
        client: { select: { email: true } },
        assessment: { select: { id: true, status: true, startAt: true } },
      },
    });
    if (!request) throw new NotFoundException('Request not found');
    if (!request.bookedAt)
      throw new ConflictException({ code: 'NOT_BOOKED', message: 'This request was not booked online' });
    return request;
  }
}

@Module({ controllers: [BookingSettingsController, BookingApprovalController] })
export class BookingModule {}
