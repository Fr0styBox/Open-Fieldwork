import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Put,
  Post,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { admin, office } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { addDays, localDate, localMidnight } from '../time/time-policy';

type Tx = Prisma.TransactionClient;

/**
 * Payment terms. Built-in terms are Due upon receipt, Net 7/15/30/45/60, End of the month and End of next month; a
 * company adds its own named terms with a number of days (the built-in Net terms cannot be changed or removed). A
 * company has a default term for residential clients (Due upon receipt) and one for commercial clients (Net 30;
 * commercial means the company name is the primary name); a client can have its own. When an invoice is sent without
 * a due date, its due date is the client's term from the company-local sending day, at noon (as a chosen due date is
 * stored), and the invoice keeps the term's name.
 */
export type TermRule = 'DAYS' | 'END_OF_MONTH' | 'END_OF_NEXT_MONTH';
export type Term = { key: string; name: string; rule: TermRule; days: number | null; builtIn: boolean };
export const builtInTerms: Term[] = [
  { key: 'DUE_ON_RECEIPT', name: 'Due upon receipt', rule: 'DAYS', days: 0, builtIn: true },
  ...[7, 15, 30, 45, 60].map((days) => ({
    key: `NET_${days}`,
    name: `Net ${days}`,
    rule: 'DAYS' as const,
    days,
    builtIn: true,
  })),
  { key: 'END_OF_MONTH', name: 'End of the month', rule: 'END_OF_MONTH', days: null, builtIn: true },
  { key: 'END_OF_NEXT_MONTH', name: 'End of next month', rule: 'END_OF_NEXT_MONTH', days: null, builtIn: true },
];
export const termKey = z
  .string()
  .regex(
    /^(DUE_ON_RECEIPT|NET_(7|15|30|45|60)|END_OF_MONTH|END_OF_NEXT_MONTH|custom:[a-z0-9]{8,64})$/,
    'Choose a payment term',
  );
export const customKey = (id: string) => `custom:${id}`;

/** The company-local due day for a term and a sending day: the days after it, or the last day of this or next month. */
export function dueDay(term: Pick<Term, 'rule' | 'days'>, sentDay: string) {
  if (term.rule === 'DAYS') return addDays(sentDay, term.days ?? 0);
  const [year, month] = sentDay.split('-').map(Number);
  const last = new Date(Date.UTC(year, month + (term.rule === 'END_OF_NEXT_MONTH' ? 1 : 0), 0));
  return last.toISOString().slice(0, 10);
}

/** The company's terms (built in, then its own by name) and its residential and commercial defaults. */
export async function companyTerms(tx: Tx, companyId: string) {
  const [own, settings] = await Promise.all([
    tx.paymentTerm.findMany({
      where: { companyId },
      orderBy: [{ days: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, days: true },
    }),
    tx.invoicingSettings.findUnique({
      where: { companyId },
      select: { residentialTermKey: true, commercialTermKey: true },
    }),
  ]);
  const terms: Term[] = [
    ...builtInTerms,
    ...own.map((term) => ({
      key: customKey(term.id),
      name: term.name,
      rule: 'DAYS' as const,
      days: term.days,
      builtIn: false,
    })),
  ];
  return {
    terms,
    residentialTermKey: settings?.residentialTermKey ?? 'DUE_ON_RECEIPT',
    commercialTermKey: settings?.commercialTermKey ?? 'NET_30',
  };
}

/** The term a client's invoices follow: its own, else the default for its kind; a removed own term falls back to the default. */
export function effectiveTerm(
  company: Awaited<ReturnType<typeof companyTerms>>,
  client: { paymentTermKey: string | null; companyNamePrimary: boolean },
) {
  const find = (key: string | null) => company.terms.find((term) => term.key === key);
  const own = find(client.paymentTermKey);
  if (own) return { term: own, source: 'CLIENT' as const };
  const fallbackKey = client.companyNamePrimary ? company.commercialTermKey : company.residentialTermKey;
  return {
    term: find(fallbackKey) ?? builtInTerms[0],
    source: client.companyNamePrimary ? ('COMMERCIAL_DEFAULT' as const) : ('RESIDENTIAL_DEFAULT' as const),
  };
}

/** A term key chosen for this company: built in, or one of its own (400 otherwise). */
export async function checkTermKey(tx: Tx, companyId: string, key: string) {
  if (!key.startsWith('custom:')) return;
  if (!(await tx.paymentTerm.count({ where: { companyId, id: key.slice('custom:'.length) } })))
    throw new BadRequestException('Choose a payment term of this company');
}

/** At sending: the due date and term name for an invoice without a due date (nothing for one that has a due date). */
export async function termDueFields(tx: Tx, companyId: string, invoiceId: string, sentAt: Date) {
  const invoice = await tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    select: {
      dueAt: true,
      client: { select: { paymentTermKey: true, companyNamePrimary: true } },
      company: { select: { timeZone: true } },
    },
  });
  if (invoice.dueAt) return {};
  const { term } = effectiveTerm(await companyTerms(tx, companyId), invoice.client);
  const due = dueDay(term, localDate(sentAt, invoice.company.timeZone));
  return {
    dueAt: new Date(localMidnight(due, invoice.company.timeZone).getTime() + 12 * 3_600_000),
    paymentTermName: term.name,
  };
}

