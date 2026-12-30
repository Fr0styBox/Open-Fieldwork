import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { PrismaService } from '../common/prisma';
import { ChecklistsService } from '../checklists/checklists.service';
import { CommunicationsService } from './communications.service';
import { LocalMailAdapter, LocalMailMessage, localPdfAttachments } from './local-mail.adapter';

function fixture(options: { failure?: boolean; payload?: unknown } = {}) {
  const payload = options.payload ?? {
    instanceId: 'instance-a',
    submissionId: 'saved-version-1',
    recipient: 'client@example.test',
    subject: 'Inspection',
    message: 'Your saved inspection is attached.',
  };
  const event = { id: 'event-a', companyId: 'company-a', type: 'checklist.email_requested', payload, attempts: 1 };
  let result: Record<string, unknown> | undefined;
  let delivery: LocalMailMessage | undefined;
  const calls: unknown[][] = [];
  const db = {
    // No suppressed addresses.
    emailSuppression: { findMany: async () => [] },
    outboxEvent: {
      updateMany: async ({ where, data }: { where: { id?: string }; data: Record<string, unknown> }) => {
        if (where.id) result = data;
        return { count: 1 };
      },
    },
    // No reply-to choice and no active sender, so replies go to the company email.
    emailReplyTo: { findUnique: async () => null },
    company: { findUniqueOrThrow: async () => ({ email: 'office@example.test' }) },
    user: { findFirst: async () => null },
    $queryRaw: async () => [event],
    $transaction: async <T>(callback: (tx: unknown) => Promise<T>) => callback(db),
  };
  const pdf = Buffer.from('%PDF-1.7\nPINNED_RESPONSE_VERSION_ONE\n%%EOF');
  const checklists = {
    pdfForDelivery: async (...ids: unknown[]) => {
      calls.push(ids);
      if (options.failure) throw Object.assign(new Error('Private asset location'), { code: 'SEALED_ASSET_MISSING' });
      return { buffer: pdf, filename: 'checklist-instance-a-v1.pdf', title: 'Saved inspection' };
    },
  };
  const mail = {
    config: { enabled: true },
    deliver: async (message: LocalMailMessage) => {
      delivery = message;
      localPdfAttachments(message.attachments);
      return { destination: 'LOCAL_MAILPIT' };
    },
  };
  return {
    worker: new CommunicationsService(
      db as unknown as PrismaService,
      mail as unknown as LocalMailAdapter,
      checklists as unknown as ChecklistsService,
    ),
    calls,
    pdf,
    get delivery() {
      return delivery;
    },
    get result() {
      return result;
    },
  };
}

test('checklist worker renders exactly the company/instance/submission pinned by the queued event', async () => {
  const f = fixture();
  await f.worker.runOnce();
  assert.deepEqual(f.calls, [['company-a', 'instance-a', 'saved-version-1', undefined]]);
  assert.deepEqual(f.delivery?.to, ['client@example.test']);
  assert.equal(f.delivery?.attachments?.[0]?.content, f.pdf);
  assert.equal(f.result?.status, 'DELIVERED_LOCAL');
});

const renderContext = {
  company: {
    name: 'Company when queued',
    email: 'office@example.test',
    phone: null,
    address: 'Original office',
    timeZone: 'Asia/Kolkata',
  },
  target: {
    type: 'VISIT',
    label: 'Job #17',
    scheduledAtISO: '2026-10-15T08:00:00.000Z',
    clientName: 'Client when queued',
    serviceAddress: 'Original property',
  },
  savedBy: 'Employee when queued',
};
const contextPayload = (context: unknown) => ({
  instanceId: 'instance-a',
  submissionId: 'saved-version-1',
  recipient: 'client@example.test',
  subject: 'Inspection',
  message: 'Saved inspection',
  renderContext: context,
});

