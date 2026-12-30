import { Body, Controller, Get, Module, Param, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { parse, id } from '../common/validation';
import { BatchService } from './batch.service';
import { RequirePermission } from '../common/permissions';
@ApiTags('Combined draft invoices')
@Controller('invoice-batches')
class BatchController {
  constructor(private readonly service: BatchService) {}
  @Get('options') options(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.options(
      req.actor,
      parse(
        z
          .object({
            clientId: id.optional(),
            search: z.string().trim().max(200).optional(),
            dueOnly: z
              .enum(['true', 'false'])
              .default('true')
              .transform((v) => v === 'true'),
            limit: z.coerce.number().int().min(1).max(100).default(50),
            offset: z.coerce.number().int().min(0).max(1000000).default(0),
          })
          .strict(),
        query,
      ),
    );
  }
  @Get('client-options') clientOptions(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.clientOptions(req.actor, parse(z.object({ clientId: id }).strict(), query).clientId);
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
}
@Module({ controllers: [BatchController], providers: [BatchService] })
export class BatchModule {}
