import { Prisma } from '@prisma/client';
import { parse } from '../common/validation';
import { addDays, localMidnight } from '../time/time-policy';
import { companyClock, dateRange, rangeQuery } from './insights';

type Tx = Prisma.TransactionClient;

/**
 * Sent invoice value by the invoice's service address postal area (US ZIP; Canada: first three characters; UK: the outward code),
 * for last month by default or another range, shaded on a map: the areas and their value. Revenue is the Insights
 * rule (sent invoices that are not drafts or voided, subtotal less discount, before tax, by the day each was sent).
 * Other countries use the whole postal code (there is no shorter area form for them).
 */
export function postalArea(code: string | null | undefined, country: string | null | undefined) {
  const normalized = (code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!normalized) return null;
  if (country === 'US') return /^\d{5}/.test(normalized) ? normalized.slice(0, 5) : null;
  if (country === 'CA') return normalized.length >= 3 ? normalized.slice(0, 3) : null;
  // A UK postcode ends in a three-character inward code; the outward code before it is the area.
  if (country === 'GB') return normalized.length >= 5 ? normalized.slice(0, -3) : null;
  return normalized.slice(0, 12);
}

type Placed = {
  postalCode: string | null;
  latitude: number | null;
  longitude: number | null;
  locationSource: string | null;
} | null;
export type HeatArea = {
  area: string;
  invoices: number;
  totalCents: number;
  latitude: number | null;
  longitude: number | null;
  pins: number;
};

/**
 * Each area's sent invoice value, highest first. An area's place on the map is the middle of its invoices' property
 * pins (Open Fieldwork draws a circle per area rather than shading postal boundaries); an area without any pin is
 * listed without a place. Invoices with no single service address (combined invoices, or none) or no usable postal
 * code are counted apart.
 */
export function heatAreas(
  invoices: { subtotalCents: number; discountCents: number; property: Placed }[],
  country: string | null | undefined,
) {
  const areas = new Map<string, { invoices: number; totalCents: number; lat: number; lng: number; pins: number }>();
  const unplaced = { invoices: 0, totalCents: 0 };
  for (const invoice of invoices) {
    const value = invoice.subtotalCents - invoice.discountCents;
    const area = postalArea(invoice.property?.postalCode, country);
    if (!area) {
      unplaced.invoices++;
      unplaced.totalCents += value;
      continue;
    }
    const row = areas.get(area) ?? { invoices: 0, totalCents: 0, lat: 0, lng: 0, pins: 0 };
    row.invoices++;
    row.totalCents += value;
    const property = invoice.property!;
    if (
      property.latitude !== null &&
      property.longitude !== null &&
      (property.locationSource === 'MANUAL' || property.locationSource === 'GEOCODED')
    ) {
      row.lat += property.latitude;
      row.lng += property.longitude;
      row.pins++;
    }
    areas.set(area, row);
  }
  const rows: HeatArea[] = [...areas.entries()]
    .map(([area, row]) => ({
      area,
      invoices: row.invoices,
      totalCents: row.totalCents,
      pins: row.pins,
      latitude: row.pins ? Math.round((row.lat / row.pins) * 1e6) / 1e6 : null,
      longitude: row.pins ? Math.round((row.lng / row.pins) * 1e6) / 1e6 : null,
    }))
    .sort((a, b) => b.totalCents - a.totalCents || a.area.localeCompare(b.area));
  return { areas: rows, unplaced };
}

/** `?period=` (last month by default) or `?from=&to=`. */
export async function insightsRevenueHeatmap(tx: Tx, companyId: string, query: unknown, now = new Date()) {
  const clock = await companyClock(tx, companyId, now);
  const { period, from, to } = dateRange(parse(rangeQuery, query), clock.today, 'LAST_MONTH');
  const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { country: true } });
  const invoices = await tx.invoice.findMany({
    where: {
      companyId,
      status: { notIn: ['DRAFT', 'VOID'] },
      issuedAt: { gte: localMidnight(from, clock.timeZone), lt: localMidnight(addDays(to, 1), clock.timeZone) },
    },
    select: {
      subtotalCents: true,
      discountCents: true,
      property: { select: { postalCode: true, latitude: true, longitude: true, locationSource: true } },
    },
  });
  const { areas, unplaced } = heatAreas(invoices, company.country);
  const totalCents = areas.reduce((sum, row) => sum + row.totalCents, 0) + unplaced.totalCents;
  return {
    period,
    from,
    to,
    today: clock.today,
    timeZone: clock.timeZone,
    country: company.country,
    totalCents,
    areas,
    unplaced,
  };
}
