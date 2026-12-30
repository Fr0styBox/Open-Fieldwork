// A confirmation outlives the page change that often follows it: the catch-all route remounts the workspace when the
// path changes (for example after "Create similar" opens the new record), so the latest notice is kept in session
// storage for its lifetime. Pure helpers.
export const toastKey = 'open-fieldwork:toast';
export const toastLifetimeMs = 4500;

export const toastRecord = (message: string, now: number) => JSON.stringify({ message, at: now });

/** The stored notice if it is still within its lifetime, otherwise null (also for missing or malformed values). */
export function storedToast(raw: string | null, now: number): string | null {
  try {
    const value = JSON.parse(raw ?? 'null') as { message?: unknown; at?: unknown } | null;
    if (!value || typeof value.message !== 'string' || typeof value.at !== 'number') return null;
    const age = now - value.at;
    return age >= 0 && age < toastLifetimeMs ? value.message : null;
  } catch {
    return null;
  }
}
