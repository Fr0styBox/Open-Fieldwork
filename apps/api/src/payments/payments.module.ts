import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Headers,
  HttpCode,
  Module,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthRequest, Public, ServerToServer } from '../auth/auth.module';
import { admin, office } from '../common/access';
import { RequirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { PortalModule } from '../portal/portal.module';
import { PortalService } from '../portal/portal.service';
import { PaymentProviderError } from './payment-provider';
import { OnlinePaymentsService } from './online-payments.service';
import { SimulatedGateway } from './simulated-gateway';

const settingsInput = z.object({ acceptOnlinePayments: z.boolean() }).strict();
const invoiceSettingsInput = z.object({ allowPartialOnline: z.boolean() }).strict();
const choiceInput = z.object({ choice: z.enum(['PAY', 'DECLINE', 'CANCEL']) }).strict();

/** The client hub's online payment of an invoice (client hub link header, like the other portal routes). */
@Public()
@ApiTags('Client portal')
@ApiHeader({
  name: 'x-portal-token',
  required: true,
  description: 'Opaque client access token from the portal URL fragment',
})
@Controller('portal')
export class PortalPaymentsController {
  constructor(
    private readonly portal: PortalService,
    private readonly payments: OnlinePaymentsService,
  ) {}

  /** Whether the client can pay online, and how (shown before the Pay button). */
  @Get('payment-options')
  async options(@Headers('x-portal-token') token: unknown) {
    const access = await this.portal.authenticate(token);
    const enabled = await this.payments.enabled(access.companyId);
    return {
      onlinePayments: enabled,
      test: enabled && !!this.payments.provider?.capabilities.test,
      methods: enabled ? this.payments.status().methods : { card: false, bank: false },
    };
  }

  @Post('invoices/:id/pay')
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Start an online payment of the invoice's balance; returns the provider's checkout address. Nothing is recorded until the provider confirms the payment.",
  })
  async pay(@Headers('x-portal-token') token: unknown, @Param('id') invoiceId: string, @Body() body: unknown) {
    const access = await this.portal.visibleDocument(token, 'invoice', invoiceId);
    // Paying waits for accepted Client Hub Terms, like the other client hub actions.
    await this.portal.requireAcceptedTerms(access);
    // The balance, or a part of it the client chose when the business allows partial payments on this invoice.
    const input = parse(
      z.object({ amountCents: z.number().int().positive().max(100000000).optional() }).strict(),
      body ?? {},
    );
    return this.payments.checkout(access, invoiceId, input.amountCents);
  }

  /** The deposit still to collect on an approved quote, in one payment. */
  @Post('quotes/:id/pay-deposit')
  @HttpCode(200)
  @ApiOperation({
    summary:
      "Start an online payment of the approved quote's deposit still to collect; returns the provider's checkout address. Nothing is recorded until the provider confirms the payment.",
  })
  async payDeposit(@Headers('x-portal-token') token: unknown, @Param('id') quoteId: string, @Body() body: unknown) {
    const access = await this.portal.visibleDocument(token, 'quote', quoteId);
    await this.portal.requireAcceptedTerms(access);
    // The amount is what is left of the required deposit; partial deposit payments are not allowed.
    parse(z.object({}).strict(), body ?? {});
    return this.payments.checkoutDeposit(access, quoteId);
  }

  @Get('online-payments/:id')
  @ApiOperation({
    summary:
      "One of the client's online payments, after returning from the provider (pending until the provider confirms it)",
  })
  async view(@Headers('x-portal-token') token: unknown, @Param('id') id: string) {
    const access = await this.portal.authenticate(token);
    return this.payments.clientView(access, id);
  }
}

/** Provider webhooks. Public by design and server to server (no Origin); each one needs a valid, fresh signature. */
@Public()
@ServerToServer()
@ApiTags('Payments')
@Controller('webhooks/payments')
export class PaymentWebhooksController {
  constructor(private readonly payments: OnlinePaymentsService) {}

