import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Actor, office } from '../common/access';
import { PrismaService } from '../common/prisma';
import { parse } from '../common/validation';
import { validateChecklistImage } from '../checklists/checklist-images';
import { StorageService } from '../storage/storage.module';
import { IMAGE_LIMITS, type ImageClaim, type Section } from './request-form-policy';

type Tx = Prisma.TransactionClient;
type Form = { id: string; companyId: string; sections: unknown };

/** At most this many images not yet sent with a request, per form, in a day (uploads from anyone, bounded storage). */
export const UNCLAIMED_PER_FORM_PER_DAY = 200;
const beginInput = z
  .object({
    questionId: z.string().regex(/^[a-z0-9]{4,24}$/),
    fileName: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((name) => !/[\x00-\x1f/\\]/.test(name), 'Use a plain file name'),
    contentType: z.enum(IMAGE_LIMITS.types),
    size: z
      .number()
      .int()
      .min(1)
      .max(IMAGE_LIMITS.bytes, `Each image must be at most ${IMAGE_LIMITS.bytes / 1024 / 1024} MB`),
  })
  .strict();
const completeInput = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');
const sameHash = (token: string, hash: string) =>
  timingSafeEqual(Buffer.from(hashOf(token), 'hex'), Buffer.from(hash, 'hex'));

/**
 *
 * images a client adds to a public request form. The browser starts an upload for an image question and gets a
 * one-time token and a five-minute upload address; completing it (with the token) reads the bytes, checks they are a
 * PNG or JPEG within the pixel limits and keeps a sealed copy. The submission names its images with their tokens, and
 * the request it creates claims them in the same transaction. Images never sent are swept
 * (docs/features/upload-cleanup.md).
 */
