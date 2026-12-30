import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { admin, office } from '../common/access';
import { RequirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { money, parse, quoteLineSchema, text } from '../common/validation';
import { depositRequirementInput } from '../finance/deposit-policy';
import { clientText } from './quote-details';
import { quoteLines } from './quote-options';

/**
 * Administrators keep up to 30 reusable quote starting points (the title, line items, deposit, client message and
 * disclaimer); anyone who may create quotes and see prices applies one to a new quote. Discounts, taxes and internal
 * fields are not templated. Applying a template links each line to the active catalog item of the same name, which
 * supplies its current price, cost and taxable flag.
 */
export const maxQuoteTemplates = 30;
export const templateInput = z
  .object({
    name: z.string().trim().min(1, 'Name the template').max(100),
    title: text,
    lineItems: z.array(quoteLineSchema).min(1).max(100, 'A quote can have up to 100 line items'),
    deposit: depositRequirementInput.optional(),
    clientMessage: clientText(4000, 'The client message'),
    disclaimer: clientText(5000, 'The contract/disclaimer'),
  })
  .strict();
type TemplateInput = z.infer<typeof templateInput>;

const templateInclude = { lineItems: { orderBy: { position: 'asc' } } } as const;
type TemplateRow = Prisma.QuoteTemplateGetPayload<{ include: typeof templateInclude }>;
const view = (row: TemplateRow) => ({
  id: row.id,
  name: row.name,
  title: row.title,
  clientMessage: row.clientMessage,
  disclaimer: row.disclaimer,
  deposit: { kind: row.depositKind, value: row.depositValue },
  updatedAt: row.updatedAt,
  lineItems: row.lineItems.map(({ name, quantity, unitPriceCents, unitCostCents, taxable, optional, selected }) => ({
    name,
    quantity: Number(quantity),
    unitPriceCents,
    unitCostCents,
    taxable,
    optional,
    selected,
  })),
});

/** The stored lines, checked like quote lines (amount bounds, discount lines, a non-negative subtotal). */
function templateData(input: TemplateInput) {
  const lines = quoteLines(input.lineItems);
  money({ lineItems: lines, taxBps: 0, discountCents: 0 });
  return {
    name: input.name,
    title: input.title,
    clientMessage: input.clientMessage ?? null,
    disclaimer: input.disclaimer ?? null,
    depositKind: input.deposit?.kind ?? 'NONE',
    depositValue: input.deposit?.value ?? 0,
    lines: lines.map((line, position) => ({
      name: line.name,
      quantity: line.quantity,
      unitPriceCents: line.unitPriceCents,
      unitCostCents: line.unitCostCents ?? 0,
      taxable: line.taxable ?? true,
      optional: line.optional,
      selected: line.selected,
      position,
    })),
  };
}

/** The catalog link: a template line named like an active catalog item takes that item's current pricing. */
export function linkCatalog<
  T extends { name: string; unitPriceCents: number; unitCostCents: number; taxable: boolean },
>(lines: T[], products: { name: string; unitPriceCents: number; unitCostCents: number; taxable: boolean }[]) {
  const byName = new Map(products.map((product) => [product.name.trim().toLowerCase(), product]));
  return lines.map((line) => {
    const product = line.unitPriceCents >= 0 ? byName.get(line.name.trim().toLowerCase()) : undefined;
    return product
      ? {
          ...line,
          unitPriceCents: product.unitPriceCents,
          unitCostCents: product.unitCostCents,
          taxable: product.taxable,
          linked: true,
        }
      : { ...line, linked: false };
  });
}

@ApiTags('Quote templates')
@Controller('quote-templates')
export class QuoteTemplatesController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ area: 'quotes', level: 'EDIT' }, { switch: 'showPricing' })
  @Get()
  async list(@Req() req: AuthRequest) {
    office(req.actor);
    const rows = await this.db.quoteTemplate.findMany({
      where: { companyId: req.actor.companyId },
      include: templateInclude,
      orderBy: { name: 'asc' },
    });
    return { items: rows.map(view), limit: maxQuoteTemplates };
  }

  /** A template prepared for a new quote: lines linked to the catalog by name. */
  @RequirePermission({ area: 'quotes', level: 'EDIT' }, { switch: 'showPricing' })
  @Get(':id/apply')
  async apply(@Req() req: AuthRequest, @Param('id') templateId: string) {
    office(req.actor);
    const row = await this.db.quoteTemplate.findFirst({
      where: { id: templateId, companyId: req.actor.companyId },
      include: templateInclude,
    });
    if (!row) throw new NotFoundException('Quote template not found');
    const template = view(row);
    const products = await this.db.product.findMany({
      where: { companyId: req.actor.companyId, active: true },
      select: { name: true, unitPriceCents: true, unitCostCents: true, taxable: true },
    });
    return { ...template, lineItems: linkCatalog(template.lineItems, products) };
  }

  @Post() create(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const { lines, ...data } = templateData(parse(templateInput, body));
    return this.db.serial(async (tx) => {
      if ((await tx.quoteTemplate.count({ where: { companyId: req.actor.companyId } })) >= maxQuoteTemplates)
        throw new ConflictException(`A company can keep up to ${maxQuoteTemplates} quote templates`);
      if (
        await tx.quoteTemplate.findFirst({
          where: { companyId: req.actor.companyId, name: data.name },
          select: { id: true },
        })
      )
        throw new ConflictException('A template with this name already exists');
      const row = await tx.quoteTemplate.create({
        data: { ...data, companyId: req.actor.companyId, createdById: req.actor.id, lineItems: { create: lines } },
        include: templateInclude,
      });
      await record(tx, req.actor, 'quote_template.created', 'quote_template', row.id, { name: row.name });
      return view(row);
    });
  }

  @Patch(':id') update(@Req() req: AuthRequest, @Param('id') templateId: string, @Body() body: unknown) {
    admin(req.actor);
    const { lines, ...data } = templateData(parse(templateInput, body));
    return this.db.serial(async (tx) => {
      const current = await tx.quoteTemplate.findFirst({ where: { id: templateId, companyId: req.actor.companyId } });
      if (!current) throw new NotFoundException('Quote template not found');
      if (
        await tx.quoteTemplate.findFirst({
          where: { companyId: req.actor.companyId, name: data.name, id: { not: templateId } },
          select: { id: true },
        })
      )
        throw new ConflictException('A template with this name already exists');
      await tx.quoteTemplateLine.deleteMany({ where: { templateId } });
      const row = await tx.quoteTemplate.update({
        where: { id: templateId },
        data: { ...data, lineItems: { create: lines } },
        include: templateInclude,
      });
      await record(tx, req.actor, 'quote_template.updated', 'quote_template', row.id, { name: row.name });
      return view(row);
    });
  }

  /** Deleting is permanent; quotes created from the template keep their own copy. */
  @Delete(':id') remove(@Req() req: AuthRequest, @Param('id') templateId: string) {
    admin(req.actor);
    return this.db.serial(async (tx) => {
      const current = await tx.quoteTemplate.findFirst({ where: { id: templateId, companyId: req.actor.companyId } });
      if (!current) throw new NotFoundException('Quote template not found');
      await tx.quoteTemplate.delete({ where: { id: templateId } });
      await record(tx, req.actor, 'quote_template.deleted', 'quote_template', templateId, { name: current.name });
      return { id: templateId, deleted: true };
    });
  }
}
