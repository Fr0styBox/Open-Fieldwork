import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Module,
  NotFoundException,
  Param,
  Post,
  Req,
  StreamableFile,
} from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { AuthRequest } from '../auth/auth.module';
import { DocumentsService } from './documents.service';
import { RequirePermission } from '../common/permissions';
import { StorageModule } from '../storage/storage.module';
import { BrandingService } from './branding.service';
import { JobSignaturesController } from './job-signatures';
import { ItemImagesController, ItemImagesService } from './item-images';
import { EmailAttachmentsController, EmailAttachmentsService, NoteExportController } from './email-attachments';

@ApiTags('Customer-facing PDF documents')
@Controller()
class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}
  @RequirePermission({ switch: 'showPricing' })
  @Get('quotes/:id/pdf')
  @Header('Cache-Control', 'private, no-store')
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description: 'Current customer-facing quote PDF; office access required',
    schema: { type: 'string', format: 'binary' },
  })
  async quote(@Req() req: AuthRequest, @Param('id') id: string) {
    const { buffer, filename } = await this.documents.pdf(req.actor, 'quote', id);
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
      length: buffer.length,
    });
  }
  @RequirePermission({ switch: 'showPricing' })
  @Get('quotes/:id/versions/:versionId/pdf')
  @Header('Cache-Control', 'private, no-store')
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description:
      'Internal PDF of an accepted quote version, rendered from the terms the client accepted; office access required',
    schema: { type: 'string', format: 'binary' },
  })
  async quoteVersion(@Req() req: AuthRequest, @Param('id') id: string, @Param('versionId') versionId: string) {
    const { buffer, filename } = await this.documents.quoteVersionPdf(req.actor, id, versionId);
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
      length: buffer.length,
    });
  }
  @RequirePermission({ switch: 'showPricing' })
  @Get('invoices/:id/pdf')
  @Header('Cache-Control', 'private, no-store')
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description: 'Current customer-facing invoice PDF; office access required',
    schema: { type: 'string', format: 'binary' },
  })
  async invoice(@Req() req: AuthRequest, @Param('id') id: string) {
    const { buffer, filename } = await this.documents.pdf(req.actor, 'invoice', id);
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
      length: buffer.length,
    });
  }
  /** The receipt of one payment on an invoice, as clients download it from client hub. */
  @RequirePermission({ switch: 'showPricing' })
  @Get('payments/:id/receipt')
  @Header('Cache-Control', 'private, no-store')
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description: 'Receipt PDF of a recorded payment on an invoice; office access required',
    schema: { type: 'string', format: 'binary' },
  })
  async receipt(@Req() req: AuthRequest, @Param('id') id: string) {
    const { buffer, filename } = await this.documents.staffReceiptPdf(req.actor, id);
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
      length: buffer.length,
    });
  }
  /** The settings' live preview, a sample PDF with unsaved settings (administrators). */
  @Post('settings/document-preview')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ApiProduces('application/pdf')
  @ApiOperation({
    summary:
      'A sample quote, invoice or job PDF with the saved company details and the unsaved branding and document settings given; nothing is stored',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['kind'],
      properties: {
        kind: { type: 'string', enum: ['QUOTE', 'INVOICE', 'JOB'] },
        branding: { type: 'object', description: 'Unsaved branding settings (as PATCH /settings)' },
        documents: { type: 'object', description: 'Unsaved client document settings (as PATCH /settings)' },
      },
    },
  })
  async preview(@Req() req: AuthRequest, @Body() body: unknown) {
    const { buffer, filename } = await this.documents.previewPdf(req.actor, body);
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `inline; filename="${filename}"`,
      length: buffer.length,
    });
  }
}
/** The company logo. Administrators upload, replace and remove it; every signed-in user can see it. */
@ApiTags('Company branding')
@Controller('settings/logo')
class BrandingController {
  constructor(private readonly branding: BrandingService) {}
  @Post()
  @ApiOperation({ summary: 'Request a logo upload (PNG or JPEG, at most 5 MB); returns a five-minute signed PUT URL' })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['fileName', 'contentType', 'size'],
      properties: {
        fileName: { type: 'string', minLength: 1, maxLength: 200 },
        contentType: { type: 'string', enum: ['image/png', 'image/jpeg'] },
        size: { type: 'integer', minimum: 1, maximum: 5242880 },
      },
    },
  })
  begin(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.branding.beginLogo(req.actor, body);
  }
  @Post(':id/complete')
  @ApiOperation({ summary: 'Check the uploaded image, seal a private copy and make it the current logo' })
  complete(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.branding.completeLogo(req.actor, id, body);
  }
  @Delete()
  @ApiOperation({ summary: 'Stop using a logo; earlier logos stay in the history' })
  remove(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.branding.removeLogo(req.actor, body);
  }
  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiProduces('image/png', 'image/jpeg')
  async current(@Req() req: AuthRequest) {
    const logo = await this.branding.currentLogo(req.actor.companyId);
    if (!logo) throw new NotFoundException('No logo');
    return new StreamableFile(logo.bytes, { type: logo.contentType, disposition: 'inline', length: logo.bytes.length });
  }
}
@Module({
  imports: [StorageModule],
  controllers: [
    DocumentsController,
    BrandingController,
    JobSignaturesController,
    ItemImagesController,
    EmailAttachmentsController,
    NoteExportController,
  ],
  providers: [DocumentsService, BrandingService, ItemImagesService, EmailAttachmentsService],
  exports: [DocumentsService, BrandingService, ItemImagesService, EmailAttachmentsService],
})
export class DocumentsModule {}
