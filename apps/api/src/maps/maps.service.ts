import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { PrismaService, record } from '../common/prisma';
import { FakeMapsAdapter } from './fake-maps.adapter';
import { GoogleMapsAdapter } from './google-maps.adapter';
import { addressQuery, GEOCODE_RETENTION_DAYS, geocodeExpiry, regionHint, roundLatLng } from './maps-policy';
import { mapsConfig, MapsProviderError, type MapsConfig, type MapsFailure, type MapsProvider } from './maps-provider';

export const MAPS_PROVIDER = Symbol('MAPS_PROVIDER');
const BATCH = 20;
const EXPIRY_INTERVAL_MS = 60 * 60_000;
// How long the sweep waits after a failure that a retry right away would only repeat.
const PAUSE_MS: Partial<Record<MapsFailure, number>> = {
  DENIED: 60 * 60_000,
  RATE_LIMITED: 5 * 60_000,
  UNAVAILABLE: 5 * 60_000,
  TIMEOUT: 5 * 60_000,
};

export type LocateOutcome = 'FOUND' | 'NOT_FOUND' | 'MANUAL' | 'CHANGED';
const locationSelect = {
  latitude: true,
  longitude: true,
  locationSource: true,
  locatedAt: true,
  locationPlaceId: true,
} as const;

/**
 * Maps (docs/features/maps.md): the property locations behind maps and drive times.
 * - A property with no location is looked up from its address in the background (MAPS_SWEEP_INTERVAL_MS, default one
 *   minute, 20 at a time, active clients only), or at once when staff ask.
 * - Provider results (coordinates or "not found") are deleted after 30 days and looked up again, even when maps have been
 *   turned off since, so nothing from the provider is kept longer than its terms allow. Pins placed by hand are kept.
 * - A changed address clears the location in the database (trigger), so a pin never outlives its address.
 * - No database transaction is held during a provider call; the result is saved only if the address is still the one
 *   that was looked up and nobody placed a pin meanwhile.
 */
