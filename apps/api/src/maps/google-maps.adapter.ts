import type { LatLng } from './maps-policy';
import { validLatLng } from './maps-policy';
import {
  MAX_MATRIX_SIDE,
  MapsProviderError,
  type DriveLeg,
  type GeocodeResult,
  type MapsFailure,
  type MapsProvider,
} from './maps-provider';

type Fetch = typeof fetch;
const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';
const MATRIX_URL = 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix';
const MATRIX_FIELDS = 'originIndex,destinationIndex,duration,distanceMeters,status,condition';

/**
 * Google Maps Platform: the Geocoding API for addresses and the Routes API's computeRouteMatrix for drive times,
 * called from the API server with the server key only. The key travels as the Geocoding API's `key` parameter and the
 * Routes API's `X-Goog-Api-Key` header; it is never logged, stored or returned, and failures are reduced to safe
 * codes. Every call has a timeout and is not retried here (the geocoding sweep tries again later). Drive times ask
 * for no live traffic, the simplest routing. Tested against recorded response shapes only, not against the live
 * Google service, which needs a billing account.
 */
export class GoogleMapsAdapter implements MapsProvider {
  readonly name = 'google' as const;
  readonly capabilities = { geocode: true, driveTimes: true, tiles: true, test: false };
  constructor(
    private readonly serverKey: string,
    private readonly fetcher: Fetch = fetch,
    private readonly timeoutMs = 8000,
  ) {}

  async geocode(query: { address: string; region?: string }): Promise<GeocodeResult> {
    const url = new URL(GEOCODE_URL);
    url.searchParams.set('address', query.address);
    if (query.region) url.searchParams.set('region', query.region);
    url.searchParams.set('key', this.serverKey);
    const body = await this.call(url.toString(), { method: 'GET' });
    const status = typeof body?.status === 'string' ? body.status : '';
    if (status === 'ZERO_RESULTS') return { found: false };
    if (status !== 'OK') throw new MapsProviderError(geocodeFailure(status));
    const first = Array.isArray(body.results) ? body.results[0] : undefined;
    const location = {
      latitude: Number(first?.geometry?.location?.lat),
      longitude: Number(first?.geometry?.location?.lng),
    };
    if (!validLatLng(location)) throw new MapsProviderError('UNAVAILABLE');
    const placeId = typeof first.place_id === 'string' && first.place_id.length <= 512 ? first.place_id : null;
    return { found: true, ...location, placeId };
  }

  async driveTimes(origins: LatLng[], destinations: LatLng[]): Promise<DriveLeg[]> {
    if (!origins.length || !destinations.length) return [];
    if (origins.length > MAX_MATRIX_SIDE || destinations.length > MAX_MATRIX_SIDE)
      throw new MapsProviderError('INVALID');
    const waypoint = (point: LatLng) => ({
      waypoint: { location: { latLng: { latitude: point.latitude, longitude: point.longitude } } },
    });
    const body = await this.call(MATRIX_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': this.serverKey,
        'X-Goog-FieldMask': MATRIX_FIELDS,
      },
      body: JSON.stringify({
        origins: origins.map(waypoint),
        destinations: destinations.map(waypoint),
        travelMode: 'DRIVE',
        routingPreference: 'TRAFFIC_UNAWARE',
      }),
    });
    if (!Array.isArray(body)) throw new MapsProviderError('UNAVAILABLE');
    const legs: DriveLeg[] = [];
    for (const element of body) {
      const originIndex = Number(element?.originIndex ?? 0),
        destinationIndex = Number(element?.destinationIndex ?? 0);
      if (
        !Number.isInteger(originIndex) ||
        !Number.isInteger(destinationIndex) ||
        originIndex < 0 ||
        destinationIndex < 0 ||
        originIndex >= origins.length ||
        destinationIndex >= destinations.length
      )
        continue;
      // A failed element carries a google.rpc.Status with a non-zero code; no route is ROUTE_NOT_FOUND.
      const failed =
        (element?.status && Number(element.status.code ?? 0) !== 0) || element?.condition !== 'ROUTE_EXISTS';
      const seconds =
        typeof element?.duration === 'string' && /^\d+(\.\d+)?s$/.test(element.duration)
          ? Math.round(parseFloat(element.duration))
          : null;
      const meters = Number.isFinite(Number(element?.distanceMeters))
        ? Math.round(Number(element.distanceMeters))
        : null;
      legs.push({
        originIndex,
        destinationIndex,
        seconds: failed ? null : (seconds ?? 0),
        meters: failed ? null : (meters ?? 0),
      });
    }
    return legs;
  }

  private async call(url: string, init: RequestInit) {
    let response: Response;
    try {
      response = await this.fetcher(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (error) {
      throw new MapsProviderError((error as Error)?.name === 'TimeoutError' ? 'TIMEOUT' : 'UNAVAILABLE');
    }
    if (response.status === 429) throw new MapsProviderError('RATE_LIMITED');
    if (response.status === 401 || response.status === 403) throw new MapsProviderError('DENIED');
    if (response.status === 400) throw new MapsProviderError('INVALID');
    if (!response.ok) throw new MapsProviderError('UNAVAILABLE');
    try {
      return await response.json();
    } catch {
      throw new MapsProviderError('UNAVAILABLE');
    }
  }
}

function geocodeFailure(status: string): MapsFailure {
  if (status === 'OVER_QUERY_LIMIT' || status === 'OVER_DAILY_LIMIT') return 'RATE_LIMITED';
  if (status === 'REQUEST_DENIED') return 'DENIED';
  if (status === 'INVALID_REQUEST') return 'INVALID';
  return 'UNAVAILABLE';
}
