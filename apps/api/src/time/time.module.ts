import { Body, Controller, Get, Module, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthRequest } from '../auth/auth.module';
import { TimeService } from './time.service';
import { RequirePermission } from '../common/permissions';
@ApiTags('Time tracking')
@Controller()
class TimeController {
  constructor(private readonly time: TimeService) {}
  @Get('time-categories') categories(@Req() req: AuthRequest) {
    return this.time.categories(req.actor);
  }
  // Changing settings is limited to
  // office users with everyone's timesheets, and administrators.
  @RequirePermission({ timesheets: 'ALL' })
  @Post('time-categories')
  createCategory(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.time.createCategory(req.actor, body);
  }
  @RequirePermission({ timesheets: 'ALL' })
  @Patch('time-categories/:id')
  editCategory(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.time.editCategory(req.actor, id, body);
  }
  @Get('time-settings') settings(@Req() req: AuthRequest) {
    return this.time.settings(req.actor);
  }
  @RequirePermission({ timesheets: 'ALL' })
  @Patch('time-settings')
  editSettings(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.time.editSettings(req.actor, body);
  }
  @Get('timers/active') active(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.time.active(req.actor, query);
  }
  @Post('timers/start') start(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.time.start(req.actor, body);
  }
  @Post('timers/:id/stop') stop(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.time.stop(req.actor, id, body);
  }
  @Get('time-entries') async list(
    @Req() req: AuthRequest,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.time.list(req.actor, query);
    res.setHeader('X-Total-Count', result.total);
    res.setHeader('X-Result-Limit', result.limit);
    res.setHeader('X-Result-Offset', result.offset);
    return result.entries;
  }
  // The TIMERS level cannot enter or change time by hand.
  @RequirePermission({ timesheets: 'OWN' })
  @Post('time-entries')
  manual(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.time.manual(req.actor, body);
  }
  @RequirePermission({ timesheets: 'OWN' })
  @Patch('time-entries/:id')
  edit(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.time.edit(req.actor, id, body);
  }
  @RequirePermission({ timesheets: 'OWN' })
  @Post('time-entries/:id/delete')
  remove(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.time.remove(req.actor, id, body);
  }
  @Get('time-entries/:id/history') history(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.time.history(req.actor, id);
  }
  @Get('timesheets') timesheet(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.time.timesheet(req.actor, query);
  }
  @RequirePermission({ timesheets: 'ALL' })
  @Post('timesheets/approve')
  approve(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.time.review(req.actor, body, false);
  }
  @Post('timesheets/confirm-payroll') payroll(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.time.review(req.actor, body, true);
  }
}
@Module({ controllers: [TimeController], providers: [TimeService] })
export class TimeModule {}
