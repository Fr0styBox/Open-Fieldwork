/**
 * Cleanup of unfinished uploads and of stored files nothing keeps (docs/features/upload-cleanup.md).
 * Off unless `UPLOAD_CLEANUP=on`, so a local or test setup keeps every row and object until its operator turns it on;
 * any other value is a configuration error that stops the API at start-up.
 */
export function uploadCleanupOn(value = process.env.UPLOAD_CLEANUP) {
  const setting = value?.trim().toLowerCase();
  if (setting === undefined || setting === '' || setting === 'off') return false;
  if (setting === 'on') return true;
  throw Object.assign(new Error('UPLOAD_CLEANUP must be on or off'), { name: 'StorageConfigurationError' });
}

/** A week: long enough for a phone that kept a file while offline to come back and finish it. */
export const DEFAULT_PENDING_TTL_HOURS = 168;

/** How long an upload may stay unfinished before the sweep removes it (`UPLOAD_PENDING_TTL_HOURS`, 1 to 720). */
export function pendingTtlHours(value = process.env.UPLOAD_PENDING_TTL_HOURS) {
  const setting = value?.trim();
  if (!setting) return DEFAULT_PENDING_TTL_HOURS;
  const hours = Number(setting);
  if (!/^\d+$/.test(setting) || hours < 1 || hours > 720)
    throw Object.assign(new Error('UPLOAD_PENDING_TTL_HOURS must be a whole number of hours from 1 to 720'), {
      name: 'StorageConfigurationError',
    });
  return hours;
}

/** Uploads begun before this moment and still unfinished are expired. */
export const expiryCutoff = (now: Date, hours: number) => new Date(now.getTime() - hours * 3_600_000);

/** The sweep runs at most once an hour; a pass reads uploads in batches, at most ten of each kind (1,000 uploads). */
export const SWEEP_INTERVAL_MS = 3_600_000;
export const SWEEP_BATCH = 100;
export const SWEEP_BATCHES = 10;

/** The kinds of upload, in the order a sweep visits them. */
// requestFormImage: an image a client uploaded on a request form, unfinished or never sent with a request.
export const uploadKinds = [
  'attachment',
  'checklistAsset',
  'expenseReceipt',
  'itemImage',
  'companyLogo',
  'requestFormImage',
] as const;
export type UploadKind = (typeof uploadKinds)[number];

/** The audit entry for an expired upload, on the record each kind's other upload entries use. */
export function expiryAudit(
  kind: UploadKind,
  row: { id: string; companyId: string; createdAt: Date; fileName: string; expenseId?: string; status?: string },
) {
  const metadata = {
    kind,
    uploadId: row.id,
    fileName: row.fileName,
    requestedAt: row.createdAt.toISOString(),
    ...(kind === 'requestFormImage' && row.status === 'READY' ? { unclaimed: true } : {}),
  };
  switch (kind) {
    case 'attachment':
      return { entityType: 'attachment', entityId: row.id, metadata };
    case 'checklistAsset':
      return { entityType: 'checklistAsset', entityId: row.id, metadata };
    case 'expenseReceipt':
      return { entityType: 'expense', entityId: row.expenseId!, metadata };
    case 'itemImage':
      return { entityType: 'item_image', entityId: row.id, metadata };
    case 'companyLogo':
      return { entityType: 'company', entityId: row.companyId, metadata };
    case 'requestFormImage':
      return { entityType: 'request_form_image', entityId: row.id, metadata };
  }
}