@Injectable()
export class MapsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MapsService.name);
  readonly config: MapsConfig;
  readonly provider: MapsProvider | null;
  private timer?: NodeJS.Timeout;
  private active?: Promise<unknown>;
  private lastExpiry = 0;
  private pausedUntil = 0;

  constructor(
    private readonly db: PrismaService,
    @Optional() @Inject(MAPS_PROVIDER) provider?: MapsProvider | null,
  ) {
    this.config = mapsConfig();
    this.provider =
      provider !== undefined
        ? provider
        : this.config.mode === 'google'
          ? new GoogleMapsAdapter(this.config.serverKey!)
          : this.config.mode === 'fake'
            ? new FakeMapsAdapter()
            : null;
  }

  onModuleInit() {
    const interval = Number(process.env.MAPS_SWEEP_INTERVAL_MS ?? 60_000);
    if (!Number.isFinite(interval) || interval <= 0) return;
    this.timer = setInterval(
      () => {
        if (this.active) return;
        this.active = this.sweep()
          .catch(() => this.logger.warn('Property location sweep failed; it runs again shortly'))
          .finally(() => {
            this.active = undefined;
          });
      },
      Math.max(interval, 5_000),
    );
    this.timer.unref();
  }
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.active;
  }

  /** What screens need to know; the browser key is meant for browsers (restricted to the site in Google Cloud). */
  status() {
    const provider = this.provider;
    return {
      mode: provider ? this.config.mode : 'off',
      configured: !!provider,
      test: provider?.capabilities.test ?? false,
      tiles: provider?.capabilities.tiles ?? false,
      driveTimes: provider?.capabilities.driveTimes ?? false,
      browserKey: provider?.name === 'google' ? (this.config.browserKey ?? null) : null,
      mapId: provider?.name === 'google' ? (this.config.mapId ?? null) : null,
      retentionDays: GEOCODE_RETENTION_DAYS,
    };
  }

  /** Looks the property up now. A pin placed by hand is kept (MANUAL). Provider failures throw MapsProviderError. */
  async locate(
    companyId: string,
    propertyId: string,
    actorId: string | null,
    now = new Date(),
  ): Promise<LocateOutcome> {
    if (!this.provider) throw new MapsProviderError('UNAVAILABLE');
    const property = await this.db.property.findFirst({
      where: { id: propertyId, companyId },
      select: {
        id: true,
        address: true,
        city: true,
        postalCode: true,
        locationSource: true,
        company: { select: { country: true } },
      },
    });
    if (!property) return 'CHANGED';
    if (property.locationSource === 'MANUAL') return 'MANUAL';
    const query = addressQuery(property);
    const result = query
      ? await this.provider.geocode({ address: query, region: regionHint(property.company.country) })
      : { found: false as const };
    const data = result.found
      ? { ...roundLatLng(result), locationSource: 'GEOCODED', locatedAt: now, locationPlaceId: result.placeId }
      : { latitude: null, longitude: null, locationSource: 'NOT_FOUND', locatedAt: now, locationPlaceId: null };
    return this.db.serial(async (tx) => {
      const saved = await tx.property.updateMany({
        where: {
          id: property.id,
          companyId,
          address: property.address,
          city: property.city,
          postalCode: property.postalCode,
          OR: [{ locationSource: null }, { locationSource: { in: ['GEOCODED', 'NOT_FOUND'] } }],
        },
        data,
      });
      if (!saved.count) return 'CHANGED' as const;
      await record(tx, { id: actorId, companyId }, 'property.located', 'property', property.id, {
        source: data.locationSource,
        provider: this.provider!.name,
      });
      return result.found ? ('FOUND' as const) : ('NOT_FOUND' as const);
    });
  }

  /** One pass: delete expired provider results, then look up a batch of properties with no location. */
  async sweep(now = new Date(), companyId?: string) {
    let expired = 0,
      located = 0;
    if (companyId || Date.now() - this.lastExpiry >= EXPIRY_INTERVAL_MS) {
      this.lastExpiry = Date.now();
      expired = (
        await this.db.property.updateMany({
          where: {
            locationSource: { in: ['GEOCODED', 'NOT_FOUND'] },
            locatedAt: { lt: geocodeExpiry(now) },
            ...(companyId ? { companyId } : {}),
          },
          data: { latitude: null, longitude: null, locationSource: null, locatedAt: null, locationPlaceId: null },
        })
      ).count;
      if (expired) this.logger.log(`Removed ${expired} property locations older than ${GEOCODE_RETENTION_DAYS} days`);
    }
    if (!this.provider || Date.now() < this.pausedUntil) return { expired, located };
    const waiting = await this.db.property.findMany({
      where: { locationSource: null, client: { archived: false }, ...(companyId ? { companyId } : {}) },
      select: { id: true, companyId: true },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      take: BATCH,
    });
    for (const property of waiting) {
      try {
        if (['FOUND', 'NOT_FOUND'].includes(await this.locate(property.companyId, property.id, null, now))) located++;
      } catch (error) {
        const code = error instanceof MapsProviderError ? error.code : 'UNAVAILABLE';
        if (code === 'INVALID') {
          await this.markNotFound(property.companyId, property.id, now);
          continue;
        }
        this.pausedUntil = Date.now() + (PAUSE_MS[code] ?? 5 * 60_000);
        this.logger.warn(`Property lookups paused: the maps provider answered ${code}`);
        break;
      }
    }
    return { expired, located };
  }

  private async markNotFound(companyId: string, propertyId: string, now: Date) {
    await this.db.property.updateMany({
      where: { id: propertyId, companyId, locationSource: null },
      data: { locationSource: 'NOT_FOUND', locatedAt: now },
    });
  }

  async locationOf(companyId: string, propertyId: string) {
    return this.db.property.findFirst({ where: { id: propertyId, companyId }, select: locationSelect });
  }
}