@Injectable()
export class RequestFormImagesService {
  constructor(
    private readonly db: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async begin(form: Form, body: unknown) {
    const input = parse(beginInput, body);
    const question = (form.sections as Section[])
      .flatMap((section) => section.questions)
      .find((item) => item.id === input.questionId);
    if (question?.type !== 'IMAGE') throw new BadRequestException('This form has no image question with that key');
    const since = new Date(Date.now() - 86_400_000);
    if (
      (await this.db.requestFormImage.count({
        where: { formId: form.id, requestId: null, createdAt: { gte: since } },
      })) >= UNCLAIMED_PER_FORM_PER_DAY
    )
      throw new HttpException(
        'This form is taking too many images right now; try again later or send the request without them',
        429,
      );
    await this.storage.ready();
    const token = randomBytes(32).toString('hex');
    const image = await this.db.requestFormImage.create({
      data: {
        companyId: form.companyId,
        formId: form.id,
        ...input,
        tokenHash: hashOf(token),
        objectKey: `${form.companyId}/request-forms/${form.id}/pending/${randomUUID()}`,
      },
      select: { id: true, objectKey: true, contentType: true, size: true },
    });
    const uploadUrl = await getSignedUrl(
      this.storage.signer(),
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: image.objectKey,
        ContentType: image.contentType,
        ContentLength: image.size,
      }),
      { expiresIn: 300 },
    );
    return { id: image.id, token, uploadUrl, expiresInSeconds: 300 };
  }

  async complete(form: Form, imageId: string, body: unknown) {
    const { token } = parse(completeInput, body);
    const image = await this.db.requestFormImage.findFirst({
      where: { id: imageId, formId: form.id, companyId: form.companyId },
    });
    // A wrong token reads as a missing image, so ids cannot be probed.
    if (!image || !sameHash(token, image.tokenHash)) throw new NotFoundException('Image not found');
    if (image.status === 'READY')
      return { id: image.id, status: image.status, width: image.width, height: image.height };
    let bytes: Buffer;
    try {
      const meta = await this.storage
        .s3()
        .send(new HeadObjectCommand({ Bucket: this.storage.bucket, Key: image.objectKey }));
      if (meta.ContentLength !== image.size || meta.ContentType !== image.contentType)
        throw new BadRequestException('The uploaded file does not match its declared size or type');
      const object = await this.storage
        .s3()
        .send(new GetObjectCommand({ Bucket: this.storage.bucket, Key: image.objectKey }));
      if (object.ContentLength !== image.size || !object.Body) throw new BadRequestException('The upload changed size');
      bytes = Buffer.from(await object.Body.transformToByteArray());
      if (bytes.length !== image.size) throw new BadRequestException('The upload changed size');
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('The image has not finished uploading');
    }
    const dimensions = await validateChecklistImage(bytes, image.contentType);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const sealedKey = `${form.companyId}/request-forms/${form.id}/sealed/${randomUUID()}`;
    await this.storage.s3().send(
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: sealedKey,
        Body: bytes,
        ContentType: image.contentType,
        ContentLength: bytes.length,
      }),
    );
    return this.storage.keepSealed(
      { pending: image.objectKey, sealed: sealedKey },
      async () => {
        await this.db.requestFormImage.updateMany({
          where: { id: image.id, status: 'PENDING' },
          data: { status: 'READY', sealedKey, sha256, ...dimensions, completedAt: new Date() },
        });
        const current = await this.db.requestFormImage.findUniqueOrThrow({
          where: { id: image.id },
          select: { id: true, status: true, width: true, height: true },
        });
        return { id: current.id, status: current.status, width: current.width, height: current.height };
      },
      async () =>
        (await this.db.requestFormImage.findUnique({ where: { id: image.id }, select: { sealedKey: true } }))
          ?.sealedKey,
    );
  }

  /**
   * The images a submission names, checked inside its transaction: each is a sealed image of this form and question,
   * not yet sent with a request, and the token matches. Returns their file names, or the questions to fix.
   */
  async check(tx: Tx, form: Form, claims: ImageClaim[]) {
    if (!claims.length) return { errors: {} as Record<string, string>, names: new Map<string, string>() };
    const rows = await tx.requestFormImage.findMany({
      where: { id: { in: claims.map((claim) => claim.id) }, formId: form.id, companyId: form.companyId },
      select: { id: true, questionId: true, status: true, requestId: true, tokenHash: true, fileName: true },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const errors: Record<string, string> = {};
    for (const claim of claims) {
      const row = byId.get(claim.id);
      if (!row || row.questionId !== claim.questionId || !sameHash(claim.token, row.tokenHash))
        errors[claim.questionId] = 'An image was not found; add it again';
      else if (row.status !== 'READY')
        errors[claim.questionId] = 'An image has not finished uploading; wait for it or remove it';
      else if (row.requestId) errors[claim.questionId] = 'An image was already sent with a request; add it again';
    }
    return { errors, names: new Map(rows.map((row) => [row.id, row.fileName])) };
  }

  /** The new request claims the checked images (each once: a race with another submission is refused). */
  async claim(tx: Tx, form: Form, requestId: string, claims: ImageClaim[]) {
    if (!claims.length) return;
    const claimed = await tx.requestFormImage.updateMany({
      where: {
        id: { in: claims.map((claim) => claim.id) },
        formId: form.id,
        companyId: form.companyId,
        status: 'READY',
        requestId: null,
      },
      data: { requestId, claimedAt: new Date() },
    });
    if (claimed.count !== claims.length)
      throw new ConflictException('An image was sent with another request; add it again');
  }

  /** Staff (office users with the requests area, administrators) open a request's image for a minute. */
  async download(actor: Actor, requestId: string, imageId: string) {
    office(actor);
    const image = await this.db.requestFormImage.findFirst({
      where: { id: imageId, requestId, companyId: actor.companyId, status: 'READY' },
      select: { sealedKey: true, fileName: true },
    });
    if (!image?.sealedKey) throw new NotFoundException('Image not found');
    const disposition = `inline; filename*=UTF-8''${encodeURIComponent(image.fileName).replaceAll("'", '%27')}`;
    return {
      url: await getSignedUrl(
        this.storage.signer(),
        new GetObjectCommand({
          Bucket: this.storage.bucket,
          Key: image.sealedKey,
          ResponseContentDisposition: disposition,
        }),
        { expiresIn: 60 },
      ),
      expiresInSeconds: 60,
    };
  }
}
