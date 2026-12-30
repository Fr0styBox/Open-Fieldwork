import { Body, Controller, Get, Module, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthRequest } from '../auth/auth.module';
import { BillingModule } from '../finance/billing.module';
import { InvoicingService } from './invoicing.service';
import { RequirePermission } from '../common/permissions';
@ApiTags('Internal invoicing')
@Controller()
class InvoicingController {
  constructor(private readonly service: InvoicingService) {}
  @Get('invoicing-settings') settings(@Req() req: AuthRequest) {
    return this.service.settings(req.actor);
  }
  @Patch('invoicing-settings') editSettings(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.editSettings(req.actor, body);
  }
  @Get('invoicing-options') options(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.options(req.actor, query);
  }
  @Get('jobs/:id/invoicing-plan') plan(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.plan(req.actor, id);
  }
  @RequirePermission({ area: 'jobs', level: 'EDIT' })
  @Post('jobs/:id/invoicing-plan/preview')
  previewPlan(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.service.previewPlan(req.actor, id, body);
  }
  @RequirePermission({ area: 'jobs', level: 'EDIT' })
  @Patch('jobs/:id/invoicing-plan')
  editPlan(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.service.editPlan(req.actor, id, body);
  }
  @Get('invoicing-reminders') list(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.list(req.actor, query);
  }
  @RequirePermission({ area: 'jobs', level: 'EDIT' })
  @Post('invoicing-reminders')
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.create(req.actor, body);
  }
  @RequirePermission({ area: 'invoices', level: 'EDIT' })
  @Post('invoicing-reminders/preview-invoice')
  previewInvoice(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.previewInvoice(req.actor, body);
  }
  @Get('invoicing-reminders/:id') get(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.get(req.actor, id);
  }
  @RequirePermission({ area: 'jobs', level: 'EDIT' })
  @Patch('invoicing-reminders/:id')
  edit(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.service.edit(req.actor, id, body);
  }
  @RequirePermission({ area: 'jobs', level: 'EDIT' })
  @Post('invoicing-reminders/:id/dismiss')
  dismiss(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.service.dismiss(req.actor, id, body);
  }
  @Get('invoicing-reminders/:id/history') history(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.history(req.actor, id);
  }
}
@Module({
  imports: [BillingModule],
  controllers: [InvoicingController],
  providers: [InvoicingService],
  exports: [InvoicingService],
})
export class InvoicingModule {}
