import { Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService, record } from '../common/prisma';
import { StorageModule, StorageService } from './storage.module';
import {
  expiryAudit,
  expiryCutoff,
  pendingTtlHours,
  SWEEP_BATCH,
  SWEEP_BATCHES,
  SWEEP_INTERVAL_MS,
  uploadCleanupOn,
  uploadKinds,
  type UploadKind,
} from './upload-cleanup-policy';

type PendingRow = {
  id: string;
  companyId: string;
  objectKey: string;
  fileName: string;
  createdAt: Date;
  expenseId?: string;
  status?: string;
  sealedKey?: string | null;
};
const select = { id: true, companyId: true, objectKey: true, fileName: true, createdAt: true } as const;

/**
 * An upload still unfinished after `UPLOAD_PENDING_TTL_HOURS` (a week by default) is removed with any bytes that
 * reached storage, and audited. Runs hourly, only while UPLOAD_CLEANUP=on.
 */
@Injectable()
export class UploadCleanupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(UploadCleanupService.name);
  private timer?: NodeJS.Timeout;
  private active?: Promise<unknown>;
  private lastSweep = 0;
  constructor(
    private readonly db: PrismaService,
    private readonly storage: StorageService,
  ) {}

  onModuleInit() {
    // Both settings are read now, so a wrong value stops the API at start-up instead of at the first sweep.
    const on = uploadCleanupOn();
    pendingTtlHours();
    if (!on) return;
    this.timer = setInterval(() => {
      if (this.active) return;
      this.active = this.sweepOnce()
        .catch(() => this.logger.warn('Upload cleanup pass failed; it is tried again next hour'))
        .finally(() => {
          this.active = undefined;
        });
    }, 60_000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.active;
  }

  /**
   * One pass over every company, or one company when `companyId` is given; `force` skips the hourly gate (tests and
   * operators). Returns how many uploads of each kind expired.
   */
  async sweepOnce(now = new Date(), force = false, companyId?: string) {
    const expired: Record<UploadKind, number> = {
      attachment: 0,
      checklistAsset: 0,
      expenseReceipt: 0,
      itemImage: 0,
      companyLogo: 0,
      requestFormImage: 0,
    };
    if (!uploadCleanupOn()) return expired;
    const elapsed = now.getTime() - this.lastSweep;
    if (!force && elapsed >= 0 && elapsed < SWEEP_INTERVAL_MS) return expired;
    this.lastSweep = now.getTime();
    const cutoff = expiryCutoff(now, pendingTtlHours());
    for (const kind of uploadKinds) {
      // An upload that cannot be removed now is left for the next pass instead of being read again in this one.
      const failed: string[] = [];
      for (let batch = 0; batch < SWEEP_BATCHES; batch++) {
        const rows = await this.pending(kind, cutoff, companyId, failed);
        for (const row of rows) {
          try {
            if (await this.expire(kind, row)) expired[kind]++;
          } catch {
            failed.push(row.id);
            this.logger.warn(`An unfinished ${kind} upload could not be removed; it is tried again next pass`);
          }
        }
        if (rows.length < SWEEP_BATCH) break;
      }
    }
    return expired;
  }

  private pending(
    kind: UploadKind,
    cutoff: Date,
    companyId: string | undefined,
    failed: string[],
  ): Promise<PendingRow[]> {
    const where = {
      status: 'PENDING',
      createdAt: { lt: cutoff },
      ...(companyId ? { companyId } : {}),
      ...(failed.length ? { id: { notIn: failed } } : {}),
    };
    const page = { where, select, orderBy: { createdAt: 'asc' as const }, take: SWEEP_BATCH };
    switch (kind) {
      case 'attachment':
        return this.db.attachment.findMany(page);
      case 'checklistAsset':
        return this.db.checklistAsset.findMany(page);
      // A receipt removed with a reason keeps its row as the record of that removal.
      case 'expenseReceipt':
        return this.db.expenseReceipt.findMany({
          ...page,
          where: { ...where, deletedAt: null },
          select: { ...select, expenseId: true },
        });
      case 'itemImage':
        return this.db.itemImage.findMany(page);
      case 'companyLogo':
        return this.db.companyLogo.findMany(page);
      // A request form image is also removed once sealed if no request claimed it (the form was abandoned).
      case 'requestFormImage':
        return this.db.requestFormImage.findMany({
          ...page,
          where: { ...where, status: { in: ['PENDING', 'READY'] }, requestId: null },
          select: { ...select, status: true, sealedKey: true },
        });
    }
  }

  /**
   * The row goes first, and only while it is still unfinished: a completion that wins the race keeps its file, and
   * one that loses finds no upload. Bytes that reached storage are removed after the row.
   */
  private async expire(kind: UploadKind, row: PendingRow) {
    const removed = await this.db.serial(async (tx) => {
      const where = { id: row.id, companyId: row.companyId, status: 'PENDING' };
      const result =
        kind === 'attachment'
          ? await tx.attachment.deleteMany({ where })
          : kind === 'checklistAsset'
            ? await tx.checklistAsset.deleteMany({ where })
            : kind === 'expenseReceipt'
              ? await tx.expenseReceipt.deleteMany({ where: { ...where, deletedAt: null } })
              : kind === 'itemImage'
                ? await tx.itemImage.deleteMany({ where })
                : kind === 'requestFormImage'
                  ? await tx.requestFormImage.deleteMany({
                      where: { id: row.id, companyId: row.companyId, requestId: null },
                    })
                  : await tx.companyLogo.deleteMany({ where });
      if (!result.count) return false;
      const audit = expiryAudit(kind, row);
      await record(
        tx,
        { id: null, companyId: row.companyId },
        'upload.pending_expired',
        audit.entityType,
        audit.entityId,
        audit.metadata,
      );
      return true;
    });
    if (removed) await this.storage.discard([row.objectKey, ...(row.sealedKey ? [row.sealedKey] : [])]);
    return removed;
  }
}

@Module({ imports: [StorageModule], providers: [UploadCleanupService], exports: [UploadCleanupService] })
export class UploadCleanupModule {}
