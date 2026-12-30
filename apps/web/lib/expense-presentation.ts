import type { ExpenseRecord, SelectedExpense } from './expense-types';

/** Parse the displayed decimal amount without silently rounding fractional cents. */
export function expenseAmountCents(input: string): number {
  const match = input.trim().match(/^([+-]?)(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) throw new Error('Enter an amount with up to two decimal places, such as 24.50 or -10.00.');
  const magnitude = BigInt(match[2]) * 100n + BigInt((match[3] || '').padEnd(2, '0'));
  const signed = match[1] === '-' ? -magnitude : magnitude;
  if (signed === 0n) throw new Error('Enter a nonzero amount. Use a negative amount for a credit or refund.');
  if (signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < BigInt(Number.MIN_SAFE_INTEGER))
    throw new Error('The amount is too large.');
  return Number(signed);
}

/** Keep exact integer cents intact when reopening an expense editor. */
export function expenseAmountInput(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new Error('Expense amount is unavailable.');
  const amount = Math.abs(cents);
  return `${cents < 0 ? '-' : ''}${Math.floor(amount / 100)}.${String(amount % 100).padStart(2, '0')}`;
}

export function receiptSize(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
    : `${Math.max(1, Math.ceil(bytes / 1024))} KiB`;
}

export function selectedExpense(expense: ExpenseRecord): SelectedExpense {
  if (!expense.reimbursableToId) throw new Error('This expense has no reimbursement recipient.');
  return {
    id: expense.id,
    version: expense.version,
    name: expense.name || expense.description || 'Expense',
    amountCents: expense.amountCents,
    userId: expense.reimbursableToId,
    userName: expense.reimbursableTo?.name || 'Team member',
    expenseDate: expense.expenseDate,
  };
}

/** Explicit selection is retained at the version the administrator reviewed. */
export function payrollSelection(
  userIds: string[],
  selected: { id: string; version: number; userId: string }[],
  includeTime: boolean,
  throughDate: string,
) {
  const people = [...new Set(userIds)].sort();
  if (!people.length) throw new Error('Select at least one team member.');
  if (selected.some((expense) => !people.includes(expense.userId)))
    throw new Error('Every selected expense must belong to a selected reimbursement recipient.');
  if (!includeTime && !selected.length) throw new Error('Select an expense or choose to include time.');
  if (new Set(selected.map((expense) => expense.id)).size !== selected.length)
    throw new Error('An expense can only be selected once.');
  return {
    userIds: people,
    throughDate,
    includeTime,
    expenses: selected.map(({ id, version }) => ({ id, version })).sort((a, b) => a.id.localeCompare(b.id)),
  };
}
