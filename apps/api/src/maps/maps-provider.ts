import type { LatLng, MapsMode } from './maps-policy';
import { mapsModes } from './maps-policy';

/** What the geocoder found for an address: coordinates (and the provider's place id, which may be kept), or nothing. */
export type GeocodeResult =
  { found: true; latitude: number; longitude: number; placeId: string | null } | { found: false };
/** One origin-to-destination drive; null seconds and metres when no route exists. */
export type DriveLeg = { originIndex: number; destinationIndex: number; seconds: number | null; meters: number | null };

/** Safe failure codes; provider messages, URLs and keys never leave the adapter. */
export type MapsFailure = 'TIMEOUT' | 'RATE_LIMITED' | 'DENIED' | 'INVALID' | 'UNAVAILABLE';
export class MapsProviderError extends Error {
  constructor(readonly code: MapsFailure) {
    super(`Maps provider: ${code}`);
  }
}

/**
 * The maps boundary (docs/architecture/integrations.md). An adapter declares what it can do; callers check before
 * using it. `tiles` means the browser can show the provider's map; `test` marks made-up results that must never pass
 * for real ones.
 */
export interface MapsProvider {
  readonly name: 'google' | 'fake';
  readonly capabilities: { geocode: boolean; driveTimes: boolean; tiles: boolean; test: boolean };
  geocode(query: { address: string; region?: string }): Promise<GeocodeResult>;
  /** Drive time and distance from each origin to each destination, without live traffic. At most 25 × 25. */
  driveTimes(origins: LatLng[], destinations: LatLng[]): Promise<DriveLeg[]>;
}
export const MAX_MATRIX_SIDE = 25;

export type MapsConfig = { mode: MapsMode; serverKey?: string; browserKey?: string; mapId?: string };

/**
 * Deployment configuration (never a company setting): MAPS_MODE off (default), fake (tests and local development
 * only; refused in production) or google, which needs GOOGLE_MAPS_SERVER_KEY (geocoding and drive times, from the API
 * server only) and GOOGLE_MAPS_BROWSER_KEY (the map in the browser; restricted to the site's address in Google Cloud,
 * so it is not a secret). GOOGLE_MAPS_MAP_ID is optional. A wrong setting stops the API at start, naming the variable
 * but never its value.
 */
export function mapsConfig(env: NodeJS.ProcessEnv = process.env): MapsConfig {
  const mode = (env.MAPS_MODE ?? '').trim().toLowerCase() || 'off';
  if (!(mapsModes as readonly string[]).includes(mode)) throw new Error('MAPS_MODE must be off, fake or google');
  if (mode === 'off') return { mode: 'off' };
  if (mode === 'fake') {
    if (env.NODE_ENV === 'production')
      throw new Error('MAPS_MODE=fake is for tests and local development; use off or google in production');
    return { mode: 'fake' };
  }
  const key = (name: string) => {
    const value = (env[name] ?? '').trim();
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(value))
      throw new Error(`${name} is missing or malformed (MAPS_MODE=google needs it)`);
    return value;
  };
  const mapId = (env.GOOGLE_MAPS_MAP_ID ?? '').trim();
  if (mapId && !/^[A-Za-z0-9_-]{1,100}$/.test(mapId)) throw new Error('GOOGLE_MAPS_MAP_ID is malformed');
  return {
    mode: 'google',
    serverKey: key('GOOGLE_MAPS_SERVER_KEY'),
    browserKey: key('GOOGLE_MAPS_BROWSER_KEY'),
    ...(mapId ? { mapId } : {}),
  };
}
