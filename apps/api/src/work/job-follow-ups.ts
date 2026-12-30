import {
  Body,
  ConflictException,
  Controller,
  Get,
  GoneException,
  Header,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { clientAddress } from '../common/client-address';
import { AuthRequest, Public } from '../auth/auth.module';
import { Actor, accessibleJob, admin, office } from '../common/access';
import { RequirePermission, requirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { copyPayload } from '../communications/email-copy';
import { EmailAttachmentsService } from '../documents/email-attachments';
import { chooseRecipients, recipientPayload } from '../communications/recipient-choice';
import { communicationStatus } from '../crm/client-communications-report';
import { followUpReport, followUpReportCsv } from './job-follow-ups-report';
import {
  followUpAnswerInput,
  followUpBlocked,
  followUpRecipients,
  followUpSendInput,
  followUpSettingsInput,
  followUpTokenHash,
  validFollowUpToken,
} from './job-follow-up-policy';
import { setBounded } from '../common/bounded-map';

type Db = Prisma.TransactionClient | PrismaService;
const recipientSelect = {
  email: true,
  jobFollowUpsEnabled: true,
  contacts: {
    select: { email: true, active: true, jobFollowUpsEnabled: true, properties: { select: { propertyId: true } } },
  },
} as const;
const settingsSelect = { jobFollowUpAuto: true, jobFollowUpSurvey: true, jobFollowUpQuestion: true } as const;
const settingsOf = (company: {
  jobFollowUpAuto: boolean;
  jobFollowUpSurvey: boolean;
  jobFollowUpQuestion: string;
}) => ({ auto: company.jobFollowUpAuto, survey: company.jobFollowUpSurvey, question: company.jobFollowUpQuestion });

/** Who would receive a follow-up of this job now, and why nobody can. Null when the job is not the company's. */
export async function followUpAudience(db: Db, companyId: string, jobId: string) {
  const job = await db.job.findFirst({
    where: { id: jobId, companyId },
    select: { propertyId: true, client: { select: recipientSelect } },
  });
  if (!job) return null;
  const recipients = followUpRecipients(job.client, job.propertyId);
  return { recipients, blocked: followUpBlocked(job.client, recipients) };
}

/** Queues one follow-up email: the outbox event, then the follow-up that keeps whether it asks the survey and what. */
export async function queueFollowUp(
  tx: Prisma.TransactionClient,
  input: {
    companyId: string;
    jobId: string;
    sentById: string | null;
    survey: boolean;
    question: string;
    message?: { subject: string; body: string };
    copyToSender?: boolean;
    recipients?: { leaveOut: string[]; others: string[] };
    attachmentIds?: string[];
  },
) {
  const event = await tx.outboxEvent.create({
    data: {
      companyId: input.companyId,
      type: 'job.follow_up',
      payload: {
        jobId: input.jobId,
        ...(input.message ? { message: input.message } : {}),
        ...(input.sentById ? copyPayload(input.copyToSender, input.sentById) : {}),
        ...(input.recipients ? recipientPayload(input.recipients) : {}),
        ...(input.attachmentIds?.length ? { attachmentIds: input.attachmentIds } : {}),
      },
    },
  });
  const followUp = await tx.jobFollowUp.create({
    data: {
      companyId: input.companyId,
      jobId: input.jobId,
      outboxId: event.id,
      automatic: input.sentById === null,
      sentById: input.sentById,
      survey: input.survey,
      question: input.survey ? input.question : null,
    },
  });
  return { event, followUp };
}

/**
 * Queues the follow-up email when a job is closed, if the company turned automatic follow-ups on and someone can
 * receive one. Closing a reopened job sends another. Recorded for the person who closed it.
 */
export async function queueAutomaticFollowUp(tx: Prisma.TransactionClient, actor: Actor, jobId: string) {
  const company = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId }, select: settingsSelect });
  if (!company.jobFollowUpAuto) return null;
  const audience = await followUpAudience(tx, actor.companyId, jobId);
  if (!audience?.recipients.length) return null;
  const { event, followUp } = await queueFollowUp(tx, {
    companyId: actor.companyId,
    jobId,
    sentById: null,
    survey: company.jobFollowUpSurvey,
    question: company.jobFollowUpQuestion,
  });
  await record(tx, actor, 'job.follow_up_queued', 'job', jobId, {
    followUpId: followUp.id,
    outboxId: event.id,
    automatic: true,
    survey: followUp.survey,
  });
  return followUp;
}

/**
 * The company settings (administrators change them), a job's follow-ups and sending one by
 * hand (office users who may view jobs and send client communications). Contract: docs/features/job-follow-ups.md.
 */
@ApiTags('Job follow-ups')
@Controller()
export class JobFollowUpsController {
  constructor(
    private readonly db: PrismaService,
    private readonly attachments: EmailAttachmentsService,
  ) {}

