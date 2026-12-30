import { Body, Controller, Get, Header, Module, Param, Post, Query, Req, StreamableFile } from '@nestjs/common';
import { ApiProduces, ApiTags } from '@nestjs/swagger';
import { AuthRequest } from '../auth/auth.module';
import { DocumentsModule } from '../documents/documents.module';
import { DeliveryService } from './delivery.service';
import { RequirePermission } from '../common/permissions';

@ApiTags('Batch invoice delivery')
@Controller('invoice-deliveries')
class DeliveryController {
  constructor(private readonly service: DeliveryService) {}
  @Get('options') options(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.options(req.actor, query);
  }
  @RequirePermission({ area: 'invoices', level: 'EDIT' })
  @Post('preview')
  preview(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.preview(req.actor, body);
  }
  @RequirePermission({ area: 'invoices', level: 'EDIT' })
  @Post()
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    return this.service.create(req.actor, body);
  }
  @Get(':id') get(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.service.get(req.actor, id);
  }
  @RequirePermission({ switch: 'showPricing' })
  @Get(':id/print/invoices')
  @Header('Cache-Control', 'private, no-store')
  @ApiProduces('application/pdf')
  async invoices(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.file(await this.service.printable(req.actor, id, 'invoices'));
  }
  // The two print files by email to the person who asks. They hold the invoices, so the rule is that of the download.
  @RequirePermission({ switch: 'showPricing' })
  @Post(':id/print/email')
  @Header('Cache-Control', 'no-store')
  emailPrintFiles(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.service.emailPrintFiles(req.actor, id, body);
  }
  @Get(':id/print/labels')
  @Header('Cache-Control', 'private, no-store')
  @ApiProduces('application/pdf')
  async labels(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.file(await this.service.printable(req.actor, id, 'labels'));
  }
  private file({ buffer, filename }: { buffer: Buffer; filename: string }) {
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
      length: buffer.length,
    });
  }
}

@Module({ imports: [DocumentsModule], controllers: [DeliveryController], providers: [DeliveryService] })
export class DeliveryModule {}
