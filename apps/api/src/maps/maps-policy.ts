/**
 * Maps and geocoding (docs/features/maps.md): provider-neutral rules. Business code works with
 * these types and never with a provider's request or response shape.
 */
export type LatLng = { latitude: number; longitude: number };
export type MapsMode = 'off' | 'fake' | 'google';
export const mapsModes = ['off', 'fake', 'google'] as const;

/**
 * Coordinates the maps provider returned are kept at most 30 days and then deleted (Google Maps Platform service
 * terms: latitude and longitude from the Geocoding API may be cached temporarily for up to 30 consecutive calendar
 * days). A pin placed by hand is the company's own and is kept. A lookup that found nothing is retried after the same
 * time.
 */
export const GEOCODE_RETENTION_DAYS = 30;
export const locationSources = ['MANUAL', 'GEOCODED', 'NOT_FOUND'] as const;
export type LocationSource = (typeof locationSources)[number];

export function validLatLng(value: Partial<LatLng> | null | undefined): value is LatLng {
  return (
    !!value &&
    Number.isFinite(value.latitude) &&
    Number.isFinite(value.longitude) &&
    Math.abs(value.latitude!) <= 90 &&
    Math.abs(value.longitude!) <= 180
  );
}

/** When a provider result stops being usable: 30 days after it was stored. */
export function geocodeExpiry(now: Date) {
  return new Date(now.getTime() - GEOCODE_RETENTION_DAYS * 24 * 60 * 60_000);
}

/** The address sent to the geocoder: the street, city and postal code, each trimmed; null when there is nothing to look up. */
export function addressQuery(property: { address: string; city?: string | null; postalCode?: string | null }) {
  const parts = [property.address, property.city, property.postalCode]
    .map((part) => (part ?? '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const text = parts.join(', ');
  return text.length >= 3 ? text.slice(0, 500) : null;
}

/**
 * The region hint for the geocoder, from the company's country (ISO 3166-1 alpha-2). Google takes a ccTLD, which is
 * the country code except for the United Kingdom ("uk").
 */
export function regionHint(country: string | null | undefined) {
  if (!country || !/^[A-Z]{2}$/.test(country)) return undefined;
  return country === 'GB' ? 'uk' : country.toLowerCase();
}

/** Straight-line distance in metres (haversine, mean Earth radius). */
export function haversineMeters(a: LatLng, b: LatLng) {
  const rad = Math.PI / 180,
    earth = 6_371_008.8;
  const dLat = (b.latitude - a.latitude) * rad,
    dLng = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * earth * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Coordinates rounded to six decimals (about 11 cm), the precision Open Fieldwork stores and shows. */
export function roundLatLng(value: LatLng): LatLng {
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  return { latitude: round(value.latitude), longitude: round(value.longitude) };
}
