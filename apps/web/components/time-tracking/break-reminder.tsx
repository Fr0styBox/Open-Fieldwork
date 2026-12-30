'use client';

import { useEffect, useRef, useState } from 'react';
import { BellRing } from 'lucide-react';
import { breakState, breakText, type BreakState } from '@/lib/break-reminder';
import { Button } from '../ui';

type Entry = { id: string; categoryCode?: string | null; breakMinutes?: number | null };

/** The running timer's break state (none for anything but a break with a length). */
export function useBreakState(entry: Entry | null, elapsedSeconds: number): BreakState {
  return breakState(entry, elapsedSeconds);
}

const permission = () =>
  typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported';

/**
 * Once per break, an in-app notice and, when the person has allowed it, a browser notification (through the offline
 * service worker when there is one). Nothing is sent from a server: the reminder needs Open Fieldwork open in a
 * browser tab; device push is not built yet.
 */
export function BreakReminder({ entry, state }: { entry: Entry | null; state: BreakState }) {
  const reminded = useRef<string | null>(null);
  const [notice, setNotice] = useState(''),
    [allowed, setAllowed] = useState(permission);
  useEffect(() => {
    if (!entry || state.kind !== 'left' || !state.remind || reminded.current === entry.id) return;
    reminded.current = entry.id;
    const text = `Your break ends in ${breakText(state).replace(' left', '')}.`;
    setNotice(text);
    if (permission() !== 'granted') return;
    const show = async () => {
      try {
        const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
        if (registration)
          await registration.showNotification('Break reminder', { body: text, tag: `break-${entry.id}` });
        else new Notification('Break reminder', { body: text, tag: `break-${entry.id}` });
      } catch {
        /* the in-app notice is shown either way */
      }
    };
    void show();
  }, [entry, state]);
  useEffect(() => {
    if (state.kind === 'none') setNotice('');
  }, [state.kind]);
  if (state.kind === 'none') return null;
  return (
    <div className="break-reminder">
      {notice && state.kind === 'left' && (
        <p className="break-notice" role="alert">
          <BellRing size={15} />
          {notice}
        </p>
      )}
      {state.kind === 'over' && (
        <p className="break-notice over" role="status">
          <BellRing size={15} />
          Your break is {breakText(state).toLowerCase()}.
        </p>
      )}
      {allowed === 'default' && (
        <Button type="button" variant="ghost" onClick={async () => setAllowed(await Notification.requestPermission())}>
          Also remind me with a browser notification
        </Button>
      )}
    </div>
  );
}