test('checklist worker passes the validated queue-time render context without reconstructing live metadata', async () => {
  const f = fixture({ payload: contextPayload(renderContext) });
  await f.worker.runOnce();
  assert.deepEqual(f.calls, [['company-a', 'instance-a', 'saved-version-1', renderContext]]);
  assert.equal(f.result?.status, 'DELIVERED_LOCAL');
});

test('malformed or extended render context is rejected instead of silently falling back to live metadata', async () => {
  for (const context of [
    { ...renderContext, company: { ...renderContext.company, secret: 'unexpected' } },
    { ...renderContext, company: { ...renderContext.company, timeZone: 'Not/A_Zone' } },
    { ...renderContext, target: { ...renderContext.target, scheduledAtISO: 'yesterday' } },
    { ...renderContext, target: { ...renderContext.target, url: 'https://example.test/image' } },
    null,
  ]) {
    const f = fixture({ payload: contextPayload(context) });
    await f.worker.runOnce();
    assert.deepEqual(f.calls, []);
    assert.equal(f.delivery, undefined);
    assert.equal(f.result?.status, 'NEEDS_CONFIGURATION');
    assert.equal(f.result?.lastError, 'INVALID_CHECKLIST_EVENT');
  }
});

test('checklist rendering failure and malformed event never mark email delivered', async () => {
  const failed = fixture({ failure: true });
  await failed.worker.runOnce();
  assert.equal(failed.delivery, undefined);
  assert.equal(failed.result?.status, 'PENDING');
  assert.equal(failed.result?.lastError, 'SEALED_ASSET_MISSING');
  const malformed = fixture({
    payload: {
      instanceId: 'instance-a',
      submissionId: 'saved-version-1',
      recipient: 'x@example.test',
      subject: 'header\r\ninjection',
      message: 'hello',
    },
  });
  await malformed.worker.runOnce();
  assert.deepEqual(malformed.calls, []);
  assert.equal(malformed.delivery, undefined);
  assert.equal(malformed.result?.status, 'NEEDS_CONFIGURATION');
});

test('local adapter only accepts bounded PDF buffers and strips path/URL attachment options', () => {
  const content = Buffer.from('%PDF-1.7\n%%EOF');
  const input = {
    filename: 'inspection.pdf',
    content,
    contentType: 'application/pdf' as const,
    path: 'secret.txt',
    href: 'http://example.test',
  };
  assert.deepEqual(localPdfAttachments([input]), [
    { filename: 'inspection.pdf', content, contentType: 'application/pdf' },
  ]);
  assert.throws(() => localPdfAttachments([{ ...input, filename: '../inspection.pdf' }]), /Only generated/);
  assert.throws(() => localPdfAttachments([{ ...input, content: Buffer.from('not PDF') }]), /Only generated/);
  const tooLarge = Buffer.alloc(10 * 1024 * 1024 + 1);
  content.copy(tooLarge);
  assert.throws(() => localPdfAttachments([{ ...input, content: tooLarge }]), /10 MiB/);
});

test('Export files: the local adapter takes a ZIP made here, within the same 10 MiB', () => {
  const zip = Buffer.alloc(40);
  zip.writeUInt32LE(0x04034b50, 0);
  const archive = {
    filename: 'note-files-job-12.zip',
    content: zip,
    contentType: 'application/zip' as const,
    archive: true as const,
  };
  assert.deepEqual(localPdfAttachments([archive]), [
    { filename: 'note-files-job-12.zip', content: zip, contentType: 'application/zip' },
  ]);
  assert.throws(
    () => localPdfAttachments([{ ...archive, content: Buffer.from('not a zip, just text here') }]),
    /Only ZIP archives/,
  );
  assert.throws(() => localPdfAttachments([{ ...archive, filename: '../files.zip' }]), /Only ZIP archives/);
  assert.throws(() => localPdfAttachments([{ ...archive, filename: 'files.exe' }]), /Only ZIP archives/);
  const tooLarge = Buffer.alloc(10 * 1024 * 1024 + 1);
  zip.copy(tooLarge);
  assert.throws(() => localPdfAttachments([{ ...archive, content: tooLarge }]), /10 MiB/);
});
