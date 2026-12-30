/**
 * In-memory rate limits (sign-in, two-step codes, password resets, Client Hub sign-in links, public request forms)
 * keep one entry per key. This keeps such a map bounded without forgetting limits that are still running: when it
 * grows past `max`, expired entries are removed first, then the least recently updated ones. (Clearing the whole map
 * instead would let a burst of new keys reset everyone's limits.) Limits are per API process.
 */
export const LIMITER_MAX_KEYS = 100_000;

/** Records `value` under `key` as the most recently updated entry, then trims the map. */
export function setBounded<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  expired: (value: V) => boolean,
  max = LIMITER_MAX_KEYS,
) {
  map.delete(key);
  map.set(key, value);
  if (map.size <= max) return;
  for (const [entryKey, entryValue] of map) if (expired(entryValue)) map.delete(entryKey);
  for (const entryKey of map.keys()) {
    if (map.size <= max) break;
    map.delete(entryKey);
  }
}
