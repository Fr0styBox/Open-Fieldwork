'use client';
import { save, type Work } from '@/lib/api';
import { Form, Modal } from './ui';

/**
 * Deleting a draft invoice that was never sent. The API refuses a draft that holds a deposit, payment, delivery,
 * email or files on its notes (shown here as the refusal), and a sent invoice is voided instead.
 */
export function DeleteDraftInvoiceDialog({
  invoice,
  onClose,
  onDeleted,
}: {
  invoice: Work;
  onClose: () => void;
  onDeleted: (message: string) => void;
}) {
  return (
    <Modal title="Delete draft invoice" subtitle={`#${invoice.number}`} onClose={onClose}>
      <p className="confirm-copy">
        This draft was never sent, so it is removed. Any jobs, visits or billing periods it covered become available to
        invoice again, invoicing reminders it resolved reopen, and its notes and custom fields go with it. The delete
        log keeps a record, and the invoice number is not used again.
      </p>
      <p className="confirm-copy muted">
        A draft with a deposit, a payment or files on its notes cannot be deleted; void it instead.
      </p>
      <Form
        submitLabel="Delete draft"
        onCancel={onClose}
        onSubmit={async () => {
          await save(`invoices/${invoice.id}`, {}, 'DELETE');
          onDeleted(`Draft invoice #${invoice.number} deleted.`);
        }}
      >
        {null}
      </Form>
    </Modal>
  );
}
