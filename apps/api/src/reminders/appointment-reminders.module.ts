import { Body, Controller, Get, Module, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthRequest } from '../auth/auth.module';
import { AppointmentRemindersService } from './appointment-reminders.service';
import { RequirePermission } from '../common/permissions';

/** Assessment and visit reminders. Office users read; administrators edit settings and send manual reminders. */
@ApiTags('Appointment reminders')
@Controller()
class AppointmentRemindersController {
  constructor(private readonly reminders: AppointmentRemindersService) {}
  @Get('appointment-reminder-settings') settings(@Req() req: AuthRequest) {
    return this.reminders.settings(req.actor);
  }
  @Patch('appointment-reminder-settings') edit(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.reminders.editSettings(req.actor, body);
  }
  @RequirePermission({ switch: 'clientCommunications' })
  @Get('visits/:id/reminders')
  visit(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.reminders.detail(req.actor, 'VISIT', id);
  }
  @Post('visits/:id/reminders') sendVisit(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.reminders.sendManual(req.actor, 'VISIT', id, body);
  }
  @RequirePermission({ switch: 'clientCommunications' })
  @Get('assessments/:id/reminders')
  assessment(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.reminders.detail(req.actor, 'ASSESSMENT', id);
  }
  @Post('assessments/:id/reminders') sendAssessment(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.reminders.sendManual(req.actor, 'ASSESSMENT', id, body);
  }
}

@Module({
  controllers: [AppointmentRemindersController],
  providers: [AppointmentRemindersService],
  exports: [AppointmentRemindersService],
})
export class AppointmentRemindersModule {}
