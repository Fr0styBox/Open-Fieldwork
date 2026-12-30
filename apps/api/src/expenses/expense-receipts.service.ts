import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Actor } from '../common/access';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { StorageService } from '../storage/storage.module';
import { version } from '../time/time-input';
import { validateChecklistImage } from '../checklists/checklist-images';
import { accessibleExpense, assertExpenseEditable, expenseInclude, expenseSnapshot, json } from './expense-access';
import { assertVersion, deleteExpenseInput } from './expense-policy';
import { validateExpensePdf } from './expense-pdf-validation';

@Injectable()
export class ExpenseReceiptsService {
  constructor(
    private readonly db: PrismaService,
    private readonly storage: StorageService,
  ) {}
  async begin(actor: Actor, expenseId: string, body: unknown) {
    const input = parse(
      z
        .object({
          version,
          fileName: z
            .string()
            .trim()
            .min(1)
            .max(200)
            .refine((name) => !/[\x00-\x1f/\\]/.test(name), 'Use a plain file name'),
          contentType: z.enum(['image/png', 'image/jpeg', 'application/pdf']),
          size: z
            .number()
            .int()
            .min(1)
            .max(20 * 1024 * 1024),
        })
        .strict(),
      body,
    );
    const readable = await accessibleExpense(this.db, actor, expenseId);
    assertExpenseEditable(readable, actor);
    assertVersion(readable.version, input.version);
    await this.storage.ready();
    const result = await this.db.serial(async (tx) => {
      const before = await accessibleExpense(tx, actor, expenseId);
      assertExpenseEditable(before, actor);
      assertVersion(before.version, input.version);
      if ((await tx.expenseReceipt.count({ where: { expenseId, companyId: actor.companyId, deletedAt: null } })) >= 10)
        throw new ConflictException('Maximum ten pending or ready receipts per expense');
      const { version: _, ...metadata } = input;
      const receipt = await tx.expenseReceipt.create({
        data: {
          ...metadata,
          expenseId,
          companyId: actor.companyId,
          uploadedById: actor.id,
          objectKey: `${actor.companyId}/expenses/${expenseId}/pending/${randomUUID()}`,
        },
      });
      const after = await tx.expense.update({
        where: { id: expenseId },
        data: { version: { increment: 1 } },
        include: expenseInclude,
      });
      await record(tx, actor, 'expense.receipt_requested', 'expense', expenseId, {
        before: json(expenseSnapshot(before)),
        after: json(expenseSnapshot(after)),
        receiptId: receipt.id,
        fileName: receipt.fileName,
      });
      return { receipt, expenseVersion: after.version };
    });
    const uploadUrl = await getSignedUrl(
      this.storage.signer(),
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: result.receipt.objectKey,
        ContentType: result.receipt.contentType,
        ContentLength: result.receipt.size,
      }),
      { expiresIn: 300 },
    );
    return { id: result.receipt.id, uploadUrl, expiresInSeconds: 300, expenseVersion: result.expenseVersion };
  }
  async complete(actor: Actor, receiptId: string, body: unknown) {
    parse(z.object({}).strict(), body);
    const receipt = await this.db.expenseReceipt.findFirst({ where: { id: receiptId, companyId: actor.companyId } });
    if (!receipt) throw new NotFoundException('Receipt not found');
    const expense = await accessibleExpense(this.db, actor, receipt.expenseId);
    if (receipt.status === 'READY') return { id: receipt.id, status: receipt.status, expenseVersion: expense.version };
    if (receipt.deletedAt) throw new ConflictException('Removed receipt cannot be completed');
    assertExpenseEditable(expense, actor);
    let bytes: Buffer;
    try {
      const meta = await this.storage
        .s3()
        .send(new HeadObjectCommand({ Bucket: this.storage.bucket, Key: receipt.objectKey }));
      if (meta.ContentLength !== receipt.size || meta.ContentType !== receipt.contentType)
        throw new BadRequestException('Uploaded receipt does not match declared size/type');
      const object = await this.storage
        .s3()
        .send(new GetObjectCommand({ Bucket: this.storage.bucket, Key: receipt.objectKey }));
      if (object.ContentLength !== receipt.size || !object.Body)
        throw new BadRequestException('Receipt upload changed or is incomplete');
      bytes = Buffer.from(await object.Body.transformToByteArray());
      if (bytes.length !== receipt.size) throw new BadRequestException('Receipt upload size changed');
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('Receipt upload is unavailable or incomplete');
    }
    const dimensions =
      receipt.contentType === 'application/pdf'
        ? await validateExpensePdf(bytes)
        : await validateChecklistImage(bytes, receipt.contentType);
    const sha256 = createHash('sha256').update(bytes).digest('hex'),
      sealedKey = `${actor.companyId}/expenses/${receipt.expenseId}/sealed/${randomUUID()}`;
    await this.storage.s3().send(
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: sealedKey,
        Body: bytes,
        ContentType: receipt.contentType,
        ContentLength: bytes.length,
      }),
    );
    // Afterwards only the sealed copy the row records is kept.
    return this.storage.keepSealed(
      { pending: receipt.objectKey, sealed: sealedKey },
      () =>
        this.db.serial(async (tx) => {
          const before = await accessibleExpense(tx, actor, receipt.expenseId);
          const current = await tx.expenseReceipt.findFirst({
            where: { id: receiptId, companyId: actor.companyId, expenseId: receipt.expenseId },
          });
          if (!current) throw new NotFoundException('Receipt not found');
          if (current.status === 'READY')
            return { id: current.id, status: current.status, expenseVersion: before.version };
          if (current.deletedAt) throw new ConflictException('Removed receipt cannot be completed');
          assertExpenseEditable(before, actor);
          const ready = await tx.expenseReceipt.update({
            where: { id: receiptId },
            data: { status: 'READY', sealedKey, sha256, ...dimensions, completedAt: new Date() },
          });
          const after = await tx.expense.update({ where: { id: before.id }, data: { version: { increment: 1 } } });
          await record(tx, actor, 'expense.receipt_sealed', 'expense', before.id, {
            before: json(expenseSnapshot(before)),
            after: json(expenseSnapshot(after)),
            receiptId,
            sha256,
          });
          return { id: ready.id, status: ready.status, expenseVersion: after.version };
        }),
      async () =>
        (await this.db.expenseReceipt.findUnique({ where: { id: receiptId }, select: { sealedKey: true } }))?.sealedKey,
    );
  }
  async download(actor: Actor, receiptId: string) {
    const receipt = await this.db.expenseReceipt.findFirst({
      where: { id: receiptId, companyId: actor.companyId, status: 'READY' },
    });
    if (!receipt?.sealedKey) throw new NotFoundException('Receipt not found');
    await accessibleExpense(this.db, actor, receipt.expenseId);
    return {
      url: await getSignedUrl(
        this.storage.signer(),
        new GetObjectCommand({
          Bucket: this.storage.bucket,
          Key: receipt.sealedKey,
          ResponseContentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(receipt.fileName).replaceAll("'", '%27')}`,
        }),
        { expiresIn: 60 },
      ),
      expiresInSeconds: 60,
    };
  }
  async remove(actor: Actor, receiptId: string, body: unknown) {
    const input = parse(deleteExpenseInput, body);
    return this.db.serial(async (tx) => {
      const receipt = await tx.expenseReceipt.findFirst({ where: { id: receiptId, companyId: actor.companyId } });
      if (!receipt) throw new NotFoundException('Receipt not found');
      const before = await accessibleExpense(tx, actor, receipt.expenseId);
      assertExpenseEditable(before, actor);
      assertVersion(before.version, input.version);
      if (receipt.deletedAt) throw new ConflictException('Receipt is already removed');
      const afterReceipt = await tx.expenseReceipt.update({
        where: { id: receiptId },
        data: { deletedAt: new Date(), deletedById: actor.id },
      });
      const after = await tx.expense.update({ where: { id: before.id }, data: { version: { increment: 1 } } });
      await record(tx, actor, 'expense.receipt_removed', 'expense', before.id, {
        before: json(expenseSnapshot(before)),
        after: json(expenseSnapshot(after)),
        receiptId,
        reason: input.reason,
      });
      return { id: afterReceipt.id, deletedAt: afterReceipt.deletedAt, expenseVersion: after.version };
    });
  }
}
