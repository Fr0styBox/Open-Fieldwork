// UTM tags on a request or online booking link travel with the
// submission. Platform links of the kind some tools add use `source=`; utm_source wins when both are present.
export type LinkTracking = { source?: string; medium?: string; campaign?: string; term?: string; content?: string };
const keys: [keyof LinkTracking, string][] = [
  ['source', 'utm_source'],
  ['medium', 'utm_medium'],
  ['campaign', 'utm_campaign'],
  ['term', 'utm_term'],
  ['content', 'utm_content'],
];

/** The tags of a page address's query (trimmed, at most 200 characters each), or null when it has none. */
export function trackingFromSearch(search: string): LinkTracking | null {
  const params = new URLSearchParams(search);
  const tracking: LinkTracking = {};
  for (const [key, name] of keys) {
    const value = (params.get(name) ?? (key === 'source' ? params.get('source') : null))?.trim().slice(0, 200).trim();
    if (value) tracking[key] = value;
  }
  return Object.keys(tracking).length ? tracking : null;
}