  @Post(':provider')
  @HttpCode(200)
  @ApiOperation({ summary: "A payment provider's signed event (verified, recorded once by its id, then applied)" })
  async receive(@Param('provider') provider: string, @Req() req: Request & { rawBody?: Buffer }) {
    if (!req.rawBody) throw new BadRequestException({ code: 'BAD_WEBHOOK', message: 'The event body is missing' });
    try {
      return await this.payments.webhook(provider, req.rawBody, req.headers);
    } catch (error) {
      if (error instanceof PaymentProviderError)
        throw new BadRequestException({
          code: error.code === 'SIGNATURE' ? 'BAD_SIGNATURE' : 'BAD_WEBHOOK',
          message:
            error.code === 'SIGNATURE'
              ? "The event's signature is missing, wrong or too old"
              : 'The event could not be read',
        });
      throw error;
    }
  }
}

/**
 * PAYMENTS_MODE=simulated only: the test checkout page's own routes. The session id is the only key (a long random
 * value), as with a real provider's hosted page; outside simulated mode both answer 404.
 */
@Public()
@ApiTags('Payments')
@Controller('public/test-checkout')
export class TestCheckoutController {
  constructor(private readonly payments: OnlinePaymentsService) {}
  private gateway() {
    const provider = this.payments.provider;
    if (!(provider instanceof SimulatedGateway)) throw new NotFoundException('Not found');
    return provider;
  }

  @Get(':session')
  session(@Param('session') sessionId: string) {
    const session = this.gateway().session(sessionId);
    if (!session) throw new NotFoundException('This test checkout has ended or does not exist');
    return session;
  }

  @Post(':session/complete')
  @HttpCode(200)
  async complete(@Param('session') sessionId: string, @Body() body: unknown) {
    const { choice } = parse(choiceInput, body);
    try {
      return await this.gateway().complete(sessionId, choice);
    } catch (error) {
      if (error instanceof PaymentProviderError)
        throw new NotFoundException('This test checkout has ended or does not exist');
      throw error;
    }
  }
}

/** Staff settings and history. */
@ApiTags('Payments')
@Controller()
export class OnlinePaymentsStaffController {
  constructor(
    private readonly db: PrismaService,
    private readonly payments: OnlinePaymentsService,
  ) {}

  @Get('online-payments/settings')
  async settings(@Req() req: AuthRequest) {
    admin(req.actor);
    const company = await this.db.company.findUniqueOrThrow({
      where: { id: req.actor.companyId },
      select: { acceptOnlinePayments: true },
    });
    return { ...this.payments.status(), acceptOnlinePayments: company.acceptOnlinePayments };
  }

  @Put('online-payments/settings')
  @ApiOperation({
    summary: 'Let clients pay invoices online in the client hub (needs a payment provider set up for the deployment)',
  })
  async update(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(settingsInput, body);
    if (input.acceptOnlinePayments && !this.payments.provider)
      throw new ConflictException({
        code: 'PAYMENTS_NOT_CONFIGURED',
        message:
          'No payment provider is set up for this Open Fieldwork installation, so online payments cannot be turned on.',
      });
    return this.db.serial(async (tx) => {
      const company = await tx.company.update({
        where: { id: req.actor.companyId },
        data: { acceptOnlinePayments: input.acceptOnlinePayments },
        select: { acceptOnlinePayments: true },
      });
      await record(tx, req.actor, 'settings.online_payments_updated', 'company', req.actor.companyId, {
        acceptOnlinePayments: input.acceptOnlinePayments,
      });
      return { ...this.payments.status(), acceptOnlinePayments: company.acceptOnlinePayments };
    });
  }

  /** Checks this company's pending online payments with the provider now (the sweep does it every five minutes). */
  @Post('online-payments/reconcile')
  @HttpCode(200)
  @ApiOperation({ summary: "Check this company's pending online payments with the provider now" })
  async reconcile(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    parse(z.object({}).strict(), body ?? {});
    return this.payments.reconcile(new Date(), req.actor.companyId);
  }

