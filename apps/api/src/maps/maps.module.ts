import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Module,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthRequest } from '../auth/auth.module';
import { office } from '../common/access';
import { RequirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { roundLatLng } from './maps-policy';
import { MapsProviderError } from './maps-provider';
import { MapsService } from './maps.service';

const pinInput = z
  .object({ latitude: z.number().finite().min(-90).max(90), longitude: z.number().finite().min(-180).max(180) })
  .strict();
// The place id tells screens which provider found a pin (the fake adapter's start with "fake:").
const location = (
  row: {
    latitude: number | null;
    longitude: number | null;
    locationSource: string | null;
    locatedAt: Date | null;
    locationPlaceId: string | null;
  } | null,
) =>
  row
    ? {
        latitude: row.latitude,
        longitude: row.longitude,
        locationSource: row.locationSource,
        locatedAt: row.locatedAt,
        locationPlaceId: row.locationPlaceId,
      }
    : null;

@ApiTags('Maps')
@Controller('maps')
export class MapsController {
  constructor(private readonly maps: MapsService) {}

  /** Whether maps are set up for this deployment, whether results are test locations, and the browser map key. */
  @Get('config')
  @ApiOperation({ summary: 'Maps set-up for this deployment (off, test locations or Google Maps)' })
  config() {
    return this.maps.status();
  }
}

/**
 * A property's pin. Placing it by hand works without a maps provider. Removing it lets the address be looked up
 * again.
 */
@ApiTags('Clients and properties')
@Controller('properties')
export class PropertyLocationController {
  constructor(
    private readonly db: PrismaService,
    private readonly maps: MapsService,
  ) {}

  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Put(':id/location')
  @ApiOperation({ summary: "Place the property's pin by hand (kept until the address changes or it is removed)" })
  set(@Req() req: AuthRequest, @Param('id') propertyId: string, @Body() body: unknown) {
    office(req.actor);
    const pin = roundLatLng(parse(pinInput, body));
    return this.db.serial(async (tx) => {
      const saved = await tx.property.updateMany({
        where: { id: propertyId, companyId: req.actor.companyId },
        data: { ...pin, locationSource: 'MANUAL', locatedAt: new Date(), locationPlaceId: null },
      });
      if (!saved.count) throw new NotFoundException('Property not found');
      await record(tx, req.actor, 'property.location_set', 'property', propertyId, { source: 'MANUAL' });
      return location(
        await tx.property.findUnique({
          where: { id: propertyId },
          select: { latitude: true, longitude: true, locationSource: true, locatedAt: true, locationPlaceId: true },
        }),
      );
    });
  }

  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Delete(':id/location')
  @HttpCode(200)
  @ApiOperation({ summary: "Remove the property's pin; the address is looked up again when maps are set up" })
  clear(@Req() req: AuthRequest, @Param('id') propertyId: string, @Body() body: unknown) {
    office(req.actor);
    parse(z.object({}).strict(), body ?? {});
    return this.db.serial(async (tx) => {
      const property = await tx.property.findFirst({
        where: { id: propertyId, companyId: req.actor.companyId },
        select: { locationSource: true },
      });
      if (!property) throw new NotFoundException('Property not found');
      if (property.locationSource) {
        await tx.property.update({
          where: { id: propertyId },
          data: { latitude: null, longitude: null, locationSource: null, locatedAt: null, locationPlaceId: null },
        });
        await record(tx, req.actor, 'property.location_cleared', 'property', propertyId, {
          source: property.locationSource,
        });
      }
      return { latitude: null, longitude: null, locationSource: null, locatedAt: null, locationPlaceId: null };
    });
  }

  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Post(':id/locate')
  @HttpCode(200)
  @ApiOperation({ summary: "Look the property's address up on the map now (needs maps set up)" })
  async locate(@Req() req: AuthRequest, @Param('id') propertyId: string, @Body() body: unknown) {
    office(req.actor);
    parse(z.object({}).strict(), body ?? {});
    const companyId = req.actor.companyId;
    if (!(await this.db.property.findFirst({ where: { id: propertyId, companyId }, select: { id: true } })))
      throw new NotFoundException('Property not found');
    if (!this.maps.provider)
      throw new ConflictException({
        code: 'MAPS_NOT_CONFIGURED',
        message:
          'Maps are not set up for this Open Fieldwork installation. You can still place the pin by entering its coordinates.',
      });
    let outcome;
    try {
      outcome = await this.maps.locate(companyId, propertyId, req.actor.id);
    } catch (error) {
      const reason = error instanceof MapsProviderError ? error.code : 'UNAVAILABLE';
      throw new ServiceUnavailableException({
        code: 'MAPS_UNAVAILABLE',
        reason,
        message:
          reason === 'RATE_LIMITED'
            ? 'The map service is busy. Try again in a few minutes.'
            : 'The map service could not be reached. Try again later, or place the pin by entering its coordinates.',
      });
    }
    if (outcome === 'MANUAL')
      throw new ConflictException({
        code: 'LOCATION_MANUAL',
        message: "This property's pin was placed by hand. Remove it first to use the address.",
      });
    if (outcome === 'CHANGED')
      throw new ConflictException({
        code: 'LOCATION_CHANGED',
        message: 'The property changed while it was looked up. Try again.',
      });
    return { outcome, ...location(await this.maps.locationOf(companyId, propertyId)) };
  }
}

@Module({ controllers: [MapsController, PropertyLocationController], providers: [MapsService], exports: [MapsService] })
export class MapsModule {}
