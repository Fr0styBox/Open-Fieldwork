import { Body, Controller, Get, Module, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthRequest } from '../auth/auth.module';
import { RemindersService } from './reminders.service';
import { RequirePermission } from '../common/permissions';
@ApiTags('Automated follow-ups and local reminders')
@Controller()
class RemindersController {
  constructor(private readonly reminders: RemindersService) {}
  @Get('reminder-settings') settings(@Req() req: AuthRequest) {
    return this.reminders.settings(req.actor);
  }
  @Patch('reminder-settings') editSettings(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.reminders.editSettings(req.actor, body);
  }
  @Post('reminder-settings/preview') preview(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.reminders.preview(req.actor, body);
  }
  @RequirePermission({ switch: 'clientCommunications' })
  @Get('reminders')
  list(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.reminders.list(req.actor, query);
  }
  @RequirePermission({ switch: 'clientCommunications' })
  @Get('quotes/:id/reminders')
  quote(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.reminders.detail(req.actor, 'QUOTE', id);
  }
  @RequirePermission({ switch: 'clientCommunications' })
  @Get('invoices/:id/reminders')
  invoice(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.reminders.detail(req.actor, 'INVOICE', id);
  }
  @RequirePermission({ area: 'quotes', level: 'EDIT' })
  @Patch('quotes/:id/reminders')
  pauseQuote(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.reminders.pause(req.actor, 'QUOTE', id, body);
  }
  @RequirePermission({ area: 'invoices', level: 'EDIT' })
  @Patch('invoices/:id/reminders')
  pauseInvoice(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.reminders.pause(req.actor, 'INVOICE', id, body);
  }
  @RequirePermission({ switch: 'clientCommunications' })
  @Post('reminders/:id/cancel')
  cancel(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.reminders.cancel(req.actor, id, body);
  }
  @RequirePermission({ switch: 'clientCommunications' })
  @Post('reminders/:id/send')
  send(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.reminders.sendNow(req.actor, id, body);
  }
}
@Module({ controllers: [RemindersController], providers: [RemindersService], exports: [RemindersService] })
export class RemindersModule {}
