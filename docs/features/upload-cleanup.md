# Upload cleanup

Unfinished uploads and stored files that nothing keeps are removed automatically, so abandoned uploads do not hold slots or storage. This is storage housekeeping; nothing a user sees changes.

## How uploads work

Every file upload starts with a pending row and a presigned PUT that is valid for 5 minutes, then a `complete` call checks the bytes. Logos, item images, receipts and checklist images are sealed: `complete` writes a checked copy under `…/sealed/…`, while the raw upload sits under `…/pending/…`.

Without cleanup:

- An unfinished pending row keeps its slot. It counts against the ten receipts an expense may hold, and a pending job file blocks deleting the job.
- The raw upload stays after sealing.
- A sealed copy is written before its row is saved, so when two completions race or the save fails, the unused copy stays in storage.

## Settings

| Variable                   | Default        | Meaning                                                                                                                                          |
| -------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `UPLOAD_CLEANUP`           | `off`          | `on` enables everything below; any value other than `on` or `off` stops the API at start-up                                                      |
| `UPLOAD_PENDING_TTL_HOURS` | `168` (a week) | How long an upload may stay unfinished, 1 to 720 hours. A week leaves time for a phone that kept a file while offline to come back and finish it |

The cleanup is off by default for local work and tests, so a developer's database and bucket keep every row and object unless the operator turns it on. Production deployments should set `UPLOAD_CLEANUP=on`. With operator-owned buckets (`S3_MANAGE_BUCKET=false`), the storage key needs `s3:DeleteObject` as well as get, put and head ([integrations](../architecture/integrations.md)).

## Behavior with `UPLOAD_CLEANUP=on`

**Unfinished uploads expire.** An hourly sweep (`UploadCleanupService`, `apps/api/src/storage/upload-cleanup.ts`) looks for pending rows older than the TTL. It covers job, client and note files, checklist images and signatures, expense receipts, item images and logos. It also covers images clients upload on request forms ([request forms](request-forms.md)): unfinished ones, and sealed ones no request claimed (the form was left), whose sealed copy goes too. A claimed image is never removed. For each one:

- **The row goes first,** and only while it is still pending. A completion that wins the race keeps its file; one that loses then finds no upload (404).
- **Then the bytes,** if any reached storage.
- **An audit entry** `upload.pending_expired` is written with no actor. It is filed where that kind's other upload entries go: attachment, checklistAsset, expense (the receipt's expense), item_image, company (logos), or request_form_image (whose metadata adds `unclaimed: true` for a sealed image never sent). Its metadata holds the kind, upload id, file name and request time.
- **Limits:** a pass reads 100 uploads at a time, at most ten batches of each kind. An upload that cannot be removed is retried next pass.
- **Exception:** a receipt already removed with a reason keeps its row, which records that removal.

**Sealed uploads keep one file.** When a logo, item image, receipt or checklist image completes (`StorageService.keepSealed`), the row is read back afterwards:

- **This call's sealed copy is recorded:** the raw upload is removed.
- **Otherwise** (another completion won, or the save failed): this call's unused copy is removed.
- **The row cannot be read back:** nothing is removed.

An item image copied from a file or checklist image whose save fails removes its sealed copy.

**Failures never fail the user's request.** A file that storage refuses to delete is logged without its name and left in place.

**Database.** A pending item image or logo row can be deleted (migration 094). Sealed rows are append-only: deleting a sealed image, an old logo or the logo in use is still refused, and so is changing a sealed row.

## Not covered

- **Objects stored while cleanup was off.** Raw uploads and unused sealed copies from that time stay. Finding them would need comparing a listing of the bucket with the database, and operator-owned buckets may not grant listing.
- **Removed files.** Files removed with a reason keep their row and object: removed note files, removed receipts and removed logos.
- **Retention of finished files.** No retention period is applied to finished files, and there is no malware scan.

## Tests

- **Unit:** `apps/api/src/storage/upload-cleanup-policy.test.ts` covers the settings and the audit shapes. With a fake storage client it checks that `discard` is off unless enabled and that a refused delete never fails, and every `keepSealed` outcome: won, lost, failed save, unreadable row, off.
- **Integration:** `tests/integration/upload-cleanup.test.mjs` runs against a server with cleanup on:
  - after completing a logo, an item image, a receipt and a checklist image, storage holds the sealed copy and not the raw upload;
  - after a sweep, a client file, logo, item image and receipt that were unfinished for 72 hours (TTL 48 hours) are gone, with their bytes, and audited;
  - an unfinished upload from 47 hours ago, a removed receipt and sealed files stay;
  - an expired upload cannot be completed (404), and the hourly gate skips a second pass;
  - a job held only by an unfinished file can be deleted once the file expires;
  - with cleanup off nothing is removed.
