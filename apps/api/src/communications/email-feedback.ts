import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  Param,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthRequest, PlainTextBody, Public, ServerToServer } from '../auth/auth.module';
import { admin, type Actor } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import {
  addressOf,
  checkSnsEnvelope,
  emailFeedbackConfig,
  parseSnsMessage,
  readSesNotification,
  snsSignatureValid,
  SnsMessageError,
} from './email-feedback-policy';

/** The two calls SNS needs: its signing certificate, and the confirmation of a new subscription. Replaced in tests. */
export type SnsHttp = { certificate(url: string): Promise<string>; confirm(url: string): Promise<void> };
export const SNS_HTTP = Symbol('SNS_HTTP');
export const snsHttp: SnsHttp = {
  async certificate(url) {
    // Only an allowed SNS address reaches here (certificateUrlAllowed); no redirects, a short timeout and a small body.
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error(`SNS_CERTIFICATE_${response.status}`);
    const pem = await response.text();
    if (pem.length > 20_000 || !pem.includes('-----BEGIN CERTIFICATE-----')) throw new Error('SNS_CERTIFICATE_INVALID');
    return pem;
  },
  async confirm(url) {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`SNS_CONFIRM_${response.status}`);
    await response.text();
  },
};

const sha256 = (value: Buffer) => createHash('sha256').update(value).digest('hex');
type Db = PrismaService | Prisma.TransactionClient;

/** The given addresses (or "Name <address>" entries) the company no longer emails, lower-cased. */
export async function suppressedAmong(db: Db, companyId: string, addresses: string[]) {
  const wanted = [...new Set(addresses.map(addressOf).filter((address): address is string => !!address))];
  if (!wanted.length) return new Set<string>();
  const rows = await db.emailSuppression.findMany({
    where: { companyId, liftedAt: null, address: { in: wanted } },
    select: { address: true },
  });
  return new Set(rows.map((row) => row.address));
}

const liftInput = z.object({ reason: z.string().trim().min(1).max(500) }).strict();
type SuppressionRow = Prisma.EmailSuppressionGetPayload<{
  include: {
    liftedBy: { select: { name: true } };
    feedbackEvent: { select: { detail: true; occurredAt: true; outboxEventId: true } };
  };
}>;
const presentSuppression = (row: SuppressionRow) => ({
  id: row.id,
  address: row.address,
  reason: row.reason,
  detail: row.feedbackEvent.detail,
  occurredAt: row.feedbackEvent.occurredAt,
  outboxEventId: row.feedbackEvent.outboxEventId,
  createdAt: row.createdAt,
  lifted: row.liftedAt ? { at: row.liftedAt, by: row.liftedBy?.name ?? null, reason: row.liftReason } : null,
});

/**
 * Amazon SES bounces and complaints, delivered by Amazon SNS. Each message is verified (configured topic, fresh,
 * signed by an SNS certificate), recorded once by its message id, and a permanent bounce or a complaint suppresses
 * the address for the company of the email it is about. A deployment with one company uses that company when the
 * email cannot be identified; otherwise such feedback is recorded without suppressing.
 */
@Injectable()
export class EmailFeedbackService {
  private readonly logger = new Logger('EmailFeedback');
  readonly config = emailFeedbackConfig();
  private readonly certificates = new Map<string, { pem: string; until: number }>();
  constructor(
    private readonly db: PrismaService,
    @Optional() @Inject(SNS_HTTP) private readonly http: SnsHttp = snsHttp,
  ) {}

  private async certificate(url: string) {
    const cached = this.certificates.get(url);
    if (cached && cached.until > Date.now()) return cached.pem;
    let pem: string;
    try {
      pem = await this.http.certificate(url);
    } catch {
      throw new ServiceUnavailableException({
        code: 'SNS_CERTIFICATE_UNAVAILABLE',
        message: 'The signing certificate could not be fetched; SNS will retry',
      });
    }
    if (this.certificates.size >= 20) this.certificates.clear();
    this.certificates.set(url, { pem, until: Date.now() + 24 * 60 * 60_000 });
    return pem;
  }

