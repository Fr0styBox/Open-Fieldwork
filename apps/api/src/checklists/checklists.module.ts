import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Module,
  Param,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { ApiTags } from '@nestjs/swagger';
import { AuthRequest } from '../auth/auth.module';
import { StorageModule } from '../storage/storage.module';
import { ChecklistsService } from './checklists.service';
import { ChecklistAssetsService } from './checklist-assets.service';
import { RequirePermission } from '../common/permissions';
@ApiTags('Checklists and forms')
@Controller()
class ChecklistsController {
  constructor(
    private readonly forms: ChecklistsService,
    private readonly assets: ChecklistAssetsService,
  ) {}
  @Get('checklist-templates') templates(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.forms.templates(req.actor, query);
  }
  @Post('checklist-templates') create(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.forms.createTemplate(req.actor, body);
  }
  @Get('checklist-templates/:id') template(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.forms.getTemplate(req.actor, id);
  }
  @Patch('checklist-templates/:id') update(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.forms.updateTemplate(req.actor, id, body);
  }
  @Get('jobs/:id/checklists') job(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.forms.jobForms(req.actor, id);
  }
  @Post('jobs/:id/checklists') attachJob(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.forms.attachJob(req.actor, id, body);
  }
  @Get('visits/:id/checklists') visit(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.forms.targetForms(req.actor, 'VISIT', id);
  }
  @Post('visits/:id/checklists') attachVisit(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.forms.attachTarget(req.actor, 'VISIT', id, body);
  }
  @Get('assessments/:id/checklists') assessment(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.forms.targetForms(req.actor, 'ASSESSMENT', id);
  }
  @Post('assessments/:id/checklists') attachAssessment(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.forms.attachTarget(req.actor, 'ASSESSMENT', id, body);
  }
  @Get('visits/:id/checklist-status') visitStatus(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.forms.status(req.actor, 'VISIT', id);
  }
  @Get('assessments/:id/checklist-status') assessmentStatus(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.forms.status(req.actor, 'ASSESSMENT', id);
  }
  @Get('checklist-instances/:id') instance(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.forms.get(req.actor, id);
  }
  @Post('checklist-instances/:id/save') save(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.forms.save(req.actor, id, body);
  }
  @Get('checklist-instances/:id/history') history(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.forms.history(req.actor, id);
  }
  @Post('checklist-instances/:id/assets') upload(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.assets.begin(req.actor, id, body);
  }
  @Post('checklist-assets/:id/complete') completeUpload(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.assets.complete(req.actor, id);
  }
  @Get('checklist-assets/:id/download') downloadAsset(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Query('download') download?: string,
  ) {
    return this.assets.download(req.actor, id, download === '1');
  }
  @Get('checklist-instances/:id/pdf')
  @Header('Cache-Control', 'private, no-store')
  async pdf(@Req() req: AuthRequest, @Param('id') id: string) {
    const result = await this.forms.pdf(req.actor, id);
    return new StreamableFile(result.buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="${result.filename}"`,
      length: result.buffer.length,
    });
  }
  @Post('checklist-instances/:id/email') email(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.forms.email(req.actor, id, body);
  }
  @RequirePermission({ switch: 'reports' })
  @Get('checklist-reports')
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.forms.report(req.actor, query);
  }
  @RequirePermission({ switch: 'reports' })
  @Get('checklist-reports/csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="checklist-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.forms.csv(req.actor, query);
  }
  // The report's CSV emailed to the person who asks.
  @RequirePermission({ switch: 'reports' })
  @Post('checklist-reports/email')
  @HttpCode(202)
  emailReport(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.forms.emailReport(req.actor, body);
  }
}
@Module({
  imports: [StorageModule, DocumentsModule],
  controllers: [ChecklistsController],
  providers: [ChecklistsService, ChecklistAssetsService],
  exports: [ChecklistsService],
})
export class ChecklistsModule {}
