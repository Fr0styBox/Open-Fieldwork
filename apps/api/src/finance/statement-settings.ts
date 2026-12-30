import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { admin, office } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';

type Tx = Prisma.TransactionClient;

/**
 * Statements list their transactions newest first (the default) or oldest first, and an optional contract or
 * disclaimer is printed at the bottom of each one. The running balance stays each line's balance after it, whichever
 * way the lines are listed.
 */
export const statementOrders = ['NEWEST_FIRST', 'OLDEST_FIRST'] as const;
export type StatementOrder = (typeof statementOrders)[number];
export const statementSettingsInput = z
  .object({
    order: z.enum(statementOrders),
    disclaimer: z
      .string()
      .trim()
      .max(5000)
      .transform((value) => value || null)
      .nullable(),
  })
  .strict();

export async function statementSettings(tx: Tx, companyId: string) {
  const settings = await tx.invoicingSettings.findUnique({
    where: { companyId },
    select: { statementOrder: true, statementDisclaimer: true },
  });
  return {
    order: (settings?.statementOrder ?? 'NEWEST_FIRST') as StatementOrder,
    disclaimer: settings?.statementDisclaimer ?? null,
  };
}

/** Lines in the company's order: kept in time order for oldest first, reversed for newest first. */
export const orderedLines = <T>(lines: T[], order: StatementOrder) =>
  order === 'NEWEST_FIRST' ? [...lines].reverse() : lines;

@ApiTags('Invoices')
@Controller('statement-settings')
export class StatementSettingsController {
  constructor(private readonly db: PrismaService) {}

  @Get() get(@Req() req: AuthRequest) {
    office(req.actor);
    return this.db.$transaction((tx) => statementSettings(tx, req.actor.companyId));
  }

  /** Administrators set the order and the disclaimer (an empty disclaimer removes it). */
  @Put() update(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(statementSettingsInput, body);
    return this.db.serial(async (tx) => {
      const before = await statementSettings(tx, req.actor.companyId);
      const data = { statementOrder: input.order, statementDisclaimer: input.disclaimer };
      await tx.invoicingSettings.upsert({
        where: { companyId: req.actor.companyId },
        create: { companyId: req.actor.companyId, ...data },
        update: data,
      });
      await record(tx, req.actor, 'statement_settings.updated', 'company', req.actor.companyId, {
        before,
        after: { order: input.order, disclaimer: input.disclaimer },
      });
      return statementSettings(tx, req.actor.companyId);
    });
  }
}