  async receive(raw: Buffer, headers: Record<string, string | string[] | undefined>, now = new Date()) {
    if (!this.config.enabled)
      throw new ServiceUnavailableException({
        code: 'EMAIL_FEEDBACK_NOT_CONFIGURED',
        message: 'Email feedback is not set up (SES_FEEDBACK_TOPIC_ARNS)',
      });
    const message = parseSnsMessage(raw, headers['x-amz-sns-message-type']);
    checkSnsEnvelope(message, this.config, now);
    if (!snsSignatureValid(message, await this.certificate(message.SigningCertURL)))
      throw new SnsMessageError('BAD_SIGNATURE');
    const key = { provider_providerEventId: { provider: 'ses', providerEventId: message.MessageId } };
    if (await this.db.emailFeedbackEvent.findUnique({ where: key, select: { id: true } }))
      return { received: true, duplicate: true };
    const payloadSha256 = sha256(raw);
    if (message.Type !== 'Notification') {
      // A new subscription is confirmed at the topic's own SNS address; an unsubscription is only recorded.
      if (message.Type === 'SubscriptionConfirmation') {
        try {
          await this.http.confirm(message.SubscribeURL!);
        } catch {
          throw new ServiceUnavailableException({
            code: 'SNS_CONFIRM_FAILED',
            message: 'The subscription could not be confirmed; request a new confirmation from SNS',
          });
        }
      }
      const detail = message.Type === 'SubscriptionConfirmation' ? 'CONFIRMED' : 'UNSUBSCRIBED';
      await this.saveOnce(() =>
        this.db.emailFeedbackEvent.create({
          data: {
            provider: 'ses',
            providerEventId: message.MessageId,
            kind: 'SUBSCRIPTION',
            detail,
            occurredAt: new Date(message.Timestamp),
            payloadSha256,
          },
        }),
      );
      this.logger.log(
        detail === 'CONFIRMED'
          ? 'Confirmed the SES feedback subscription'
          : 'The SES feedback subscription was removed at SNS',
      );
      return { received: true, subscription: detail };
    }
    const feedback = readSesNotification(message.Message, new Date(message.Timestamp));
    return this.saveOnce(() =>
      this.db.serial(async (tx) => {
        if (await tx.emailFeedbackEvent.findUnique({ where: key, select: { id: true } }))
          return { received: true, duplicate: true };
        const outbox = feedback.outboxEventId
          ? await tx.outboxEvent.findUnique({
              where: { id: feedback.outboxEventId },
              select: { id: true, companyId: true },
            })
          : null;
        let companyId = outbox?.companyId ?? null;
        if (!companyId && feedback.suppress) {
          const companies = await tx.company.findMany({ select: { id: true }, take: 2 });
          if (companies.length === 1) companyId = companies[0].id;
        }
        const event = await tx.emailFeedbackEvent.create({
          data: {
            provider: 'ses',
            providerEventId: message.MessageId,
            kind: feedback.kind,
            detail: feedback.detail,
            recipients: feedback.recipients,
            companyId,
            outboxEventId: outbox?.id ?? null,
            occurredAt: feedback.occurredAt,
            payloadSha256,
          },
        });
        let suppressed = 0;
        if (companyId && feedback.suppress)
          for (const address of feedback.recipients) {
            if (
              await tx.emailSuppression.findFirst({
                where: { companyId, address, liftedAt: null },
                select: { id: true },
              })
            )
              continue;
            const row = await tx.emailSuppression.create({
              data: {
                companyId,
                address,
                reason: feedback.kind === 'BOUNCE' ? 'HARD_BOUNCE' : 'COMPLAINT',
                feedbackEventId: event.id,
              },
            });
            // Safe identifiers only: the address stays in the suppression row.
            await record(tx, { id: null, companyId }, 'email.suppressed', 'email_suppression', row.id, {
              reason: row.reason,
              feedbackEventId: event.id,
              ...(outbox ? { outboxEventId: outbox.id } : {}),
            });
            suppressed++;
          }
        if (feedback.suppress && !companyId)
          this.logger.warn(
            `SES ${feedback.kind.toLowerCase()} ${event.id} names no known email; recorded without suppressing`,
          );
        return { received: true, kind: feedback.kind, suppressed };
      }),
    );
  }

  /** SNS can deliver one message twice at the same moment: the second writer finds the first one's record. */
  private async saveOnce<T>(write: () => Promise<T>): Promise<T | { received: true; duplicate: true }> {
    try {
      return await write();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        return { received: true, duplicate: true };
      throw error;
    }
  }