  @Get('job-follow-up-settings') async settings(@Req() req: AuthRequest) {
    office(req.actor);
    const company = await this.db.company.findUniqueOrThrow({
      where: { id: req.actor.companyId },
      select: settingsSelect,
    });
    return { ...settingsOf(company), canManage: req.actor.role === 'ADMIN' };
  }

  @Put('job-follow-up-settings') async saveSettings(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const input = parse(followUpSettingsInput, body);
    return this.db.serial(async (tx) => {
      const companyId = req.actor.companyId;
      const before = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: settingsSelect });
      const after = await tx.company.update({
        where: { id: companyId },
        select: settingsSelect,
        data: {
          ...(input.auto !== undefined ? { jobFollowUpAuto: input.auto } : {}),
          ...(input.survey !== undefined ? { jobFollowUpSurvey: input.survey } : {}),
          ...(input.question !== undefined ? { jobFollowUpQuestion: input.question } : {}),
        },
      });
      await record(tx, req.actor, 'company.job_follow_ups_updated', 'company', companyId, {
        before: settingsOf(before),
        after: settingsOf(after),
      });
      return { ...settingsOf(after), canManage: true };
    });
  }

  /** The job's follow-ups, newest first, who would receive one now, and why nobody can. */
  @Get('jobs/:id/follow-ups') async list(@Req() req: AuthRequest, @Param('id') jobId: string) {
    office(req.actor);
    const companyId = req.actor.companyId;
    await accessibleJob(this.db, req.actor, jobId);
    const [audience, company, rows] = await Promise.all([
      followUpAudience(this.db, companyId, jobId),
      this.db.company.findUniqueOrThrow({ where: { id: companyId }, select: settingsSelect }),
      this.db.jobFollowUp.findMany({
        where: { companyId, jobId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 50,
        select: {
          id: true,
          outboxId: true,
          createdAt: true,
          automatic: true,
          sentById: true,
          survey: true,
          question: true,
          score: true,
          comment: true,
          respondedAt: true,
        },
      }),
    ]);
    const [events, people] = await Promise.all([
      this.db.outboxEvent.findMany({
        where: { companyId, id: { in: rows.map((row) => row.outboxId) } },
        select: { id: true, status: true },
      }),
      this.db.user.findMany({
        where: { companyId, id: { in: rows.map((row) => row.sentById).filter((value): value is string => !!value) } },
        select: { id: true, name: true },
      }),
    ]);
    const status = new Map(events.map((event) => [event.id, communicationStatus(event.status)]));
    const names = new Map(people.map((person) => [person.id, person.name]));
    return {
      recipients: audience!.recipients,
      blocked: audience!.blocked,
      survey: company.jobFollowUpSurvey,
      question: company.jobFollowUpQuestion,
      items: rows.map(({ outboxId, sentById, ...row }) => ({
        ...row,
        sentBy: sentById ? (names.get(sentById) ?? 'Former team member') : null,
        status: status.get(outboxId) ?? 'Not sent',
      })),
    };
  }

  /** "Send Job Follow-up Email": the message (the template unless changed) and, if chosen, the survey question. */
  @Post('jobs/:id/follow-ups') async send(@Req() req: AuthRequest, @Param('id') jobId: string, @Body() body: unknown) {
    office(req.actor);
    // Sending documents and messages to clients needs the Client communications switch.
    requirePermission(req.actor, { switch: 'clientCommunications' });
    const input = parse(followUpSendInput, body);
    return this.db.serial(async (tx) => {
      const companyId = req.actor.companyId;
      await accessibleJob(tx, req.actor, jobId);
      const audience = await followUpAudience(tx, companyId, jobId);
      if (audience!.blocked)
        throw new ConflictException({ code: 'FOLLOW_UP_NO_RECIPIENT', message: audience!.blocked });
      // Leaving out some of them, or adding other addresses, for this email.
      const chosen = chooseRecipients(
        audience!.recipients.map((email) => ({ email })),
        input.recipients,
      );
      // Files from the job's notes, within 10 MB together; they become client-facing once queued.
      const files = await this.attachments.check(req.actor, 'JOB', jobId, false, input.attachmentIds ?? [], tx);
      const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: settingsSelect });
      const { event, followUp } = await queueFollowUp(tx, {
        companyId,
        jobId,
        sentById: req.actor.id,
        survey: input.survey,
        question: company.jobFollowUpQuestion,
        message: input.message,
        copyToSender: input.copyToSender,
        recipients: chosen,
        attachmentIds: files.map((file) => file.id),
      });
      await this.attachments.markSent(
        tx,
        companyId,
        files.map((file) => file.id),
        new Date(),
      );
      await record(tx, req.actor, 'job.follow_up_queued', 'job', jobId, {
        followUpId: followUp.id,
        outboxId: event.id,
        automatic: false,
        survey: input.survey,
        messageChanged: !!input.message,
        ...(input.copyToSender ? { copyToSender: true } : {}),
        ...(chosen.leaveOut.length ? { leftOut: chosen.leaveOut } : {}),
        ...(chosen.others.length ? { added: chosen.others } : {}),
        ...(files.length ? { attachments: files.map((file) => ({ id: file.id, fileName: file.fileName })) } : {}),
      });
      return {
        id: followUp.id,
        outboxId: event.id,
        recipients: [...chosen.kept.map((recipient) => recipient.email), ...chosen.others],
        delivery: 'QUEUED',
      };
    });
  }
}

