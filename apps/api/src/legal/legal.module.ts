import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpException,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthRequest, Public } from '../auth/auth.module';
import { admin } from '../common/access';
import { PrismaService } from '../common/prisma';
import { parse } from '../common/validation';
import { sender, validHubKey } from '../portal/client-hub-sign-in';
import {
  acknowledgmentsOf,
  discardDraft,
  legalOverview,
  legalVersion,
  publicLegal,
  publishDraft,
  saveDraft,
  startDraft,
} from './legal-documents';
import { publicVersionQuery } from './legal-policy';
import { setBounded } from '../common/bounded-map';

/**
 * Company legal documents. Administrators manage them in Settings; nothing is published unless an administrator
 * publishes it.
 */
@ApiTags('Legal documents')
@Controller('legal-documents')
export class LegalDocumentsController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Each legal document with the version in effect, the next scheduled version, its draft and its published history',
  })
  overview(@Req() req: AuthRequest) {
    admin(req.actor);
    return this.db.$transaction((tx) => legalOverview(tx, req.actor.companyId), { isolationLevel: 'RepeatableRead' });
  }
  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'One version with its text, its remaining placeholders and, for a draft, what stops it being published',
  })
  version(@Req() req: AuthRequest, @Param('id') id: string) {
    admin(req.actor);
    return this.db.$transaction((tx) => legalVersion(tx, req.actor.companyId, id), {
      isolationLevel: 'RepeatableRead',
    });
  }
  @Get(':id/acknowledgments')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'The clients who accepted a Client Hub Terms version in their client hub, newest first' })
  acknowledgments(@Req() req: AuthRequest, @Param('id') id: string) {
    admin(req.actor);
    return this.db.$transaction((tx) => acknowledgmentsOf(tx, req.actor.companyId, id), {
      isolationLevel: 'RepeatableRead',
    });
  }
  @Post()
  @ApiOperation({
    summary:
      "Start a draft of a document from Open Fieldwork's starter text, a blank page or the latest published version",
  })
  async start(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    const created = await this.db.serial((tx) => startDraft(tx, req.actor, body));
    return this.db.$transaction((tx) => legalVersion(tx, req.actor.companyId, created.id));
  }
  @Patch(':id')
  @ApiOperation({
    summary:
      'Save a draft (title, text, planned effective date, whether clients must accept it, change summary) from the revision it was edited from',
  })
  async save(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    admin(req.actor);
    await this.db.serial((tx) => saveDraft(tx, req.actor, id, body));
    return this.db.$transaction((tx) => legalVersion(tx, req.actor.companyId, id));
  }
  @Post(':id/publish')
  @ApiOperation({
    summary: 'Publish a draft from a company-local effective date (today or later); it can never change afterwards',
  })
  async publish(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    admin(req.actor);
    await this.db.serial((tx) => publishDraft(tx, req.actor, id, body));
    return this.db.$transaction((tx) => legalVersion(tx, req.actor.companyId, id));
  }
  @Delete(':id')
  @ApiOperation({ summary: 'Discard a draft that was never published' })
  discard(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    admin(req.actor);
    return this.db.serial((tx) => discardDraft(tx, req.actor, id, body));
  }
}

/** Sixty page loads per sender in ten minutes, as for the client hub sign-in page. */
const WINDOW_MS = 10 * 60_000,
  PAGES_PER_SENDER = 60;

@Public()
@ApiTags('Legal documents')
@Controller('public/legal')
export class PublicLegalController {
  private readonly recent = new Map<string, number[]>();
  constructor(private readonly db: PrismaService) {}

  @Get(':key')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: "The company's legal documents in effect today (title, version and effective date)" })
  documents(@Param('key') key: string, @Req() req: Request) {
    this.check(key, req);
    return this.db.$transaction((tx) => publicLegal(tx, key, null, undefined), { isolationLevel: 'RepeatableRead' });
  }
  @Get(':key/:slug')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'A published document: the version in effect, or with ?version= an earlier one that was in effect; with its version list and the next scheduled version',
  })
  document(@Param('key') key: string, @Param('slug') slug: string, @Query() query: unknown, @Req() req: Request) {
    this.check(key, req);
    const { version } = parse(publicVersionQuery, query);
    return this.db.$transaction((tx) => publicLegal(tx, key, slug, version), { isolationLevel: 'RepeatableRead' });
  }

  private check(key: string, req: Request) {
    if (!validHubKey(key)) throw new NotFoundException('This page is not available');
    const now = Date.now(),
      id = sender(req);
    const times = (this.recent.get(id) ?? []).filter((at) => now - at < WINDOW_MS);
    if (times.length >= PAGES_PER_SENDER)
      throw new HttpException('Too many requests; please try again in a few minutes', 429);
    setBounded(this.recent, id, [...times, now], (list) => list.every((at) => Date.now() - at >= WINDOW_MS));
  }
}

@Module({ controllers: [LegalDocumentsController, PublicLegalController] })
export class LegalModule {}
