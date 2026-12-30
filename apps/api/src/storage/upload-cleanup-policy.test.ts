import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_PENDING_TTL_HOURS,
  expiryAudit,
  expiryCutoff,
  pendingTtlHours,
  uploadCleanupOn,
} from './upload-cleanup-policy';
import { StorageService } from './storage.module';

// Cleanup of unfinished uploads and of stored files nothing keeps.
test('UPLOAD_CLEANUP is off unless set to on; UPLOAD_PENDING_TTL_HOURS is a week unless set to 1–720 hours', () => {
  for (const value of [undefined, '', 'off', ' OFF ']) assert.equal(uploadCleanupOn(value), false, String(value));
  for (const value of ['on', ' On ']) assert.equal(uploadCleanupOn(value), true, value);
  assert.throws(
    () => uploadCleanupOn('yes'),
    (error: Error) =>
      error.name === 'StorageConfigurationError' && error.message === 'UPLOAD_CLEANUP must be on or off',
  );
  assert.equal(DEFAULT_PENDING_TTL_HOURS, 168);
  for (const value of [undefined, '', '  ']) assert.equal(pendingTtlHours(value), 168, String(value));
  assert.deepEqual(
    ['1', '24', ' 720 '].map((value) => pendingTtlHours(value)),
    [1, 24, 720],
  );
  for (const value of ['0', '721', '1.5', '-2', '12h', '1e2'])
    assert.throws(
      () => pendingTtlHours(value),
      /UPLOAD_PENDING_TTL_HOURS must be a whole number of hours from 1 to 720/,
      value,
    );
  assert.equal(expiryCutoff(new Date('2026-10-19T12:00:00.000Z'), 168).toISOString(), '2026-10-12T12:00:00.000Z');
});

test("an expired upload is audited on the record its kind's other upload entries use", () => {
  const row = {
    id: 'up-1',
    companyId: 'co-1',
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    fileName: 'receipt.png',
    expenseId: 'exp-1',
  };
  const metadata = (kind: string) => ({
    kind,
    uploadId: 'up-1',
    fileName: 'receipt.png',
    requestedAt: '2026-10-01T00:00:00.000Z',
  });
  assert.deepEqual(expiryAudit('attachment', row), {
    entityType: 'attachment',
    entityId: 'up-1',
    metadata: metadata('attachment'),
  });
  assert.deepEqual(expiryAudit('checklistAsset', row), {
    entityType: 'checklistAsset',
    entityId: 'up-1',
    metadata: metadata('checklistAsset'),
  });
  assert.deepEqual(expiryAudit('expenseReceipt', row), {
    entityType: 'expense',
    entityId: 'exp-1',
    metadata: metadata('expenseReceipt'),
  });
  assert.deepEqual(expiryAudit('itemImage', row), {
    entityType: 'item_image',
    entityId: 'up-1',
    metadata: metadata('itemImage'),
  });
  assert.deepEqual(expiryAudit('companyLogo', row), {
    entityType: 'company',
    entityId: 'co-1',
    metadata: metadata('companyLogo'),
  });
  assert.deepEqual(expiryAudit('requestFormImage', row), {
    entityType: 'request_form_image',
    entityId: 'up-1',
    metadata: metadata('requestFormImage'),
  });
  assert.deepEqual(
    expiryAudit('requestFormImage', { ...row, status: 'READY' }).metadata,
    { ...metadata('requestFormImage'), unclaimed: true },
    'a sealed image never sent with a request',
  );
});

/** A StorageService whose S3 client is a fake that records deletions; `failKey` is refused. */
function storage(cleanup: string | undefined, failKey?: string) {
  const saved = { ...process.env };
  Object.assign(process.env, {
    S3_ENDPOINT: 'http://127.0.0.1:1',
    S3_ACCESS_KEY: 'test-access',
    S3_SECRET_KEY: 'test-secret-value',
  });
  if (cleanup === undefined) delete process.env.UPLOAD_CLEANUP;
  else process.env.UPLOAD_CLEANUP = cleanup;
  const deleted: string[] = [];
  const service = new StorageService();
  (service as unknown as { client: unknown }).client = {
    send: async (command: { constructor: { name: string }; input: { Key: string } }) => {
      assert.equal(command.constructor.name, 'DeleteObjectCommand');
      if (command.input.Key === failKey)
        throw Object.assign(new Error('denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } });
      deleted.push(command.input.Key);
      return {};
    },
  };
  const restore = () => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  };
  return { service, deleted, restore };
}

test('discard removes files only while cleanup is on, and a refused removal never fails the caller', async () => {
  const off = storage(undefined);
  try {
    assert.equal(await off.service.discard(['co/a']), 0);
    assert.deepEqual(off.deleted, []);
  } finally {
    off.restore();
  }
  const on = storage('on', 'co/refused');
  try {
    assert.equal(await on.service.discard(['co/a', null, undefined, 'co/refused', 'co/b']), 2);
    assert.deepEqual(on.deleted, ['co/a', 'co/b']);
  } finally {
    on.restore();
  }
});

test('keepSealed keeps only the sealed copy the row records', async () => {
  const keys = { pending: 'co/pending/1', sealed: 'co/sealed/1' };
  const won = storage('on');
  try {
    assert.equal(
      await won.service.keepSealed(
        keys,
        async () => 'saved',
        async () => keys.sealed,
      ),
      'saved',
    );
    assert.deepEqual(won.deleted, [keys.pending], 'this call sealed it: the raw upload goes');
  } finally {
    won.restore();
  }
  const lost = storage('on');
  try {
    await lost.service.keepSealed(
      keys,
      async () => 'saved',
      async () => 'co/sealed/other',
    );
    assert.deepEqual(lost.deleted, [keys.sealed], 'another completion won: this copy goes');
  } finally {
    lost.restore();
  }
  const failed = storage('on');
  try {
    await assert.rejects(
      failed.service.keepSealed(
        keys,
        async () => {
          throw new Error('conflict');
        },
        async () => null,
      ),
      /conflict/,
    );
    assert.deepEqual(failed.deleted, [keys.sealed], 'a save that failed leaves no copy behind');
  } finally {
    failed.restore();
  }
  const unknown = storage('on');
  try {
    await unknown.service.keepSealed(
      keys,
      async () => 'saved',
      async () => {
        throw new Error('database away');
      },
    );
    assert.deepEqual(unknown.deleted, [], 'when the row cannot be read back nothing is removed');
  } finally {
    unknown.restore();
  }
  const off = storage('off');
  try {
    let reads = 0;
    await off.service.keepSealed(
      keys,
      async () => 'saved',
      async () => {
        reads++;
        return keys.sealed;
      },
    );
    assert.deepEqual([off.deleted, reads], [[], 0], 'off: no read-back and no removal');
  } finally {
    off.restore();
  }
});