/** The Job Follow-Up Emails report and its CSV, for office users with Reports. */
@ApiTags('Reports')
@Controller('reports/job-follow-ups')
export class JobFollowUpReportController {
  constructor(private readonly db: PrismaService) {}

  @RequirePermission({ switch: 'reports' })
  @Get()
  report(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => followUpReport(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }

  @RequirePermission({ switch: 'reports' })
  @Get('csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="job-follow-up-emails-report.csv"')
  csv(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    return this.db.$transaction((tx) => followUpReportCsv(tx, req.actor.companyId, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

const WINDOW_MS = 10 * 60_000,
  ANSWERS_PER_WINDOW = 20,
  LOOKUPS_PER_WINDOW = 120;
const answerSelect = {
  id: true,
  companyId: true,
  jobId: true,
  question: true,
  score: true,
  comment: true,
  respondedAt: true,
  tokenExpiresAt: true,
  job: { select: { company: { select: { name: true } } } },
} as const;

/**
 * What the client sees: the page a survey link opens, without signing in. The link is the only key: its
 * hash finds the follow-up; it works for 60 days and for one answer (the score and an optional comment together).
 */
@Public()
@ApiTags('Job follow-ups')
@Controller('public/job-follow-ups')
export class PublicJobFollowUpsController {
  private readonly recent = new Map<string, number[]>();
  constructor(private readonly db: PrismaService) {}

  @Get(':token')
  @Header('Cache-Control', 'no-store')
  async show(@Req() req: Request, @Param('token') token: string) {
    this.limit(`look:${this.sender(req)}`, LOOKUPS_PER_WINDOW);
    return this.present(await this.find(this.db, token));
  }

  @Post(':token')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async answer(@Req() req: Request, @Param('token') token: string, @Body() body: unknown) {
    this.limit(`answer:${this.sender(req)}`, ANSWERS_PER_WINDOW);
    const input = parse(followUpAnswerInput, body);
    return this.db.serial(async (tx) => {
      const followUp = await this.find(tx, token);
      if (followUp.respondedAt)
        throw new ConflictException({
          code: 'FOLLOW_UP_ANSWERED',
          message: 'Thank you, your answer was already recorded.',
        });
      const answered = await tx.jobFollowUp.update({
        where: { id: followUp.id },
        data: { score: input.score, comment: input.comment ?? null, respondedAt: new Date() },
        select: answerSelect,
      });
      await tx.auditLog.create({
        data: {
          companyId: followUp.companyId,
          actorId: null,
          action: 'job.follow_up_answered',
          entityType: 'job',
          entityId: followUp.jobId,
          metadata: { followUpId: followUp.id, score: input.score, commented: !!input.comment },
        },
      });
      // The Jobs reply-to person hears that feedback was left.
      await tx.outboxEvent.create({
        data: { companyId: followUp.companyId, type: 'job.follow_up_answered', payload: { followUpId: followUp.id } },
      });
      return this.present(answered);
    });
  }

  private async find(db: Db, token: unknown) {
    if (!validFollowUpToken(token)) throw new NotFoundException('This link is not valid.');
    const followUp = await db.jobFollowUp.findUnique({
      where: { tokenHash: followUpTokenHash(token) },
      select: answerSelect,
    });
    if (!followUp || !followUp.question) throw new NotFoundException('This link is not valid.');
    if (!followUp.respondedAt && followUp.tokenExpiresAt && followUp.tokenExpiresAt.getTime() < Date.now())
      throw new GoneException('This link has expired. Contact the company to share your feedback.');
    return followUp;
  }
  private present(followUp: Prisma.JobFollowUpGetPayload<{ select: typeof answerSelect }>) {
    return {
      company: followUp.job.company.name,
      question: followUp.question,
      answered: followUp.respondedAt
        ? { score: followUp.score, comment: followUp.comment, respondedAt: followUp.respondedAt.toISOString() }
        : null,
    };
  }
  /** The sender behind the web proxy (loopback, or TRUSTED_PROXIES in containers), else the direct peer. */
  private sender(req: Request) {
    return clientAddress(req);
  }
  private limit(key: string, max: number) {
    const now = Date.now();
    const times = (this.recent.get(key) ?? []).filter((at) => now - at < WINDOW_MS);
    if (times.length >= max) throw new HttpException('Too many attempts; please try again in a few minutes', 429);
    setBounded(this.recent, key, [...times, now], (list) => list.every((at) => Date.now() - at >= WINDOW_MS));
  }
}
