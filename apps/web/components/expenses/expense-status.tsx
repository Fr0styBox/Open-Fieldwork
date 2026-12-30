import type { ExpenseRecord } from '@/lib/expense-types';

export function ExpenseStatus({ expense }: { expense: Pick<ExpenseRecord, 'deletedAt' | 'reimbursementStatus'> }) {
  const status = expense.deletedAt
    ? 'Deleted'
    : expense.reimbursementStatus === 'PAID'
      ? 'Reimbursed'
      : expense.reimbursementStatus === 'PENDING'
        ? 'Awaiting reimbursement'
        : 'No reimbursement';
  return (
    <span
      className={`badge ${expense.deletedAt ? 'red' : expense.reimbursementStatus === 'PAID' ? 'green' : expense.reimbursementStatus === 'PENDING' ? 'amber' : 'gray'}`}
    >
      {status}
    </span>
  );
}

export function CostBasis({ basis }: { basis: ExpenseRecord['costBasis'] }) {
  return <span className="expense-basis">{basis === 'AS_ENTERED' ? 'As entered' : 'Historical basis unknown'}</span>;
}
