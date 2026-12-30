/**
 * Maps on screens (docs/features/maps.md). The API says whether maps are set up: off (no map; pins can still be
 * placed by entering coordinates), fake (made-up test locations on a plain plot, never a real map) or google.
 */
export type MapsConfig = {
  mode: 'off' | 'fake' | 'google';
  configured: boolean;
  test: boolean;
  tiles: boolean;
  driveTimes: boolean;
  browserKey: string | null;
  mapId: string | null;
  retentionDays: number;
};
export type LocationSource = 'MANUAL' | 'GEOCODED' | 'NOT_FOUND';
export type Located = {
  latitude?: number | null;
  longitude?: number | null;
  locationSource?: LocationSource | string | null;
  locatedAt?: string | null;
  locationPlaceId?: string | null;
};
export type Place = Located & { address?: string | null; city?: string | null; postalCode?: string | null };
export type LatLng = { latitude: number; longitude: number };

export const hasPin = (place: Located | null | undefined): place is Located & LatLng =>
  !!place &&
  typeof place.latitude === 'number' &&
  typeof place.longitude === 'number' &&
  (place.locationSource === 'MANUAL' || place.locationSource === 'GEOCODED');

const addressText = (place: Place) =>
  [place.address, place.city, place.postalCode]
    .map((part) => (part ?? '').trim())
    .filter(Boolean)
    .join(', ');
const where = (place: Place) => (hasPin(place) ? `${place.latitude},${place.longitude}` : addressText(place));

/**
 * Google Maps URLs (no key, no billing): open the place, or directions to it, in Google Maps on the device. Like the
 * WhatsApp button, the person chooses to open it; Open Fieldwork sends nothing itself. Null when there is nothing to
 * show.
 */
export function mapsLinks(place: Place) {
  const target = where(place);
  if (!target) return null;
  return {
    open: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(target)}`,
    directions: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(target)}`,
  };
}

export const formatLatLng = (point: LatLng) => `${point.latitude.toFixed(6)}, ${point.longitude.toFixed(6)}`;

/** A pin the test provider made up (its place ids start with "fake:"), whatever maps are set to now. */
export const testLocation = (place: Located) =>
  place.locationSource === 'GEOCODED' && !!place.locationPlaceId?.startsWith('fake:');

/** Where the pin came from, in words. A found pin is labelled by the provider that found it, not by today's set-up. */
export function locationStatus(place: Located, config: Pick<MapsConfig, 'mode' | 'test' | 'retentionDays'> | null) {
  if (place.locationSource === 'MANUAL' && hasPin(place)) return 'Placed by hand';
  if (place.locationSource === 'GEOCODED' && hasPin(place)) {
    const found = testLocation(place)
      ? 'A test location from the address (made up, not a real place)'
      : 'Found from the address with Google Maps';
    return `${found}; looked up again after ${config?.retentionDays ?? 30} days`;
  }
  if (place.locationSource === 'NOT_FOUND')
    return 'The address was not found on the map. Check it, or place the pin by entering its coordinates.';
  if (!config || config.mode === 'off')
    return 'No pin yet. Maps are not set up for this Open Fieldwork installation, so the pin can only be placed by entering its coordinates.';
  return 'No pin yet. It is looked up from the address shortly, or you can find it now.';
}

/**
 * Reads coordinates typed in one box ("25.2048, 55.2708") or two. Returns the point, or what is wrong with it.
 */
export function parseLatLng(
  latitudeText: string,
  longitudeText?: string,
): { ok: true; point: LatLng } | { ok: false; problem: string } {
  let lat = latitudeText.trim(),
    lng = (longitudeText ?? '').trim();
  if (!lng && /[,\s]/.test(lat)) [lat, lng] = lat.split(/\s*,\s*|\s+/, 2);
  const number = (text: string) => (/^[-+]?\d{1,3}(\.\d+)?$/.test(text) ? Number(text) : Number.NaN);
  const latitude = number(lat ?? ''),
    longitude = number(lng ?? '');
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude))
    return {
      ok: false,
      problem: 'Enter the latitude and longitude as decimal degrees, for example 25.2048 and 55.2708.',
    };
  if (Math.abs(latitude) > 90) return { ok: false, problem: 'The latitude must be between -90 and 90.' };
  if (Math.abs(longitude) > 180) return { ok: false, problem: 'The longitude must be between -180 and 180.' };
  const round = (value: number) => Math.round(value * 1e6) / 1e6;
  return { ok: true, point: { latitude: round(latitude), longitude: round(longitude) } };
}

/**
 * Positions for the test plot: points fitted into a width × height box with a margin, north up, keeping the scale of
 * both axes (longitude shrunk by the cosine of the middle latitude). One point sits in the middle.
 */
export function plotPositions(points: LatLng[], width: number, height: number, margin = 24) {
  if (!points.length) return [];
  const lats = points.map((point) => point.latitude),
    lngs = points.map((point) => point.longitude);
  const midLat = (Math.min(...lats) + Math.max(...lats)) / 2,
    shrink = Math.cos((midLat * Math.PI) / 180) || 1;
  const xs = lngs.map((lng) => lng * shrink),
    ys = lats;
  const spanX = Math.max(...xs) - Math.min(...xs),
    spanY = Math.max(...ys) - Math.min(...ys);
  // An axis with no spread (points in a line) does not limit the scale.
  const limits = [spanX ? (width - 2 * margin) / spanX : Infinity, spanY ? (height - 2 * margin) / spanY : Infinity];
  const scale = Number.isFinite(Math.min(...limits)) ? Math.min(...limits) : 1;
  const offsetX = (width - (spanX || 0) * scale) / 2,
    offsetY = (height - (spanY || 0) * scale) / 2;
  return points.map((_, index) => ({
    x: Math.round((spanX ? (xs[index] - Math.min(...xs)) * scale + offsetX : width / 2) * 10) / 10,
    y: Math.round((spanY ? (Math.max(...ys) - ys[index]) * scale + offsetY : height / 2) * 10) / 10,
  }));
}