  /**
   * Whether the client may pay part of an invoice online: per invoice, off by default; not on progress
   * invoices, and only while the invoice can still be paid.
   */
  @RequirePermission({ area: 'invoices', level: 'EDIT' }, { switch: 'payments' })
  @Put('invoices/:id/online-payment-settings')
  @ApiOperation({
    summary: 'Let the client pay part of this invoice online (off by default; not for progress invoices)',
  })
  async invoiceSettings(@Req() req: AuthRequest, @Param('id') invoiceId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(invoiceSettingsInput, body);
    return this.db.serial(async (tx) => {
      const invoice = await tx.invoice.findFirst({
        where: { id: invoiceId, companyId: req.actor.companyId },
        select: { id: true, status: true, pricingMode: true, allowPartialOnline: true },
      });
      if (!invoice) throw new NotFoundException('Invoice not found');
      if (input.allowPartialOnline && invoice.pricingMode === 'PROGRESS')
        throw new ConflictException({
          code: 'PROGRESS_INVOICE',
          message: "Clients can't make partial payments on progress invoices.",
        });
      if (!['DRAFT', 'ISSUED', 'PARTIALLY_PAID'].includes(invoice.status))
        throw new ConflictException({
          code: 'NOT_OPEN',
          message: 'Only an invoice that can still be paid takes this setting.',
        });
      if (invoice.allowPartialOnline === input.allowPartialOnline)
        return { allowPartialOnline: invoice.allowPartialOnline };
      await tx.invoice.update({ where: { id: invoiceId }, data: { allowPartialOnline: input.allowPartialOnline } });
      await record(tx, req.actor, 'invoice.online_payment_settings_updated', 'invoice', invoiceId, {
        allowPartialOnline: input.allowPartialOnline,
      });
      return { allowPartialOnline: input.allowPartialOnline };
    });
  }

  /** The invoice's online payments, newest first, for people who see payments. */
  @RequirePermission({ area: 'invoices', level: 'VIEW' }, { switch: 'payments' })
  @Get('invoices/:id/online-payments')
  async list(@Req() req: AuthRequest, @Param('id') invoiceId: string) {
    // Route permissions apply to office users; field users never see payments.
    office(req.actor);
    const invoice = await this.db.invoice.findFirst({
      where: { id: invoiceId, companyId: req.actor.companyId },
      select: { id: true },
    });
    if (!invoice) throw new NotFoundException('Invoice not found');
    return this.db.onlinePayment.findMany({
      where: { companyId: req.actor.companyId, invoiceId },
      select: {
        id: true,
        status: true,
        amountCents: true,
        currency: true,
        provider: true,
        method: true,
        providerPaymentId: true,
        failureCode: true,
        reviewReason: true,
        paymentId: true,
        createdAt: true,
        completedAt: true,
        expiresAt: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
  }
}

/** A quote's online deposit payments, for people who see quotes and payments. */
@ApiTags('Payments')
@Controller()
export class QuoteOnlinePaymentsController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ area: 'quotes', level: 'VIEW' }, { switch: 'payments' })
  @Get('quotes/:id/online-payments')
  async list(@Req() req: AuthRequest, @Param('id') quoteId: string) {
    office(req.actor);
    const quote = await this.db.quote.findFirst({
      where: { id: quoteId, companyId: req.actor.companyId },
      select: { id: true },
    });
    if (!quote) throw new NotFoundException('Quote not found');
    return this.db.onlinePayment.findMany({
      where: { companyId: req.actor.companyId, quoteId },
      select: {
        id: true,
        status: true,
        amountCents: true,
        currency: true,
        provider: true,
        method: true,
        providerPaymentId: true,
        failureCode: true,
        reviewReason: true,
        depositId: true,
        createdAt: true,
        completedAt: true,
        expiresAt: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
  }
}

@Module({
  imports: [PortalModule],
  controllers: [
    PortalPaymentsController,
    PaymentWebhooksController,
    TestCheckoutController,
    OnlinePaymentsStaffController,
    QuoteOnlinePaymentsController,
  ],
  providers: [OnlinePaymentsService],
  exports: [OnlinePaymentsService],
})
export class PaymentsModule {}