  /** Administrators: whether feedback is set up, the suppressed addresses (in force first) and recent feedback. */
  async overview(actor: Actor) {
    admin(actor);
    const companyId = actor.companyId;
    const [suppressions, events, subscription] = await Promise.all([
      this.db.emailSuppression.findMany({
        where: { companyId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 300,
        include: {
          liftedBy: { select: { name: true } },
          feedbackEvent: { select: { detail: true, occurredAt: true, outboxEventId: true } },
        },
      }),
      this.db.emailFeedbackEvent.findMany({
        where: { companyId, kind: { in: ['BOUNCE', 'COMPLAINT', 'DELIVERY'] } },
        orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
        take: 100,
        select: {
          id: true,
          kind: true,
          detail: true,
          recipients: true,
          occurredAt: true,
          receivedAt: true,
          outboxEventId: true,
        },
      }),
      this.db.emailFeedbackEvent.findFirst({
        where: { kind: 'SUBSCRIPTION', companyId: null },
        orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
        select: { detail: true, receivedAt: true },
      }),
    ]);
    const active = suppressions.filter((row) => !row.liftedAt),
      lifted = suppressions.filter((row) => row.liftedAt).slice(0, 100);
    return {
      feedback: {
        configured: this.config.enabled,
        topics: this.config.topicArns.length,
        subscription: subscription ? { state: subscription.detail, at: subscription.receivedAt } : null,
      },
      suppressions: [...active, ...lifted].map(presentSuppression),
      events,
    };
  }

  async lift(actor: Actor, id: string, body: unknown) {
    admin(actor);
    const { reason } = parse(liftInput, body);
    return this.db.serial(async (tx) => {
      const row = await tx.emailSuppression.findFirst({
        where: { id, companyId: actor.companyId },
        select: { id: true, liftedAt: true, createdAt: true, reason: true },
      });
      if (!row) throw new NotFoundException('Suppressed address not found');
      if (row.liftedAt)
        throw new ConflictException({ code: 'ALREADY_LIFTED', message: 'This address can already be emailed' });
      const lifted = await tx.emailSuppression.update({
        where: { id },
        data: {
          liftedAt: new Date(Math.max(Date.now(), row.createdAt.getTime())),
          liftedById: actor.id,
          liftReason: reason,
        },
        include: {
          liftedBy: { select: { name: true } },
          feedbackEvent: { select: { detail: true, occurredAt: true, outboxEventId: true } },
        },
      });
      await record(tx, actor, 'email.suppression_lifted', 'email_suppression', id, { reason: row.reason });
      return presentSuppression(lifted);
    });
  }
}

/** Amazon SNS posts here (text/plain JSON). Public and server to server; each message proves itself by signature. */
@Public()
@ServerToServer()
@PlainTextBody()
@ApiTags('Communications')
@Controller('webhooks/email')
export class EmailFeedbackWebhookController {
  constructor(private readonly feedback: EmailFeedbackService) {}

  @Post('ses')
  @HttpCode(200)
  @ApiOperation({
    summary: 'An Amazon SNS message carrying SES bounces, complaints or deliveries (verified, recorded once by its id)',
  })
  async receive(@Req() req: Request & { rawBody?: Buffer }) {
    if (!req.rawBody) throw new BadRequestException({ code: 'BAD_WEBHOOK', message: 'The message body is missing' });
    try {
      return await this.feedback.receive(req.rawBody, req.headers);
    } catch (error) {
      if (!(error instanceof SnsMessageError)) throw error;
      if (error.code === 'UNKNOWN_TOPIC')
        throw new ForbiddenException({ code: 'UNKNOWN_TOPIC', message: 'Messages from this topic are not accepted' });
      if (error.code === 'BAD_MESSAGE')
        throw new BadRequestException({ code: 'BAD_WEBHOOK', message: 'The message could not be read' });
      throw new BadRequestException({
        code: 'BAD_SIGNATURE',
        message: "The message's signature is missing, wrong or too old",
      });
    }
  }
}

/** Administrators see the addresses no longer emailed and lift one with a reason. */
@ApiTags('Communications')
@Controller('email-deliverability')
export class EmailDeliverabilityController {
  constructor(private readonly feedback: EmailFeedbackService) {}

  @Get()
  @ApiOperation({
    summary: 'Bounce and complaint handling: its setup, the suppressed addresses and recent feedback (administrators)',
  })
  overview(@Req() req: AuthRequest) {
    return this.feedback.overview(req.actor);
  }

  @Post('suppressions/:id/lift')
  @HttpCode(200)
  @ApiOperation({ summary: 'Email a suppressed address again, with a reason (administrators; audited)' })
  lift(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.feedback.lift(req.actor, id, body);
  }
}
