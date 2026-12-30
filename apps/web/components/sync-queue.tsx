'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { CloudOff, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { date, time } from '@/lib/api';
import { clearFiles, dropFile, keepFile, readFile } from '@/lib/offline-files';
import {
  afterFailure,
  afterSuccess,
  completePath,
  isUpload,
  itemStatus,
  nextItem,
  offlineLabel,
  queueCounts,
  readQueue,
  referencesOf,
  resolveLocal,
  retryable,
  serverIdOf,
  stamped,
  storageKey,
  uploadRetry,
  type SyncItem,
  type SyncKind,
  type TimerDisplay,
} from '@/lib/sync-queue';
import { Button, Modal } from './ui';

/** A change the app can keep on this device while offline. */
export type Change = {
  kind: SyncKind;
  label: string;
  path: string;
  body: Record<string, unknown>;
  localId?: string;
  userId?: string;
  display?: TimerDisplay;
  jobId?: string;
  instanceId?: string;
  preview?: string;
  file?: File;
};
type Sent = { ok: true; data: unknown } | { ok: false; retry: boolean; message: string };
type SyncContextValue = {
  queue: SyncItem[];
  online: boolean;
  offlineSince: number | null;
  /** Sends a change now, or keeps it on this device when there is no connection (or earlier changes still wait). */
  submit: (change: Change) => Promise<{ queued: true } | { queued: false; data: unknown }>;
  retry: (id: string) => void;
  discard: (id: string) => void;
  syncNow: () => void;
  /** The server's id for a record created on this device once it has synced, else the id. */
  resolve: (id: string) => string;
};
const SyncContext = createContext<SyncContextValue | null>(null);
export function useSync() {
  const value = useContext(SyncContext);
  if (!value) throw new Error('useSync needs a SyncProvider');
  return value;
}
const DATA_CACHE = 'open-fieldwork-data-v1';
/** Signed-in data kept for offline use is removed on sign-in and sign-out. */
export async function clearOfflineData() {
  try {
    if (typeof caches !== 'undefined') await caches.delete(DATA_CACHE);
  } catch {}
}
/** Unsynced changes a sign-out would discard. */
export function unsyncedCount(userId: string) {
  try {
    return readQueue(localStorage.getItem(storageKey(userId))).length;
  } catch {
    return 0;
  }
}
export async function discardUnsynced(userId: string) {
  try {
    localStorage.removeItem(storageKey(userId));
    localStorage.removeItem(`${storageKey(userId)}.refs`);
  } catch {}
  await clearFiles();
}

