import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { PrismaService } from '../common/prisma';
import { parse } from '../common/validation';

/**
 * Each person's own schedule settings: any user can change them, and they never affect what anyone else sees. The
 * defaults (no settings saved) are nested, grayed out, vertical and weekends shown, and changing them is not recorded
 * in the activity log (they change nothing but the person's own view).
 */
export const defaultScheduleSettings = {
  appointmentLayout: 'NESTED',
  completedStyle: 'GRAYED',
  dayOrientation: 'VERTICAL',
  showWeekends: true,
} as const;
export const scheduleSettingsInput = z
  .object({
    appointmentLayout: z.enum(['NESTED', 'STACKED']),
    completedStyle: z.enum(['GRAYED', 'STRIKETHROUGH']),
    dayOrientation: z.enum(['VERTICAL', 'HORIZONTAL']),
    showWeekends: z.boolean(),
  })
  .strict();

@ApiTags('Scheduling')
@Controller('schedule-settings')
export class ScheduleSettingsController {
  constructor(private readonly db: PrismaService) {}
  /** The signed-in person's settings (the defaults until they save some). */
  @Get() async get(@Req() req: AuthRequest) {
    const user = await this.db.user.findFirstOrThrow({
      where: { id: req.actor.id, companyId: req.actor.companyId },
      select: { scheduleSettings: true },
    });
    return { ...defaultScheduleSettings, ...((user.scheduleSettings as object | null) ?? {}) };
  }
  /** Saves all four settings for the signed-in person only. */
  @Put() async put(@Req() req: AuthRequest, @Body() body: unknown) {
    const input = parse(scheduleSettingsInput, body);
    await this.db.user.updateMany({
      where: { id: req.actor.id, companyId: req.actor.companyId },
      data: { scheduleSettings: input },
    });
    return input;
  }
}
