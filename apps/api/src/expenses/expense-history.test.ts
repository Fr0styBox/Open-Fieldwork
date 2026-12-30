import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Actor } from '../common/access';
import { PrismaService } from '../common/prisma';
import { ExpensesService } from './expenses.service';

test('receipt history preserves event-time fingerprint and filename instead of projecting later metadata', async () => {
  const actor: Actor = {
    id: 'office-a',
    companyId: 'company-a',
    name: 'Office',
    email: 'office@example.test',
    role: 'OFFICE',
    hourlyCostCents: 0,
  };
  const recordedHash = 'a'.repeat(64),
    currentHash = 'b'.repeat(64);
  const rows = [
    {
      id: 'requested',
      action: 'expense.receipt_requested',
      metadata: { receiptId: 'receipt-a', fileName: 'original.png', after: { id: 'expense-a', version: 2 } },
    },
    {
      id: 'sealed',
      action: 'expense.receipt_sealed',
      metadata: { receiptId: 'receipt-a', sha256: recordedHash, after: { id: 'expense-a', version: 3 } },
    },
    {
      id: 'removed',
      action: 'expense.receipt_removed',
      metadata: { receiptId: 'receipt-a', reason: 'Duplicate', after: { id: 'expense-a', version: 4 } },
    },
  ].map((row) => ({ ...row, createdAt: new Date('2026-10-15T00:00Z'), actor: { id: actor.id, name: actor.name } }));
  const db = {
    expense: { findFirst: async () => ({ id: 'expense-a' }) },
    auditLog: { findMany: async () => rows },
    expenseReceipt: {
      findMany: async () => [{ id: 'receipt-a', fileName: 'immutable-fallback.png', sha256: currentHash }],
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>, options: { isolationLevel: string }) => {
      assert.equal(options.isolationLevel, 'RepeatableRead');
      return fn(db);
    },
  };
  const result = await new ExpensesService(db as unknown as PrismaService).history(actor, 'expense-a');
  assert.deepEqual(result.items.find((item) => item.id === 'requested')?.receipt, {
    id: 'receipt-a',
    fileName: 'original.png',
    sha256: null,
  });
  assert.deepEqual(result.items.find((item) => item.id === 'sealed')?.receipt, {
    id: 'receipt-a',
    fileName: 'immutable-fallback.png',
    sha256: recordedHash,
  });
  assert.equal(result.items.find((item) => item.id === 'removed')?.receipt?.sha256, null);
  assert.equal(JSON.stringify(result).includes(currentHash), false);
});
