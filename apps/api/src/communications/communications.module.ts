import { Controller, Get, Module, Param, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthRequest } from '../auth/auth.module';
import { CommunicationsService } from './communications.service';
import { LocalMailAdapter } from './local-mail.adapter';
import { ChecklistsModule } from '../checklists/checklists.module';
import { RemindersModule } from '../reminders/reminders.module';
import { AppointmentRemindersModule } from '../reminders/appointment-reminders.module';
import { DocumentsModule } from '../documents/documents.module';
import { ProfitAlertsModule } from '../operations/profit-alerts.module';
import { AutomationsModule } from '../automations/automations.module';
import { RequirePermission } from '../common/permissions';
import { EmailTemplatesController } from './email-templates';
import { EmailReplyToController } from './email-reply-to';
import { EmailRecipientsController } from './email-recipients';
import { EmailDeliverabilityController, EmailFeedbackService, EmailFeedbackWebhookController } from './email-feedback';

@ApiTags('Communications')
@Controller('communications')
export class CommunicationsController {
  constructor(private readonly communications: CommunicationsService) {}
  @RequirePermission({ switch: 'clientCommunications' })
  @Get()
  @ApiOperation({ summary: 'Inspect durable outbox and local-only delivery configuration' })
  list(@Req() req: AuthRequest) {
    return this.communications.list(req.actor);
  }
  @RequirePermission({ switch: 'clientCommunications' })
  @Post(':id/retry')
  retry(@Req() req: AuthRequest, @Param('id') eventId: string) {
    return this.communications.retry(req.actor, eventId);
  }
}

@Module({
  imports: [
    ChecklistsModule,
    RemindersModule,
    DocumentsModule,
    AppointmentRemindersModule,
    ProfitAlertsModule,
    AutomationsModule,
  ],
  controllers: [
    CommunicationsController,
    EmailTemplatesController,
    EmailReplyToController,
    EmailRecipientsController,
    EmailFeedbackWebhookController,
    EmailDeliverabilityController,
  ],
  providers: [CommunicationsService, LocalMailAdapter, EmailFeedbackService],
  exports: [CommunicationsService],
})
export class CommunicationsModule {}
