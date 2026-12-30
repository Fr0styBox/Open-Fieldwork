import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { Actor, accessibleJob, office } from '../common/access';
import { mayAddNote, mayReadNotes, requirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { id, parse } from '../common/validation';
import { noteFileAccess, noteOwner, notesOn, noteSelect, type NoteTarget } from '../crm/record-notes';
import { archiveNames, zipStore, zipStoreSize } from '../storage/zip';
import { StorageService } from '../storage/storage.module';
import { DocumentsService } from './documents.service';

type Tx = Prisma.TransactionClient;
/** A job's follow-up email takes files too, without a PDF. */
export type EmailKind = 'QUOTE' | 'INVOICE' | 'JOB';
/** Files sent with an email are limited to 10 MB across all attachments. */
export const EMAIL_ATTACHMENT_LIMIT = 10 * 1024 * 1024;
/** At most this many note files on one email (a note holds at most ten). */
export const EMAIL_FILE_COUNT = 10;
export const emailFileIds = z
  .array(id)
  .max(EMAIL_FILE_COUNT)
  .refine((ids) => new Set(ids).size === ids.length, 'Choose each file once');
// Rounded up, so a total just over the limit never reads as "10.0 MB".
export const megabytes = (bytes: number) => `${(Math.ceil((bytes / (1024 * 1024)) * 10) / 10).toFixed(1)} MB`;
const noun = (kind: EmailKind) => (kind === 'QUOTE' ? 'quote' : kind === 'INVOICE' ? 'invoice' : 'job');
const fileSelect = {
  id: true,
  noteId: true,
  fileName: true,
  contentType: true,
  size: true,
  createdAt: true,
  sentToClientAt: true,
} as const;
/** A note offers a combined download from this many attachments. */
export const EXPORT_MIN_FILES = 5;
const recordWords: Record<NoteTarget, string> = {
  CLIENT: 'client',
  REQUEST: 'request',
  QUOTE: 'quote',
  JOB: 'job',
  INVOICE: 'invoice',
};

/**
 * Files on the notes of a quote or invoice can go with its email, and are client-facing from then on; the PDF is a
 * separate choice, off by default; everything attached is limited to 10 MB together. The files offered are those of
 * the notes the person sees on the quote or invoice (its own and the notes linked to it), read when the email is
 * sent; a file removed from its note before then is left out.
 */
@Injectable()
export class EmailAttachmentsService {
  constructor(
    private readonly db: PrismaService,
    private readonly documents: DocumentsService,
    private readonly storage: StorageService,
  ) {}

  /** The note files a person may choose for this quote's or invoice's email, oldest first. */
  async offered(actor: Actor, kind: EmailKind, recordId: string, tx: Tx = this.db) {
    if (actor.role === 'OFFICE' && !mayReadNotes(actor, kind)) return [];
    const { own, linked } = await notesOn(tx, actor, kind, recordId);
    const notes = [...own, ...linked];
    if (!notes.length) return [];
    const files = await tx.attachment.findMany({
      where: {
        companyId: actor.companyId,
        noteId: { in: notes.map((note) => note.id) },
        status: 'READY',
        removedAt: null,
      },
      select: fileSelect,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const linkedIds = new Set(linked.map((note) => note.id));
    return files.map((file) => ({ ...file, linked: linkedIds.has(file.noteId!) }));
  }

  /** The size of the PDF as it would be attached now, or null when it cannot be rendered. */
  async pdfBytes(companyId: string, kind: EmailKind, recordId: string) {
    if (kind === 'JOB') return null;
    try {
      return (
        kind === 'QUOTE'
          ? await this.documents.quotePdf(companyId, recordId)
          : await this.documents.invoicePdf(companyId, recordId)
      ).buffer.length;
    } catch {
      return null;
    }
  }

  /**
   * Checks a choice of files: each offered for this record, and everything attached within 10 MB (the PDF counts when
   * chosen). With no files the PDF alone is not limited, as before.
   */
  async check(actor: Actor, kind: EmailKind, recordId: string, attachPdf: boolean, fileIds: string[], tx?: Tx) {
    if (!fileIds.length) return [];
    const offered = await this.offered(actor, kind, recordId, tx);
    const chosen = fileIds.map((fileId) => offered.find((file) => file.id === fileId));
    if (chosen.some((file) => !file)) throw new BadRequestException(`Choose files from this ${noun(kind)}'s notes`);
    const pdf = attachPdf ? await this.pdfBytes(actor.companyId, kind, recordId) : 0;
    const total = chosen.reduce((sum, file) => sum + file!.size, 0) + (pdf ?? 0);
    if (total > EMAIL_ATTACHMENT_LIMIT)
      throw new BadRequestException(`Attachments are limited to 10 MB together; these come to ${megabytes(total)}`);
    return chosen.map((file) => ({ id: file!.id, fileName: file!.fileName, size: file!.size }));
  }

  /** The chosen files become client-facing; a file sent before keeps its first date. */
  async markSent(tx: Tx, companyId: string, fileIds: string[], at: Date) {
    if (fileIds.length)
      await tx.attachment.updateMany({
        where: { companyId, id: { in: fileIds }, sentToClientAt: null },
        data: { sentToClientAt: at },
      });
  }

  /** The chosen files' bytes, read when the email is sent; files removed from their note since then are left out. */
  async read(companyId: string, fileIds: string[]) {
    if (!fileIds.length) return [];
    const rows = await this.db.attachment.findMany({
      where: { companyId, id: { in: fileIds }, noteId: { not: null }, status: 'READY', removedAt: null },
      select: { id: true, fileName: true, contentType: true, size: true, objectKey: true },
    });
    const ordered = fileIds
      .map((fileId) => rows.find((row) => row.id === fileId))
      .filter((row): row is (typeof rows)[number] => !!row);
    const files = [];
    for (const row of ordered) {
      const object = await this.storage
        .s3()
        .send(new GetObjectCommand({ Bucket: this.storage.bucket, Key: row.objectKey }));
      if (!object.Body) throw new Error(`Stored file ${row.id} is unavailable`);
      const content = Buffer.from(await object.Body.transformToByteArray());
      if (content.length !== row.size) throw new Error(`Stored file ${row.id} changed size`);
      files.push({ filename: row.fileName, content, contentType: row.contentType, stored: true as const });
    }
    return files;
  }

  /**
   * The ZIP of an export, made when it is sent from the files named when it was asked for and
   * still on the note; null when the note is deleted or none are left. Says how many were left out.
   */
  async exportArchive(companyId: string, noteId: string, fileIds: string[]) {
    const note = await this.db.note.findFirst({
      where: { id: noteId, companyId, deletedAt: null },
      select: noteSelect,
    });
    if (!note) return null;
    const rows = await this.db.attachment.findMany({
      where: { companyId, noteId, id: { in: fileIds }, status: 'READY', removedAt: null },
      select: { id: true, fileName: true, size: true, objectKey: true, createdAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    if (!rows.length) return null;
    const names = archiveNames(rows.map((row) => row.fileName));
    const entries = [];
    for (const [index, row] of rows.entries()) {
      const object = await this.storage
        .s3()
        .send(new GetObjectCommand({ Bucket: this.storage.bucket, Key: row.objectKey }));
      if (!object.Body) throw new Error(`Stored file ${row.id} is unavailable`);
      const data = Buffer.from(await object.Body.transformToByteArray());
      if (data.length !== row.size) throw new Error(`Stored file ${row.id} changed size`);
      entries.push({ name: names[index], data, modified: row.createdAt });
    }
    const owner = noteOwner(note);
    const number =
      owner.kind === 'QUOTE'
        ? (await this.db.quote.findUnique({ where: { id: owner.id }, select: { number: true } }))?.number
        : owner.kind === 'JOB'
          ? (await this.db.job.findUnique({ where: { id: owner.id }, select: { number: true } }))?.number
          : owner.kind === 'INVOICE'
            ? (await this.db.invoice.findUnique({ where: { id: owner.id }, select: { number: true } }))?.number
            : undefined;
    const word = recordWords[owner.kind];
    // Which record: a client by name, a request by its title (requests have no number), the others by number.
    const named =
      owner.kind === 'CLIENT'
        ? (await this.db.client.findUnique({ where: { id: owner.id }, select: { name: true } }))?.name
        : owner.kind === 'REQUEST'
          ? (await this.db.serviceRequest.findUnique({ where: { id: owner.id }, select: { title: true } }))?.title
          : undefined;
    return {
      place:
        owner.kind === 'CLIENT'
          ? named
            ? `client ${named}`
            : 'a client'
          : owner.kind === 'REQUEST'
            ? named
              ? `request “${named}”`
              : 'a request'
            : number
              ? `${word} #${number}`
              : `a ${word}`,
      count: rows.length,
      leftOut: fileIds.length - rows.length,
      attachment: {
        filename: `note-files-${word}${number ? `-${number}` : ''}.zip`,
        content: zipStore(entries),
        contentType: 'application/zip' as const,
        archive: true as const,
      },
    };
  }
}

const listQuery = z.object({ kind: z.enum(['QUOTE', 'INVOICE', 'JOB']), id }).strict();

@ApiTags('Documents')
@Controller('email-attachments')
export class EmailAttachmentsController {
  constructor(
    private readonly db: PrismaService,
    private readonly attachments: EmailAttachmentsService,
  ) {}
  /**
   * What the email composer offers: the note files, the PDF's size and the limit. `canAddFiles`: the person may add a
   * note to this quote or invoice, so the composer can keep a file from the computer on one and attach it.
   */
  @Get() async list(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    const input = parse(listQuery, query);
    if (input.kind === 'JOB') {
      // A follow-up is sent by people with Client communications who may view the job.
      requirePermission(req.actor, { switch: 'clientCommunications' });
      await accessibleJob(this.db, req.actor, input.id);
    } else {
      requirePermission(req.actor, { area: input.kind === 'QUOTE' ? 'quotes' : 'invoices', level: 'VIEW' });
      const where = { id: input.id, companyId: req.actor.companyId };
      const exists =
        input.kind === 'QUOTE'
          ? await this.db.quote.findFirst({ where, select: { id: true } })
          : await this.db.invoice.findFirst({ where, select: { id: true } });
      if (!exists) throw new NotFoundException(`${input.kind === 'QUOTE' ? 'Quote' : 'Invoice'} not found`);
    }
    const [files, pdfBytes] = await Promise.all([
      this.attachments.offered(req.actor, input.kind, input.id),
      this.attachments.pdfBytes(req.actor.companyId, input.kind, input.id),
    ]);
    return {
      limitBytes: EMAIL_ATTACHMENT_LIMIT,
      maxFiles: EMAIL_FILE_COUNT,
      pdfBytes,
      files,
      canAddFiles: mayAddNote(req.actor, input.kind),
    };
  }
}

/**
 * A note with at least five files can be exported; a ZIP of them is emailed to the address the person signs in with.
 * Whoever may open the note's files may export them. The ZIP goes by email, so it is held to the 10 MB of email
 * attachments (larger sets are downloaded from Files and media); the files are those on the note when the export is
 * asked for, read again when it is sent.
 */
@ApiTags('Notes')
@Controller('notes')
export class NoteExportController {
  constructor(private readonly db: PrismaService) {}
  @Post(':id/export') @HttpCode(202) async export(
    @Req() req: AuthRequest,
    @Param('id') noteId: string,
    @Body() body: unknown,
  ) {
    parse(z.object({}).strict(), body ?? {});
    return this.db.serial(async (tx) => {
      const owner = await noteFileAccess(tx, req.actor, noteId, false);
      const files = await tx.attachment.findMany({
        where: { companyId: req.actor.companyId, noteId, status: 'READY', removedAt: null },
        select: { id: true, fileName: true, size: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      if (files.length < EXPORT_MIN_FILES)
        throw new BadRequestException(`Export files needs a note with at least ${EXPORT_MIN_FILES} files`);
      const names = archiveNames(files.map((file) => file.fileName));
      const bytes = zipStoreSize(files.map((file, index) => ({ name: names[index], size: file.size })));
      if (bytes > EMAIL_ATTACHMENT_LIMIT)
        throw new BadRequestException(
          `Exported files are emailed, so they are limited to 10 MB; these come to ${megabytes(bytes)}. Download them from the client's Files and media instead.`,
        );
      const user = await tx.user.findFirstOrThrow({
        where: { id: req.actor.id, companyId: req.actor.companyId },
        select: { email: true },
      });
      const event = await tx.outboxEvent.create({
        data: {
          companyId: req.actor.companyId,
          type: 'note.files_export_requested',
          payload: { noteId, attachmentIds: files.map((file) => file.id), userId: req.actor.id },
        },
      });
      await record(tx, req.actor, 'note.files_exported', 'note', noteId, {
        entityType: owner.kind,
        entityId: owner.id,
        count: files.length,
        bytes,
        outboxId: event.id,
      });
      return { count: files.length, to: user.email, outboxId: event.id };
    });
  }
}
