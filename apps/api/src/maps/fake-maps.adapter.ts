import { createHash } from 'node:crypto';
import { haversineMeters, roundLatLng, type LatLng } from './maps-policy';
import {
  MAX_MATRIX_SIDE,
  MapsProviderError,
  type DriveLeg,
  type GeocodeResult,
  type MapsProvider,
} from './maps-provider';

// Rough centres for a few countries; anything else lands near the default centre below.
const centres: Record<string, LatLng> = {
  ae: { latitude: 25.2048, longitude: 55.2708 },
  sa: { latitude: 24.7136, longitude: 46.6753 },
  qa: { latitude: 25.2854, longitude: 51.531 },
  kw: { latitude: 29.3759, longitude: 47.9774 },
  bh: { latitude: 26.2285, longitude: 50.586 },
  om: { latitude: 23.588, longitude: 58.3829 },
  in: { latitude: 9.9312, longitude: 76.2673 },
  us: { latitude: 39.7392, longitude: -104.9903 },
  uk: { latitude: 51.5072, longitude: -0.1276 },
};

/**
 * MAPS_MODE=fake (tests and local development; refused in production): made-up but stable results with no network. An
 * address lands at a fixed point within about 15 km of its region's centre, worked out from the address text, so the
 * same address always gets the same place. An address containing "nowhere" is not found, and one containing
 * "provider-down" fails as an unavailable provider, so both paths can be exercised. Drive time is the straight line
 * times 1.3 at 40 km/h. Screens label these results as test locations.
 */
export class FakeMapsAdapter implements MapsProvider {
  readonly name = 'fake' as const;
  readonly capabilities = { geocode: true, driveTimes: true, tiles: false, test: true };
  readonly calls = { geocode: 0, driveTimes: 0 };

  async geocode(query: { address: string; region?: string }): Promise<GeocodeResult> {
    this.calls.geocode++;
    const text = query.address.toLowerCase().replace(/\s+/g, ' ').trim();
    if (text.includes('provider-down')) throw new MapsProviderError('UNAVAILABLE');
    if (text.includes('nowhere')) return { found: false };
    const digest = createHash('sha256').update(text).digest();
    const centre = centres[query.region ?? ''] ?? centres.in;
    const offset = (byte: number) => ((digest.readUInt16BE(byte) / 0xffff) * 2 - 1) * 0.135;
    const point = roundLatLng({ latitude: centre.latitude + offset(0), longitude: centre.longitude + offset(2) });
    return { found: true, ...point, placeId: `fake:${digest.toString('hex').slice(0, 16)}` };
  }

  async driveTimes(origins: LatLng[], destinations: LatLng[]): Promise<DriveLeg[]> {
    this.calls.driveTimes++;
    if (origins.length > MAX_MATRIX_SIDE || destinations.length > MAX_MATRIX_SIDE)
      throw new MapsProviderError('INVALID');
    return origins.flatMap((origin, originIndex) =>
      destinations.map((destination, destinationIndex) => {
        const meters = Math.round(haversineMeters(origin, destination) * 1.3);
        return { originIndex, destinationIndex, meters, seconds: Math.round(meters / (40_000 / 3600)) };
      }),
    );
  }
}
