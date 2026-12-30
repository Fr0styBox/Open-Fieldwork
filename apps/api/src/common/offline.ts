import { createHash } from 'node:crypto';
import { z } from 'zod';
import { date } from './validation';

/**
 * Timers and notes can be created offline: a change made without a connection waits on the device and syncs later
 * under the idempotency key the device gave it, with the time it was made there (clientAt). Device clocks may run up
 * to two minutes ahead; a change more than seven days old is not trusted to its device time.
 */
export const OFFLINE_CLOCK_SKEW_MS = 2 * 60_000;
export const OFFLINE_MAX_AGE_MS = 7 * 86_400_000;
export const idempotencyKey = z.string().trim().min(8).max(150);
/** The optional fields a change synced from the device's queue carries. */
export const offlineFields = { idempotencyKey: idempotencyKey.optional(), clientAt: date.optional() };
/** Audit metadata for a change recorded offline. */
export const offlineAudit = (clientAt: string | undefined) => (clientAt ? { recordedOffline: true, clientAt } : {});
export const fingerprintOf = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * The time a note written offline shows. Its device time is kept when it is plausible (clamped to now when the clock
 * runs slightly ahead); otherwise the note shows when it reached the server. A note is never refused for its clock,
 * since that would lose what was written.
 */
export function writtenAt(clientAt: string | undefined, now: Date): Date {
  if (!clientAt) return now;
  const at = new Date(clientAt).getTime();
  if (!Number.isFinite(at) || at > now.getTime() + OFFLINE_CLOCK_SKEW_MS || at < now.getTime() - OFFLINE_MAX_AGE_MS)
    return now;
  return new Date(Math.min(at, now.getTime()));
}
