import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Actor } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import { id, parse } from '../common/validation';
import { fingerprintOf, idempotencyKey } from '../common/offline';
import { StorageService } from '../storage/storage.module';
import { accessibleInstance } from './checklist-access';
import { fieldsOf, readDefinition } from './checklist-policy';
import { validateChecklistImage } from './checklist-images';
@Injectable()
export class ChecklistAssetsService {
  constructor(
    private readonly db: PrismaService,
    private readonly storage: StorageService,
  ) {}
  async begin(actor: Actor, instanceId: string, body: unknown) {
    const { idempotencyKey: key, ...input } = parse(
      z
        .object({
          fieldId: id,
          fileName: z
            .string()
            .trim()
            .min(1)
            .max(200)
            .refine((name) => !/[\x00-\x1f/\\]/.test(name), 'Use a plain file name'),
          contentType: z.enum(['image/png', 'image/jpeg']),
          size: z.number().int().min(1).max(49999999),
          idempotencyKey: idempotencyKey.optional(),
        })
        .strict(),
      body,
    );
    const instance = await accessibleInstance(this.db, actor, instanceId, true);
    const field = fieldsOf(readDefinition(instance.templateRevision.definition)).find(
      (field) => field.id === input.fieldId,
    );
    if (!field || !['IMAGE', 'SIGNATURE'].includes(field.type))
      throw new BadRequestException('Upload must target an image or signature question');
    if (field.type === 'SIGNATURE' && input.size > 1048576)
      throw new BadRequestException('Signature image maximum is 1 MiB');
    await this.storage.ready();
    // An image or signature kept on the device while offline asks again under the same key until it is
    // uploaded; it gets the same asset (and a fresh upload address while the file has not arrived).
    const hash = key ? fingerprintOf({ actorId: actor.id, instanceId, ...input }) : null;
    const asset = await this.db.serial(async (tx) => {
      await accessibleInstance(tx, actor, instanceId, true);
      if (key) {
        const replay = await tx.checklistAsset.findUnique({
          where: { companyId_idempotencyKey: { companyId: actor.companyId, idempotencyKey: key } },
        });
        if (replay) {
          if (replay.fingerprint !== hash || replay.instanceId !== instanceId)
            throw new ConflictException('Idempotency key already used for a different upload');
          return replay;
        }
      }
      const asset = await tx.checklistAsset.create({
        data: {
          ...input,
          kind: field.type,
          companyId: actor.companyId,
          instanceId,
          uploadedById: actor.id,
          objectKey: `${actor.companyId}/checklists/${instanceId}/pending/${randomUUID()}`,
          idempotencyKey: key ?? null,
          fingerprint: hash,
        },
      });
      await record(tx, actor, 'checklist.upload_requested', 'checklistAsset', asset.id, {
        instanceId,
        fieldId: input.fieldId,
      });
      return asset;
    });
    if (asset.status === 'READY') return { id: asset.id, status: asset.status, uploadUrl: null, expiresInSeconds: 0 };
    const uploadUrl = await getSignedUrl(
      this.storage.signer(),
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: asset.objectKey,
        ContentType: asset.contentType,
        ContentLength: asset.size,
      }),
      { expiresIn: 300 },
    );
    return { id: asset.id, status: asset.status, uploadUrl, expiresInSeconds: 300 };
  }
  async complete(actor: Actor, assetId: string) {
    const asset = await this.db.checklistAsset.findFirst({ where: { id: assetId, companyId: actor.companyId } });
    if (!asset) throw new NotFoundException('Checklist asset not found');
    await accessibleInstance(this.db, actor, asset.instanceId);
    if (asset.status === 'READY') return { id: asset.id, status: asset.status };
    await accessibleInstance(this.db, actor, asset.instanceId, true);
    let bytes: Buffer;
    try {
      const meta = await this.storage
        .s3()
        .send(new HeadObjectCommand({ Bucket: this.storage.bucket, Key: asset.objectKey }));
      if (meta.ContentLength !== asset.size || meta.ContentType !== asset.contentType)
        throw new BadRequestException('Uploaded file does not match declared size/type');
      const object = await this.storage
        .s3()
        .send(new GetObjectCommand({ Bucket: this.storage.bucket, Key: asset.objectKey }));
      if (object.ContentLength !== asset.size || !object.Body) throw new BadRequestException('Upload size changed');
      bytes = Buffer.from(await object.Body.transformToByteArray());
      if (bytes.length !== asset.size) throw new BadRequestException('Upload size changed');
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('Upload has not completed or storage is unavailable');
    }
    const dimensions = await validateChecklistImage(bytes, asset.contentType);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const sealedKey = `${actor.companyId}/checklists/${asset.instanceId}/sealed/${randomUUID()}`;
    await this.storage.s3().send(
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: sealedKey,
        Body: bytes,
        ContentType: asset.contentType,
        ContentLength: bytes.length,
      }),
    );
    // Afterwards only the sealed copy the row records is kept.
    return this.storage.keepSealed(
      { pending: asset.objectKey, sealed: sealedKey },
      () =>
        this.db.serial(async (tx) => {
          await accessibleInstance(tx, actor, asset.instanceId);
          const current = await tx.checklistAsset.findFirst({
            where: { id: assetId, companyId: actor.companyId, instanceId: asset.instanceId },
          });
          if (!current) throw new NotFoundException('Checklist asset not found');
          if (current.status === 'READY') return { id: current.id, status: current.status };
          await accessibleInstance(tx, actor, asset.instanceId, true);
          const result = await tx.checklistAsset.update({
            where: { id: assetId },
            data: { status: 'READY', sealedKey, sha256, ...dimensions, completedAt: new Date() },
          });
          await record(tx, actor, 'checklist.asset_sealed', 'checklistAsset', assetId, {
            instanceId: asset.instanceId,
            fieldId: asset.fieldId,
            sha256,
          });
          return { id: result.id, status: result.status };
        }),
      async () =>
        (await this.db.checklistAsset.findUnique({ where: { id: assetId }, select: { sealedKey: true } }))?.sealedKey,
    );
  }
  /** Opens in the browser; `save` (Files and media, `?download=1`) asks the browser to save it instead. */
  async download(actor: Actor, assetId: string, save = false) {
    const asset = await this.db.checklistAsset.findFirst({
      where: { id: assetId, companyId: actor.companyId, status: 'READY' },
    });
    if (!asset?.sealedKey) throw new NotFoundException('Checklist asset not found');
    await accessibleInstance(this.db, actor, asset.instanceId);
    return {
      url: await getSignedUrl(
        this.storage.signer(),
        new GetObjectCommand({
          Bucket: this.storage.bucket,
          Key: asset.sealedKey,
          ResponseContentDisposition: `${save ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(asset.fileName).replaceAll("'", '%27')}`,
        }),
        { expiresIn: 60 },
      ),
      expiresInSeconds: 60,
    };
  }
  async loadSealed(companyId: string, instanceId: string, assetId: string) {
    const asset = await this.db.checklistAsset.findFirst({
      where: { id: assetId, companyId, instanceId, status: 'READY' },
    });
    if (!asset?.sealedKey) throw new NotFoundException('Saved checklist media is unavailable');
    try {
      const object = await this.storage
        .s3()
        .send(new GetObjectCommand({ Bucket: this.storage.bucket, Key: asset.sealedKey }));
      if (!object.Body || object.ContentLength !== asset.size) throw new Error('Media size mismatch');
      const bytes = Buffer.from(await object.Body.transformToByteArray());
      if (bytes.length !== asset.size || createHash('sha256').update(bytes).digest('hex') !== asset.sha256)
        throw new Error('Media integrity mismatch');
      return bytes;
    } catch {
      throw new ServiceUnavailableException('Saved checklist media could not be verified; export was not produced');
    }
  }
}
