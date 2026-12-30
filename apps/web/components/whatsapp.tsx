'use client';
import { useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { save, type User } from '@/lib/api';
import { canWhatsapp, openedNotice, type WhatsappKind, type WhatsappMessage } from '@/lib/whatsapp';
import { Button, ErrorMessage, Modal } from './ui';

/**
 * Opens WhatsApp with a message for this record. The API prepares the client's number and
 * the message; WhatsApp opens in a new tab, where the staff member reviews it and presses Send. A missing or unusable
 * number is explained instead. Open Fieldwork records only that WhatsApp was opened.
 */
export function WhatsappButton({
  user,
  kind,
  id,
  notify,
  label = 'WhatsApp',
}: {
  user: User;
  kind: WhatsappKind;
  id: string;
  notify: (message: string) => void;
  label?: string;
}) {
  const [busy, setBusy] = useState(false),
    [problem, setProblem] = useState('');
  if (!canWhatsapp(user, kind)) return null;
  async function open() {
    // The tab opens before the request so the browser does not treat it as a pop-up; it is pointed at WhatsApp afterwards.
    const tab = window.open('', '_blank');
    setBusy(true);
    try {
      const message = await save<WhatsappMessage>('whatsapp/messages', { kind, id });
      if (tab) {
        tab.opener = null;
        tab.location.href = message.url;
      } else window.open(message.url, '_blank', 'noopener,noreferrer');
      notify(openedNotice(message.phone));
    } catch (failure) {
      tab?.close();
      setProblem(failure instanceof Error ? failure.message : 'WhatsApp could not be opened.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button type="button" variant="ghost" busy={busy} onClick={() => void open()}>
        <MessageCircle size={15} />
        {label}
      </Button>
      {problem && (
        <Modal title="WhatsApp" subtitle="The message was not opened." onClose={() => setProblem('')}>
          <ErrorMessage message={problem} />
          <footer className="form-footer">
            <Button type="button" onClick={() => setProblem('')}>
              Close
            </Button>
          </footer>
        </Modal>
      )}
    </>
  );
}