async function send(path: string, body: Record<string, unknown>): Promise<Sent> {
  let response: Response;
  try {
    response = await fetch(`/api/v1/${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, retry: true, message: 'No connection' };
  }
  const text = await response.text();
  let data: unknown = null;
  let json = false;
  try {
    data = text ? JSON.parse(text) : null;
    json = true;
  } catch {}
  if (response.ok) return { ok: true, data };
  const message =
    (data && typeof data === 'object' && 'message' in data ? String((data as { message: unknown }).message) : '') ||
    `The server answered ${response.status}`;
  return { ok: false, retry: retryable(response.status, json), message };
}
/**
 * One change. A file upload asks for an upload address under the change's key, sends the file there and
 * completes it; asking again after an interruption returns the same file, and a finished one is not sent twice.
 */
async function perform(
  kind: SyncKind,
  path: string,
  body: Record<string, unknown>,
  file: Blob | null,
  attempts: number,
): Promise<Sent> {
  if (!isUpload(kind)) return send(path, body);
  const begun = await send(path, body);
  if (!begun.ok) return begun;
  const asked = begun.data as { id: string; status?: string; uploadUrl: string | null };
  if (asked.status !== 'READY') {
    if (!file) return { ok: false, retry: false, message: 'The file is no longer on this device' };
    let put: Response;
    try {
      put = await fetch(asked.uploadUrl!, {
        method: 'PUT',
        headers: { 'Content-Type': String(body.contentType) },
        body: file,
      });
    } catch {
      return { ok: false, retry: true, message: 'No connection' };
    }
    if (!put.ok)
      return {
        ok: false,
        retry: uploadRetry(put.status, attempts),
        message: 'The file storage did not accept the file',
      };
    const done = await send(completePath(kind, asked.id), {});
    if (!done.ok) return done;
  }
  return { ok: true, data: asked };
}

/**
 * Keeps changes made without a connection on this device, in order, and sends them when it returns.
 * Also registers the service worker that lets the app open offline.
 */
export function SyncProvider({
  userId,
  onSynced,
  children,
}: {
  userId: string;
  onSynced: (message: string) => void;
  children: React.ReactNode;
}) {
  const key = storageKey(userId);
  const [queue, setQueueState] = useState<SyncItem[]>([]);
  const [online, setOnline] = useState(true);
  const [offlineSince, setOfflineSince] = useState<number | null>(null);
  const [refs, setRefsState] = useState<Record<string, string>>({});
  const queueRef = useRef<SyncItem[]>([]);
  const refsRef = useRef<Record<string, string>>({});
  const running = useRef(false);
  const setQueue = useCallback(
    (next: SyncItem[]) => {
      queueRef.current = next;
      setQueueState(next);
      try {
        if (next.length) localStorage.setItem(key, JSON.stringify(next));
        else localStorage.removeItem(key);
      } catch {}
    },
    [key],
  );
  // Server ids for records made on this device stay known after the queue empties: an open form may still refer to them.
  const setRefs = useCallback(
    (next: Record<string, string>) => {
      refsRef.current = next;
      setRefsState(next);
      try {
        localStorage.setItem(`${key}.refs`, JSON.stringify(next));
      } catch {}
    },
    [key],
  );
  const goOffline = useCallback(() => {
    setOnline(false);
    setOfflineSince((since) => since ?? Date.now());
  }, []);
  const goOnline = useCallback(() => {
    setOnline(true);
    setOfflineSince(null);
  }, []);

  const drain = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    let synced = 0;
    try {
      for (;;) {
        const item = nextItem(queueRef.current);
        if (!item) break;
        setQueue(queueRef.current.map((row) => (row.id === item.id ? { ...row, state: 'syncing' as const } : row)));
        const resolved = resolveLocal(item, refsRef.current);
        const file = isUpload(item.kind) ? await readFile(item.id) : null;
        const result = await perform(item.kind, resolved.path, resolved.body, file, item.attempts);
        if (result.ok) {
          const next = afterSuccess(queueRef.current, refsRef.current, item, serverIdOf(item.kind, result.data));
          if (next.refs !== refsRef.current) setRefs(next.refs);
          setQueue(next.queue);
          synced++;
          goOnline();
          if (item.file) await dropFile(item.id);
        } else {
          setQueue(afterFailure(queueRef.current, item, result));
          if (result.retry) {
            goOffline();
            break;
          }
          goOnline();
        }
      }
    } finally {
      running.current = false;
      if (synced) onSynced(synced === 1 ? '1 change synced.' : `${synced} changes synced.`);
    }
  }, [goOffline, goOnline, onSynced, setQueue, setRefs]);
  // One tab syncs a person's queue at a time (the browser's tabs share it and follow it through storage events); where
  // locks are unavailable, idempotency keys keep a second sender harmless.
  const syncNow = useCallback(async () => {
    if (running.current) return;
    if (typeof navigator !== 'undefined' && navigator.locks) {
      await navigator.locks.request(`${key}.sync`, { ifAvailable: true }, async (lock) => {
        if (lock) await drain();
      });
      return;
    }
    await drain();
  }, [drain, key]);

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(`${key}.refs`) || '{}') as Record<string, string>;
      refsRef.current = stored;
      setRefsState(stored);
    } catch {
      refsRef.current = {};
    }
    let stored: SyncItem[] = [];
    try {
      stored = readQueue(localStorage.getItem(key));
    } catch {}
    queueRef.current = stored;
    setQueueState(stored);
    if (typeof navigator !== 'undefined' && !navigator.onLine) goOffline();
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator)
      navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    const onOnline = () => {
      goOnline();
      void syncNow();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === key) {
        const next = readQueue(event.newValue);
        queueRef.current = next;
        setQueueState(next);
      }
      if (event.key === `${key}.refs`) {
        try {
          const next = JSON.parse(event.newValue || '{}') as Record<string, string>;
          refsRef.current = next;
          setRefsState(next);
        } catch {}
      }
    };
    // The service worker says when it answered from its cache because the network failed, and when it got through again.
    const onWorker = (event: MessageEvent) => {
      const data = event.data as { type?: string; state?: string } | null;
      if (data?.type !== 'open-fieldwork-connectivity') return;
      if (data.state === 'offline') goOffline();
      else {
        goOnline();
        void syncNow();
      }
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', goOffline);
    window.addEventListener('storage', onStorage);
    navigator.serviceWorker?.addEventListener('message', onWorker);
    // A page opened from the cache cannot tell it is offline until something reaches for the server.
    fetch('/api/v1/health', { cache: 'no-store' })
      .then((response) => {
        if (response.ok) void syncNow();
      })
      .catch(goOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('storage', onStorage);
      navigator.serviceWorker?.removeEventListener('message', onWorker);
    };
  }, [goOffline, goOnline, key, syncNow]);

  // While changes wait or the connection is down, check every 15 seconds: the device can be "online" with no server.
  const waiting = queueCounts(queue).waiting;
  useEffect(() => {
    if (!waiting && online) return;
    const timer = setInterval(async () => {
      if (waiting) {
        void syncNow();
        return;
      }
      try {
        const response = await fetch('/api/v1/health', { cache: 'no-store' });
        if (response.ok) goOnline();
      } catch {
        goOffline();
      }
    }, 15_000);
    return () => clearInterval(timer);
  }, [goOffline, goOnline, online, syncNow, waiting]);

  const submit = useCallback(
    async (change: Change) => {
      const resolved = resolveLocal(change, refsRef.current);
      // One key for the change, whether it is sent now or kept: a send that reached the server before the connection dropped
      // is then not applied twice when the kept change syncs (an interrupted upload continues with the same file).
      const id = typeof resolved.body.idempotencyKey === 'string' ? resolved.body.idempotencyKey : crypto.randomUUID();
      const keep = async () => {
        const createdAt = new Date().toISOString();
        // A file waits in this device's file store; if the browser cannot keep it, the change is not kept either.
        if (change.file) {
          try {
            await keepFile(id, change.file);
          } catch {
            throw new Error('This device cannot keep the file until you are back online. Try again with a connection.');
          }
        }
        // A change kept offline syncs later under its own idempotency key; timers, notes and checklist answers also carry the
        // time they were made.
        const item: SyncItem = {
          id,
          kind: change.kind,
          label: change.label,
          path: resolved.path,
          body: { ...resolved.body, idempotencyKey: id, ...(stamped(change.kind) ? { clientAt: createdAt } : {}) },
          createdAt,
          state: 'pending',
          attempts: 0,
          localId: change.localId,
          userId: change.userId,
          display: change.display,
          jobId: change.jobId,
          instanceId: change.instanceId,
          preview: change.preview,
          file: change.file ? { name: change.file.name, type: change.file.type, size: change.file.size } : undefined,
        };
        setQueue([...queueRef.current, item]);
        return { queued: true as const };
      };
      // A change that refers to something still waiting on this device (an image in a checklist's answers) waits behind it.
      if (!online || queueCounts(queueRef.current).waiting || referencesOf(resolved).length) return keep();
      const result = await perform(
        change.kind,
        resolved.path,
        { ...resolved.body, idempotencyKey: id },
        change.file ?? null,
        0,
      );
      if (result.ok) {
        goOnline();
        return { queued: false as const, data: result.data };
      }
      if (result.retry) {
        goOffline();
        return keep();
      }
      throw new Error(result.message);
    },
    [goOffline, goOnline, online, setQueue],
  );

  const retry = useCallback(
    (id: string) => {
      setQueue(
        queueRef.current.map((row) =>
          row.id === id ? { ...row, state: 'pending' as const, attempts: 0, error: undefined } : row,
        ),
      );
      void syncNow();
    },
    [setQueue, syncNow],
  );
  const discard = useCallback(
    (id: string) => {
      const item = queueRef.current.find((row) => row.id === id);
      setQueue(queueRef.current.filter((row) => row.id !== id));
      if (item?.file) void dropFile(id);
    },
    [setQueue],
  );
  const resolve = useCallback((id: string) => refs[id] ?? id, [refs]);
  const value = useMemo(
    () => ({ queue, online, offlineSince, submit, retry, discard, syncNow: () => void syncNow(), resolve }),
    [queue, online, offlineSince, submit, retry, discard, syncNow, resolve],
  );
  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

/** The header's connection label: connected, or offline while changes wait on this device. */
export function ConnectionLabel() {
  const { online } = useSync();
  return (
    <span className={`secure-label${online ? '' : ' offline'}`}>
      <span />
      {online ? 'Workspace connected' : 'Offline'}
    </span>
  );
}

/** A banner while offline (how long, and what waits), while syncing, or when changes could not sync. */
export function SyncBanner() {
  const { queue, online, offlineSince } = useSync();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (online) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [online]);
  const { waiting, failed } = queueCounts(queue);
  if (online && !waiting && !failed) return open ? <SyncQueueDialog onClose={() => setOpen(false)} /> : null;
  const changes = (count: number) => `${count} ${count === 1 ? 'change' : 'changes'}`;
  const text = !online
    ? `${offlineLabel(offlineSince ?? now, now)}${waiting ? ` · ${changes(waiting)} waiting to sync` : ''}`
    : waiting
      ? `Syncing ${changes(waiting)}…`
      : `${changes(failed)} could not sync`;
  return (
    <>
      <button
        type="button"
        className={`sync-banner ${!online ? 'offline' : failed && !waiting ? 'failed' : 'syncing'}`}
        onClick={() => setOpen(true)}
        aria-live="polite"
      >
        {online ? <RefreshCw size={14} /> : <CloudOff size={14} />}
        <span>{text}</span>
        {failed > 0 && waiting > 0 && <span> · {changes(failed)} could not sync</span>}
        <span className="sync-banner-action">View sync queue</span>
      </button>
      {open && <SyncQueueDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function SyncQueueDialog({ onClose }: { onClose: () => void }) {
  const { queue, online, retry, discard, syncNow } = useSync();
  const [confirming, setConfirming] = useState<string | null>(null);
  return (
    <Modal
      title="Sync queue"
      subtitle="Changes saved on this device. Others see them once they sync. Signing out discards changes that have not synced."
      onClose={onClose}
    >
      {queue.length ? (
        <ul className="settings-list sync-list">
          {queue.map((item) => (
            <li key={item.id} className={item.state}>
              <div>
                <strong>{item.label}</strong>
                <small className="muted">
                  Saved {date(item.createdAt)} at {time(item.createdAt)} · {itemStatus(item, online)}
                </small>
              </div>
              <div className="action-group">
                {item.state === 'failed' && (
                  <Button variant="ghost" onClick={() => retry(item.id)}>
                    <RotateCcw size={14} />
                    Try again
                  </Button>
                )}
                {item.state !== 'syncing' &&
                  (confirming === item.id ? (
                    <Button
                      variant="danger"
                      onClick={() => {
                        discard(item.id);
                        setConfirming(null);
                      }}
                    >
                      Discard change
                    </Button>
                  ) : (
                    <Button variant="ghost" aria-label={`Discard ${item.label}`} onClick={() => setConfirming(item.id)}>
                      <Trash2 size={14} />
                    </Button>
                  ))}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Everything is synced.</p>
      )}
      <footer className="form-footer">
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
        {queue.some((item) => item.state === 'pending') && (
          <Button onClick={syncNow}>
            <RefreshCw size={14} />
            Sync now
          </Button>
        )}
      </footer>
    </Modal>
  );
}
