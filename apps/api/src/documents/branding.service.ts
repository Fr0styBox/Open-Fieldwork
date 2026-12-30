import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Actor, admin } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { StorageService } from '../storage/storage.module';
import { validateChecklistImage } from '../checklists/checklist-images';
import {
  brandingSelect,
  headerColorOf,
  logoUploadInput,
  type FooterSize,
  type HeaderLayout,
  type HeaderStyle,
  type LogoSize,
} from '../operations/branding';
import type { DocumentBrand } from './document-model';

/**
 * The company logo and the brand client documents use. An upload is requested first (a short-lived signed PUT), then
 * completed: the bytes are checked as a real PNG or JPEG, a private copy is sealed and becomes the current logo.
 * Earlier logos stay as history; removing the logo only clears the current one.
 */
@Injectable()
export class BrandingService {
  private readonly logger = new Logger(BrandingService.name);
  constructor(
    private readonly db: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async beginLogo(actor: Actor, body: unknown) {
    admin(actor);
    const input = parse(logoUploadInput, body);
    await this.storage.ready();
    const logo = await this.db.serial(async (tx) => {
      const pending = await tx.companyLogo.count({
        where: {
          companyId: actor.companyId,
          status: 'PENDING',
          createdAt: { gt: new Date(Date.now() - 60 * 60 * 1000) },
        },
      });
      if (pending >= 10) throw new ConflictException('Too many logo uploads in progress; try again later');
      const created = await tx.companyLogo.create({
        data: {
          ...input,
          companyId: actor.companyId,
          uploadedById: actor.id,
          objectKey: `${actor.companyId}/branding/pending/${randomUUID()}`,
        },
      });
      await record(tx, actor, 'settings.logo_requested', 'company', actor.companyId, {
        logoId: created.id,
        fileName: created.fileName,
      });
      return created;
    });
    const uploadUrl = await getSignedUrl(
      this.storage.signer(),
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: logo.objectKey,
        ContentType: logo.contentType,
        ContentLength: logo.size,
      }),
      { expiresIn: 300 },
    );
    return { id: logo.id, uploadUrl, expiresInSeconds: 300 };
  }

  async completeLogo(actor: Actor, logoId: string, body: unknown) {
    admin(actor);
    parse(z.object({}).strict(), body ?? {});
    const logo = await this.db.companyLogo.findFirst({ where: { id: logoId, companyId: actor.companyId } });
    if (!logo) throw new NotFoundException('Logo upload not found');
    if (logo.status === 'READY') return this.useLogo(actor, logo.id);
    let bytes: Buffer;
    try {
      const meta = await this.storage
        .s3()
        .send(new HeadObjectCommand({ Bucket: this.storage.bucket, Key: logo.objectKey }));
      if (meta.ContentLength !== logo.size || meta.ContentType !== logo.contentType)
        throw new BadRequestException('The uploaded logo does not match the declared size and type');
      const object = await this.storage
        .s3()
        .send(new GetObjectCommand({ Bucket: this.storage.bucket, Key: logo.objectKey }));
      if (!object.Body) throw new BadRequestException('The logo upload is incomplete');
      bytes = Buffer.from(await object.Body.transformToByteArray());
      if (bytes.length !== logo.size) throw new BadRequestException('The logo upload changed size');
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('The logo upload is unavailable or incomplete');
    }
    // A real PNG or JPEG of the declared type (decoded in a bounded worker), not just a matching extension.
    const { width, height } = await validateChecklistImage(bytes, logo.contentType);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const sealedKey = `${actor.companyId}/branding/sealed/${randomUUID()}`;
    await this.storage.s3().send(
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: sealedKey,
        Body: bytes,
        ContentType: logo.contentType,
        ContentLength: bytes.length,
      }),
    );
    // Afterwards only the sealed copy the row records is kept.
    return this.storage.keepSealed(
      { pending: logo.objectKey, sealed: sealedKey },
      () =>
        this.db.serial(async (tx) => {
          const current = await tx.companyLogo.findFirst({ where: { id: logoId, companyId: actor.companyId } });
          if (!current) throw new NotFoundException('Logo upload not found');
          if (current.status !== 'READY')
            await tx.companyLogo.update({
              where: { id: logoId },
              data: { status: 'READY', sealedKey, sha256, width, height, completedAt: new Date() },
            });
          await tx.company.update({ where: { id: actor.companyId }, data: { logoId } });
          await record(tx, actor, 'settings.logo_updated', 'company', actor.companyId, {
            logoId,
            sha256,
            width,
            height,
          });
          return this.logoView(tx, actor.companyId);
        }),
      async () =>
        (await this.db.companyLogo.findUnique({ where: { id: logoId }, select: { sealedKey: true } }))?.sealedKey,
    );
  }

  private useLogo(actor: Actor, logoId: string) {
    return this.db.serial(async (tx) => {
      await tx.company.update({ where: { id: actor.companyId }, data: { logoId } });
      return this.logoView(tx, actor.companyId);
    });
  }

  async removeLogo(actor: Actor, body: unknown) {
    admin(actor);
    parse(z.object({}).strict(), body ?? {});
    return this.db.serial(async (tx) => {
      const company = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId }, select: { logoId: true } });
      if (!company.logoId) return { logo: null };
      await tx.company.update({ where: { id: actor.companyId }, data: { logoId: null } });
      await record(tx, actor, 'settings.logo_removed', 'company', actor.companyId, { logoId: company.logoId });
      return { logo: null };
    });
  }

  private async logoView(tx: Pick<PrismaService, 'company'>, companyId: string) {
    const company = await tx.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { logo: { select: logoSummary } },
    });
    return { logo: company.logo };
  }

  /** The current logo's bytes, or null when there is none (or it cannot be read). */
  async currentLogo(companyId: string) {
    const company = await this.db.company.findUnique({
      where: { id: companyId },
      select: { logo: { select: { id: true, sealedKey: true, contentType: true } } },
    });
    if (!company?.logo?.sealedKey) return null;
    const bytes = await this.bytes(company.logo.sealedKey);
    return bytes ? { id: company.logo.id, bytes, contentType: company.logo.contentType } : null;
  }

  /**
   * The brand a company's client documents use. If stored logo bytes cannot be read the document is still produced,
   * with the company name in place of the logo, and the failure is logged.
   */
  async documentBrand(companyId: string): Promise<DocumentBrand> {
    const company = await this.db.company.findUniqueOrThrow({
      where: { id: companyId },
      select: {
        ...brandingSelect,
        quoteAsEstimate: true,
        quoteDepositText: true,
        jobShowSignatureLine: true,
        invoiceShowPaidDate: true,
        invoicePaymentStub: true,
      },
    });
    const logo = await this.currentLogo(companyId);
    return {
      logo: logo ? { bytes: logo.bytes, contentType: logo.contentType } : null,
      logoSize: company.logoSize as LogoSize,
      headerColor: headerColorOf(company),
      showCompanyPhone: company.pdfShowCompanyPhone,
      showCompanyEmail: company.pdfShowCompanyEmail,
      showWebsite: company.pdfShowWebsite,
      showClientPhone: company.pdfShowClientPhone,
      quoteAsEstimate: company.quoteAsEstimate,
      quoteDepositText: company.quoteDepositText,
      jobSignatureLine: company.jobShowSignatureLine,
      invoicePaidDate: company.invoiceShowPaidDate,
      headerLayout: company.documentHeaderLayout as HeaderLayout,
      headerStyle: company.documentHeaderStyle as HeaderStyle,
      footerSize: company.documentFooterSize as FooterSize,
      showClientCustomFields: company.pdfShowClientCustomFields,
      paymentStub: company.invoicePaymentStub,
    };
  }

  private async bytes(key: string) {
    try {
      await this.storage.ready();
      const object = await this.storage.s3().send(new GetObjectCommand({ Bucket: this.storage.bucket, Key: key }));
      return object.Body ? Buffer.from(await object.Body.transformToByteArray()) : null;
    } catch (error) {
      this.logger.warn(`Company logo ${key} could not be read: ${(error as Error).message}`);
      return null;
    }
  }
}

export const logoSummary = {
  id: true,
  fileName: true,
  contentType: true,
  width: true,
  height: true,
  completedAt: true,
} as const;
