'use client';

import { useState } from 'react';
import { BellOff, BellRing } from 'lucide-react';
import { date, money, save, time, type Work } from '@/lib/api';
import { closureLine, reasonProblem, showFollowUp, type CollectionFollowUp } from '@/lib/collection-follow-up';
import { Button, ErrorMessage, Modal, SectionTitle } from '../ui';

/**
 * The invoice's collection follow-up. Closing it is administrative: the balance stays
 * outstanding everywhere and payments can still be recorded; automatic payment reminders stop until it is reopened.
 */
export function CollectionFollowUpCard({
  invoice,
  canEdit,
  notify,
}: {
  invoice: Work;
  canEdit: boolean;
  notify: (message: string) => void;
}) {
  const record = invoice as Work & { collectionFollowUp?: CollectionFollowUp; totalCents?: number; paidCents?: number };
  const followUp = record.collectionFollowUp;
  const [dialog, setDialog] = useState<'close' | 'reopen' | null>(null);
  const [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  if (!followUp || !showFollowUp(followUp)) return null;
  const when = (iso: string) => `${date(iso)} ${time(iso)}`;
  const balance = Math.max(0, (record.totalCents ?? 0) - (record.paidCents ?? 0));
  const past = followUp.history.filter((row) => row.reopenedAt);
  const open = (next: 'close' | 'reopen') => {
    setReason('');
    setError('');
    setDialog(next);
  };
  async function submit() {
    const problem = reasonProblem(reason, dialog === 'close');
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await save(
        `invoices/${invoice.id}/collection-follow-up/${dialog}`,
        reason.trim() ? { reason: reason.trim() } : {},
      );
      setDialog(null);
      notify(
        dialog === 'close'
          ? 'Collection follow-up closed. The balance stays outstanding.'
          : 'Collection follow-up reopened.',
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card collection-follow-up">
      <SectionTitle
        title="Collection follow-up"
        description="Automatic payment reminders for this invoice while it has a balance."
        action={
          followUp.closed ? (
            <span className="badge gray">
              <span />
              Follow-up closed
            </span>
          ) : undefined
        }
      />
      {followUp.closed && followUp.current ? (
        <div className="follow-up-closed" role="status">
          <p>
            <BellOff size={15} /> {closureLine(followUp.current, when)}
          </p>
          {followUp.collectible ? (
            <p className="muted">
              The balance{balance ? ` of ${money(balance)}` : ''} stays outstanding in reports, statements and the
              client&apos;s account. Automatic payment reminders are stopped; payments can still be recorded. Nothing
              was written off.
            </p>
          ) : (
            <p className="muted">
              Nothing is left to collect on this invoice now. If a balance returns, automatic payment reminders stay
              stopped until you reopen follow-up.
            </p>
          )}
          {canEdit && followUp.capabilities.canReopen && (
            <Button type="button" variant="secondary" onClick={() => open('reopen')}>
              <BellRing size={15} />
              Reopen follow-up
            </Button>
          )}
        </div>
      ) : followUp.capabilities.canClose ? (
        <div>
          <p className="muted">
            Close follow-up when you stop chasing this invoice for now, for example during a dispute or an agreed
            payment plan. It is not a payment, a write-off or a void.
          </p>
          {canEdit && (
            <Button type="button" variant="secondary" onClick={() => open('close')}>
              <BellOff size={15} />
              Close collection follow-up
            </Button>
          )}
        </div>
      ) : null}
      {!!past.length && (
        <details className="follow-up-history">
          <summary>Earlier closures ({past.length})</summary>
          <ul>
            {past.map((row) => (
              <li key={row.id}>{closureLine(row, when)}</li>
            ))}
          </ul>
        </details>
      )}
      {dialog && (
        <Modal
          title={dialog === 'close' ? 'Close collection follow-up?' : 'Reopen collection follow-up?'}
          subtitle={
            dialog === 'close'
              ? 'The invoice stays as it is: same status, same balance, still in receivables and reports. Automatic payment reminders stop until you reopen follow-up. Payments can still be recorded.'
              : 'Automatic payment reminders resume for their future dates; reminders whose time passed while follow-up was closed are not sent.'
          }
          onClose={() => setDialog(null)}
        >
          <label className="field">
            <span>{dialog === 'close' ? 'Reason' : 'Reason (optional)'}</span>
            <textarea
              value={reason}
              maxLength={500}
              rows={3}
              onChange={(event) => setReason(event.target.value)}
              placeholder={dialog === 'close' ? 'For example: client disputes the visit; handled by phone' : ''}
            />
          </label>
          {error && <ErrorMessage message={error} />}
          <div className="form-footer">
            <Button type="button" variant="secondary" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button type="button" busy={busy} onClick={() => void submit()}>
              {dialog === 'close' ? 'Close follow-up' : 'Reopen follow-up'}
            </Button>
          </div>
        </Modal>
      )}
    </section>
  );
}
