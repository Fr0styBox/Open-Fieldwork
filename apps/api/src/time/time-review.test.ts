import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Actor } from '../common/access';
import { PrismaService } from '../common/prisma';
import { TimeService } from './time.service';

const office: Actor = {
  id: 'office-a',
  companyId: 'company-a',
  name: 'Office',
  email: 'office@example.test',
  role: 'OFFICE',
  hourlyCostCents: 0,
};
const field: Actor = { ...office, id: 'worker-a', name: 'Field', role: 'FIELD' };
function fixture() {
  // Existing entries rounded elapsed milliseconds before this module existed.
  const entry = {
    id: 'entry-a',
    companyId: 'company-a',
    userId: 'worker-a',
    jobId: null,
    visitId: null,
    assessmentId: null,
    categoryId: 'general-a',
    categoryCode: 'GENERAL',
    categoryName: 'General',
    payable: true,
    startedAt: new Date('2026-01-01T23:59:59.200Z'),
    endedAt: new Date('2026-01-02T00:00:00.800Z'),
    durationSeconds: 2,
    durationMinutes: 0,
    hourlyCostCents: 360000,
    note: 'Original',
    source: 'MANUAL',
    status: 'APPROVED',
    approvedAt: new Date('2026-01-03T00:00Z'),
    approvedById: 'office-a',
    paidAt: null,
    paidById: null,
    deletedAt: null,
    deletedById: null,
    version: 5,
    createdAt: new Date('2026-01-03T00:00Z'),
    updatedAt: new Date('2026-01-03T00:00Z'),
    user: { id: 'worker-a', name: 'Worker' },
    job: null,
    assessment: null,
  };
  const audits: Array<{ metadata: unknown }> = [];
  const db = {
    company: { findUniqueOrThrow: async () => ({ timeZone: 'UTC' }) },
    timeSettings: { findUnique: async () => null },
    timeEntry: {
      fields: { startedAt: 'startedAt' },
      findFirst: async ({ where }: { where: { id?: string; companyId?: string; userId?: string } }) => {
        if (!where.id) return null; // No other tracked interval overlaps the fixture.
        return where.id === entry.id &&
          where.companyId === entry.companyId &&
          (!where.userId || where.userId === entry.userId)
          ? { ...entry }
          : null;
      },
      findMany: async () => [entry],
      update: async ({ data }: { data: Record<string, unknown> }) => {
        const { version, ...rest } = data;
        Object.assign(entry, rest, { version: entry.version + (version as { increment: number }).increment });
        return { ...entry };
      },
    },
    user: {
      findFirst: async ({ where }: { where: { id: string; companyId: string } }) =>
        where.companyId === 'company-a'
          ? { id: where.id, companyId: where.companyId, active: true, hourlyCostCents: 720000 }
          : null,
      findMany: async () => [{ id: entry.userId, name: 'Worker' }],
    },
    auditLog: {
      create: async ({ data }: { data: { metadata: unknown } }) => {
        audits.push(data);
        return data;
      },
      findMany: async () => [
        {
          id: 'audit-a',
          action: 'time.updated',
          createdAt: entry.createdAt,
          actor: { id: office.id, name: office.name },
          metadata: {
            before: { hourlyCostCents: 360000, nested: [{ costCents: 200, note: 'Keep this' }] },
            after: { durationSeconds: 2, hourlyCostCents: 720000 },
          },
        },
      ],
    },
    serial: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };
  return { entry, audits, service: new TimeService(db as unknown as PrismaService) };
}

test('daily parts conserve a legacy rounded duration snapshot across midnight', async () => {
  const f = fixture();
  const before = await f.service.timesheet(office, { date: '2026-01-01', view: 'day' });
  const after = await f.service.timesheet(office, { date: '2026-01-02', view: 'day' });
  assert.equal(before.totals.payableSeconds + after.totals.payableSeconds, f.entry.durationSeconds);
  assert.equal(before.users[0]!.totalSeconds + after.users[0]!.totalSeconds, 2);
  assert.equal(before.entries[0]!.costCents, 200);
});

test('notes-only supervisor edit preserves reviewed duration, wage and approval snapshots', async () => {
  const f = fixture();
  const approvedAt = f.entry.approvedAt;
  const result = await f.service.edit(office, f.entry.id, { version: 5, note: 'Corrected note' });
  assert.equal(result.durationSeconds, 2);
  assert.equal(result.hourlyCostCents, 360000);
  assert.equal(result.costCents, 200);
  assert.equal(result.status, 'APPROVED');
  assert.equal(result.approvedAt, approvedAt);
  assert.equal(result.version, 6);
  assert.equal(f.audits.length, 1);
  const metadata = f.audits[0]!.metadata as {
    before: { note: string; durationSeconds: number };
    after: { note: string; durationSeconds: number };
  };
  assert.deepEqual([metadata.before.note, metadata.after.note], ['Original', 'Corrected note']);
  assert.equal(metadata.before.durationSeconds, metadata.after.durationSeconds);
});

test('employee reassignment updates wage but retains the unchanged duration snapshot', async () => {
  const f = fixture();
  const result = await f.service.edit(office, f.entry.id, { version: 5, userId: 'worker-b' });
  assert.equal(result.userId, 'worker-b');
  assert.equal(result.hourlyCostCents, 720000);
  assert.equal(result.durationSeconds, 2);
  assert.equal(result.costCents, 400);
});

test('legacy sub-second manual entry remains editable without changing its endpoints', async () => {
  const f = fixture();
  f.entry.startedAt = new Date('2026-01-01T23:59:59.700Z');
  f.entry.endedAt = new Date('2026-01-02T00:00:00.300Z');
  f.entry.durationSeconds = 1;
  const result = await f.service.edit(office, f.entry.id, { version: 5, note: 'Clarified historical entry' });
  assert.equal(result.durationSeconds, 1);
  assert.equal(result.startedAt.toISOString(), '2026-01-01T23:59:59.700Z');
  assert.equal(result.endedAt!.toISOString(), '2026-01-02T00:00:00.300Z');
});

test('field history recursively removes wage and calculated cost while retaining ordinary evidence', async () => {
  const f = fixture();
  const history = await f.service.history(field, f.entry.id);
  assert.deepEqual(history.items[0]!.before, { nested: [{ note: 'Keep this' }] });
  assert.deepEqual(history.items[0]!.after, { durationSeconds: 2 });
  assert.equal(history.items[0]!.actor.name, 'Office');
  const privileged = await f.service.history(office, f.entry.id);
  assert.equal((privileged.items[0]!.after as { hourlyCostCents: number }).hourlyCostCents, 720000);
});