const termInput = z.object({ name: z.string().trim().min(1).max(60), days: z.number().int().min(0).max(365) }).strict();
const defaultsInput = z.object({ residentialTermKey: termKey, commercialTermKey: termKey }).strict();

@ApiTags('Invoices')
@Controller('payment-terms')
export class PaymentTermsController {
  constructor(private readonly db: PrismaService) {}

  /** The terms (built in, then the company's own) and the residential and commercial defaults. */
  @Get() list(@Req() req: AuthRequest) {
    office(req.actor);
    return this.db.$transaction((tx) => companyTerms(tx, req.actor.companyId));
  }

  /** Administrators choose the residential and commercial defaults. */
  @Put('defaults') defaults(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(defaultsInput, body);
    return this.db.serial(async (tx) => {
      await checkTermKey(tx, req.actor.companyId, input.residentialTermKey);
      await checkTermKey(tx, req.actor.companyId, input.commercialTermKey);
      const before = await companyTerms(tx, req.actor.companyId);
      await tx.invoicingSettings.upsert({
        where: { companyId: req.actor.companyId },
        create: { companyId: req.actor.companyId, ...input },
        update: input,
      });
      await record(tx, req.actor, 'payment_terms.defaults_updated', 'company', req.actor.companyId, {
        before: { residential: before.residentialTermKey, commercial: before.commercialTermKey },
        after: { residential: input.residentialTermKey, commercial: input.commercialTermKey },
      });
      return companyTerms(tx, req.actor.companyId);
    });
  }

  /** Administrators add a named term with a number of days (a name in use, a built-in one included, is 409). */
  @Post() create(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(termInput, body);
    return this.db.serial(async (tx) => {
      const taken =
        builtInTerms.some((term) => term.name.toLowerCase() === input.name.toLowerCase()) ||
        (
          await tx.$queryRaw<
            { id: string }[]
          >`SELECT id FROM "PaymentTerm" WHERE "companyId" = ${req.actor.companyId} AND lower(name) = lower(${input.name})`
        ).length > 0;
      if (taken) throw new ConflictException('A payment term with this name already exists');
      const term = await tx.paymentTerm.create({ data: { companyId: req.actor.companyId, ...input } });
      await record(tx, req.actor, 'payment_term.created', 'payment_term', term.id, input);
      return { key: customKey(term.id), name: term.name, rule: 'DAYS', days: term.days, builtIn: false };
    });
  }

  /** Administrators remove one of the company's own terms unless it is a default or a client's term (409). */
  @Delete(':id') remove(@Req() req: AuthRequest, @Param('id') id: string) {
    admin(req.actor);
    return this.db.serial(async (tx) => {
      const term = await tx.paymentTerm.findFirst({ where: { id, companyId: req.actor.companyId } });
      if (!term) throw new NotFoundException('Payment term not found');
      const key = customKey(id);
      const { residentialTermKey, commercialTermKey } = await companyTerms(tx, req.actor.companyId);
      const clients = await tx.client.count({ where: { companyId: req.actor.companyId, paymentTermKey: key } });
      if (residentialTermKey === key || commercialTermKey === key || clients)
        throw new ConflictException({
          message: 'This payment term is in use; choose another default or client term first',
          defaults: [residentialTermKey, commercialTermKey].filter((value) => value === key).length,
          clients,
        });
      await tx.paymentTerm.delete({ where: { id } });
      await record(tx, req.actor, 'payment_term.deleted', 'payment_term', id, { name: term.name, days: term.days });
      return { id, removed: true };
    });
  }
}
