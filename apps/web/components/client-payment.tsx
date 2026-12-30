'use client';
import { useState } from 'react';
import { ReceiptText } from 'lucide-react';
import { date, money, save } from '@/lib/api';
import {
  allocationPlan,
  initialSelection,
  selectAll,
  type ClientPaymentView,
  type OpenInvoice,
  type Selection,
} from '@/lib/client-payments';
import { depositMethodLabel, depositMethods } from '@/lib/deposit-presentation';
import { Field, Form, Modal, Select } from './ui';
import { mailQueued } from '@/lib/mail-delivery';

// One payment received for several invoices: tick invoices, adjust amounts (each defaults to
// its balance), and save. Offline bookkeeping only; the API checks every amount and sends one combined receipt.
export function RecordClientPaymentDialog({
  clientId,
  invoices,
  onClose,
  onRecorded,
}: {
  clientId: string;
  invoices: OpenInvoice[];
  onClose: () => void;
  onRecorded: (message: string) => void;
}) {
  const [selection, setSelection] = useState<Selection>(() => initialSelection(invoices));
  const [method, setMethod] = useState('CHECK');
  const [reference, setReference] = useState('');
  const [key] = useState(() => crypto.randomUUID());
  const plan = allocationPlan(invoices, selection);
  const everything = invoices.length > 0 && invoices.every((invoice) => selection[invoice.id]?.selected);
  const update = (id: string, patch: Partial<Selection[string]>) =>
    setSelection((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  return (
    <Modal
      title="Record a payment"
      subtitle="One payment received for one or more open invoices. Nothing is charged; this records money already received."
      onClose={onClose}
      wide
    >
      <Form
        submitLabel={plan.totalCents ? `Record ${money(plan.totalCents)}` : 'Record payment'}
        onCancel={onClose}
        onSubmit={async () => {
          if (plan.problem) throw new Error(plan.problem);
          await save(`clients/${clientId}/payments`, {
            method,
            ...(reference.trim() ? { reference: reference.trim() } : {}),
            idempotencyKey: key,
            allocations: plan.allocations,
          });
          onRecorded(
            `Payment of ${money(plan.totalCents)} recorded across ${plan.allocations.length} invoice${plan.allocations.length === 1 ? '' : 's'}. A receipt was ${mailQueued()}.`,
          );
        }}
      >
        <div className="form-row">
          <Field label="Method" required>
            <Select value={method} onChange={(event) => setMethod(event.target.value)}>
              {depositMethods.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Reference" hint="Check number or transaction reference">
            <input maxLength={300} value={reference} onChange={(event) => setReference(event.target.value)} />
          </Field>
        </div>
        <div className="client-payment-table" role="group" aria-label="Invoices to pay">
          <label className="inline-checkbox client-payment-all">
            <input
              type="checkbox"
              checked={everything}
              onChange={(event) => setSelection((current) => selectAll(current, event.target.checked))}
            />
            Select all open invoices
          </label>
          {invoices.map((invoice) => {
            const row = selection[invoice.id];
            return (
              <div key={invoice.id} className={`client-payment-row${row.selected ? ' selected' : ''}`}>
                <label className="inline-checkbox">
                  <input
                    type="checkbox"
                    checked={row.selected}
                    onChange={(event) => update(invoice.id, { selected: event.target.checked })}
                  />
                  <span>
                    Invoice #{invoice.number}
                    <small>Balance {money(invoice.balanceCents)}</small>
                  </span>
                </label>
                <Field label="Payment">
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0.01"
                    step="0.01"
                    max={(invoice.balanceCents / 100).toFixed(2)}
                    value={row.amount}
                    disabled={!row.selected}
                    aria-label={`Payment for invoice #${invoice.number}`}
                    onChange={(event) => update(invoice.id, { amount: event.target.value })}
                  />
                </Field>
              </div>
            );
          })}
        </div>
        <p className="client-payment-total">
          <strong>Total payment: {money(plan.totalCents)}</strong>
          {plan.problem && plan.allocations.length > 0 && <small>{plan.problem}</small>}
        </p>
        <p className="reminder-help">
          Each invoice&apos;s share counts toward its balance and stays with that invoice. To leave money on account for
          later, record a deposit instead.
        </p>
      </Form>
    </Modal>
  );
}

/** Billing history entries for payments received for several invoices, shown once with their allocations. */
export function ClientPaymentList({ payments }: { payments: ClientPaymentView[] }) {
  if (!payments.length) return null;
  return (
    <div className="payment-list client-payment-history">
      {payments.map((payment) => (
        <div key={payment.id}>
          <span className="square-icon">
            <ReceiptText size={18} />
          </span>
          <div>
            <strong>Payment applied to account balance</strong>
            <small>
              {date(payment.createdAt)} · {depositMethodLabel(payment.method)}
              {payment.reference ? ` · ${payment.reference}` : ''} ·{' '}
              {payment.allocations.map((row) => `#${row.invoiceNumber} ${money(row.amountCents)}`).join(', ')}
            </small>
          </div>
          <strong>{money(payment.amountCents)}</strong>
        </div>
      ))}
    </div>
  );
}
