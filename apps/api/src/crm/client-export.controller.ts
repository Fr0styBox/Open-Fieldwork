import { Controller, Get, Header, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthRequest } from '../auth/auth.module';
import { admin } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import { clientCsv, clientVcards, exportedClients } from './client-export';

/** Administrators download the client list (see client-export.ts). */
@ApiTags('Client export')
@Controller('client-exports')
export class ClientExportsController {
  constructor(private readonly db: PrismaService) {}

  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="clients.csv"')
  @Header('Cache-Control', 'no-store')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    admin(req.actor);
    return this.db.serial(async (tx) => {
      const { tagIds, clients, fields, valueOf } = await exportedClients(tx, req.actor.companyId, query);
      const company = await tx.company.findUniqueOrThrow({
        where: { id: req.actor.companyId },
        select: { timeZone: true },
      });
      const result = clientCsv(clients, fields, valueOf, company.timeZone);
      await record(tx, req.actor, 'client_export.downloaded', 'company', req.actor.companyId, {
        format: 'CSV',
        tagIds,
        clients: clients.length,
        rows: result.rows,
      });
      return result.csv;
    });
  }

  @Get('vcard')
  @Header('Content-Type', 'text/vcard; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="clients.vcf"')
  @Header('Cache-Control', 'no-store')
  vcard(@Req() req: AuthRequest, @Query() query: unknown) {
    admin(req.actor);
    return this.db.serial(async (tx) => {
      const { tagIds, clients } = await exportedClients(tx, req.actor.companyId, query);
      await record(tx, req.actor, 'client_export.downloaded', 'company', req.actor.companyId, {
        format: 'VCARD',
        tagIds,
        clients: clients.length,
      });
      return clientVcards(clients);
    });
  }
}
