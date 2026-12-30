'use client';

import { Paperclip } from 'lucide-react';
import { date, time } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { communicationTitle, type Communication } from '@/lib/client-communications';
import { fileSize } from '@/lib/email-attachments';
import { ErrorMessage, Loading, Modal } from './ui';

type SentEmail = {
  subject: string;
  body: string;
  sentAt: string;
  recipients: string[];
  copies: string[];
  attachments: { fileName: string; contentType: string; size: number }[];
};

/**
 * One of a client's emails as it was sent (GET /clients/:id/communications/:eventId):
 * who it went to, the subject, the message with link codes removed and the file names. Emails sent before copies were
 * kept say so.
 */
export function SentEmailDialog({
  clientId,
  eventId,
  onClose,
}: {
  clientId: string;
  eventId: string;
  onClose: () => void;
}) {
  const resource = useResource<Communication & { email: SentEmail | null }>(
    `clients/${encodeURIComponent(clientId)}/communications/${encodeURIComponent(eventId)}`,
  );
  const item = resource.data,
    email = item?.email;
  return (
    <Modal
      title={email?.subject ?? (item ? communicationTitle(item) : 'Email')}
      subtitle={email ? `Sent ${date(email.sentAt)} · ${time(email.sentAt)}` : undefined}
      onClose={onClose}
      wide
    >
      {resource.loading && !item ? (
        <Loading />
      ) : resource.error || !item ? (
        <ErrorMessage message={resource.error || 'The email could not load.'} retry={resource.reload} />
      ) : !email ? (
        <p className="muted sent-email-missing">
          No copy of this email is kept: it was{' '}
          {['DELIVERED_LOCAL', 'DELIVERED'].includes(item.status) ? 'sent without a stored copy' : 'not sent yet'}.
        </p>
      ) : (
        <div className="sent-email">
          <dl className="sent-email-heads">
            <dt>To</dt>
            <dd>{email.recipients.join(', ')}</dd>
            {!!email.copies.length && (
              <>
                <dt>Blind copy</dt>
                <dd>{email.copies.join(', ')}</dd>
              </>
            )}
            {item.reference.kind !== 'CLIENT' && (
              <>
                <dt>For</dt>
                <dd>{communicationTitle(item)}</dd>
              </>
            )}
          </dl>
          <pre className="sent-email-body">{email.body}</pre>
          {!!email.attachments.length && (
            <ul className="sent-email-files" aria-label="Attachments">
              {email.attachments.map((file, index) => (
                <li key={`${file.fileName}:${index}`}>
                  <Paperclip size={13} />
                  {file.fileName}
                  <small>{fileSize(file.size)}</small>
                </li>
              ))}
            </ul>
          )}
          <p className="muted sent-email-note">
            As it was sent, except that the codes in links to the client hub or a survey are removed, so those links
            stay the client&apos;s.
          </p>
        </div>
      )}
    </Modal>
  );
}
