// Assessment and job booking forms, the times they offer, approval and the service area.
// Pure helpers.
import type { BusinessHours } from './company-settings';

/** A job booking form's service, copied from a catalog item with its own duration, price and quantity range. */
export type JobService = {
  id?: string;
  productId: string | null;
  name: string;
  description: string | null;
  minutes: number;
  unitPriceCents: number;
  unitCostCents: number;
  taxable: boolean;
  allowQuantity: boolean;
  minQuantity: number;
  maxQuantity: number;
};
export type AssessmentBooking = {
  kind: 'ASSESSMENT';
  minutes: number;
  interval: number;
  earliestDays: number;
  buffer: number;
  approval: boolean;
  memberIds: string[];
};
export type JobBooking = {
  kind: 'JOB';
  interval: number;
  earliestDays: number;
  buffer: number;
  memberIds: string[];
  services: JobService[];
};
export type BookingSettings = AssessmentBooking | JobBooking;
export type PublicService = {
  id: string;
  name: string;
  description: string | null;
  minutes: number;
  unitPriceCents: number;
  allowQuantity: boolean;
  minQuantity: number;
  maxQuantity: number;
};
export type PublicBooking = {
  kind: 'ASSESSMENT' | 'JOB';
  minutes: number | null;
  approval: boolean;
  available: boolean;
  timeZone?: string;
  earliest?: string;
  last?: string;
  openDays?: string[];
  currency?: string;
  services?: PublicService[];
};
export type AvailabilityDay = { date: string; weekday: string; times: string[] };
export type Availability = { timeZone: string | null; earliest?: string; last?: string; days: AvailabilityDay[] };
export type BookingMember = { id: string; name: string; role: string; hours: BusinessHours | null };
export type BookingSettingsView = {
  timeZone: string;
  businessHours: BusinessHours | null;
  serviceArea: string[];
  areaForms: { id: string; title: string }[];
  members: BookingMember[];
};
export type ServicePick = { id: string; quantity: number };
export type BookingChoice = { date: string; time: string };
export type CatalogItem = {
  id: string;
  name: string;
  description?: string | null;
  unitPriceCents: number;
  unitCostCents?: number;
  taxable?: boolean;
  active?: boolean;
  /** Online booking defaults. */ bookable?: boolean;
  bookingMinutes?: number | null;
  allowQuantity?: boolean;
  minQuantity?: number;
  maxQuantity?: number;
};

export const durationOptions = [15, 30, 45, 60, 90, 120, 180, 240, 300, 360, 480, 720];
export const intervalOptions = [30, 60, 120, 180, 240];
export const bufferOptions = [0, 30, 60];
export const MAX_BOOKING_MINUTES = 720;

/** "45 min", "1 hour", "1 h 30 min", "3 hours". */
export function minutesLabel(minutes: number) {
  const hours = Math.floor(minutes / 60),
    rest = minutes % 60;
  if (!hours) return `${rest} min`;
  if (!rest) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  return `${hours} h ${rest} min`;
}
/** A new booking question: defaults of a one-hour assessment every 30 minutes, one business day ahead, approval on. */
export const newBooking = (memberIds: string[]): AssessmentBooking => ({
  kind: 'ASSESSMENT',
  minutes: 60,
  interval: 30,
  earliestDays: 1,
  buffer: 30,
  approval: true,
  memberIds,
});
/** A job booking starts with no services; approval does not apply. */
export const newJobBooking = (memberIds: string[]): JobBooking => ({
  kind: 'JOB',
  interval: 30,
  earliestDays: 1,
  buffer: 30,
  memberIds,
  services: [],
});
/** A bookable copy of a catalog item: one hour, its price, cost and tax flag, one at a time. */
/** A new form service starts from the item's booking defaults. */
export const serviceFromItem = (item: CatalogItem): JobService => ({
  productId: item.id,
  name: item.name,
  description: item.description?.trim() || null,
  minutes: item.bookingMinutes ?? 60,
  unitPriceCents: item.unitPriceCents,
  unitCostCents: item.unitCostCents ?? 0,
  taxable: item.taxable ?? true,
  ...(item.allowQuantity
    ? { allowQuantity: true, minQuantity: item.minQuantity ?? 1, maxQuantity: item.maxQuantity ?? 1 }
    : { allowQuantity: false, minQuantity: 1, maxQuantity: 1 }),
});
/** Bookable catalog items first, then the rest, each by name. */
export const bookableFirst = <T extends { name: string; bookable?: boolean }>(items: T[]) =>
  [...items].sort((a, b) => Number(b.bookable === true) - Number(a.bookable === true) || a.name.localeCompare(b.name));
/** How a form's booking reads in the forms list. */
export function bookingSummary(booking: BookingSettings) {
  const ahead =
    booking.earliestDays === 0
      ? 'from today'
      : `from ${booking.earliestDays} business ${booking.earliestDays === 1 ? 'day' : 'days'} ahead`;
  const gap = booking.buffer ? ` · ${minutesLabel(booking.buffer)} between appointments` : '';
  if (booking.kind === 'JOB')
    return `Job booking · ${booking.services.length} ${booking.services.length === 1 ? 'service' : 'services'} · every ${minutesLabel(booking.interval)} · ${ahead}${gap}`;
  return `Assessment booking · ${minutesLabel(booking.minutes)} · every ${minutesLabel(booking.interval)} · ${ahead}${gap}${booking.approval ? ' · needs approval' : ''}`;
}

/** The services picked on the public form: their total length (at most 12 hours) and price. */
export function pickedTotals(services: PublicService[], picks: ServicePick[]) {
  let minutes = 0,
    cents = 0;
  for (const pick of picks) {
    const service = services.find((row) => row.id === pick.id);
    if (!service) continue;
    minutes += service.minutes * pick.quantity;
    cents += service.unitPriceCents * pick.quantity;
  }
  return { minutes, cents, tooLong: minutes > MAX_BOOKING_MINUTES };
}
/** Adds, changes or removes a picked service; a quantity is kept within the service's range. */
export function setPick(picks: ServicePick[], service: PublicService, quantity: number | null) {
  const rest = picks.filter((pick) => pick.id !== service.id);
  if (quantity === null) return rest;
  const kept = Math.min(
    service.maxQuantity,
    Math.max(service.minQuantity, Math.round(quantity) || service.minQuantity),
  );
  const next = [...rest, { id: service.id, quantity: kept }];
  return next;
}
/** A price in the company's currency for the public form ("₹50.00"); the code itself if the browser does not know it. */
export function priceLabel(cents: number, currency = 'USD') {
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(cents / 100);
  } catch {
    return `${currency} ${(cents / 100).toFixed(2)}`;
  }
}

/** Postal codes typed one per line (or separated by commas); the API normalizes and checks them. */
export const areaCodes = (text: string) =>
  text
    .split(/[\n,;]+/)
    .map((code) => code.trim())
    .filter(Boolean);

/** "Mon 19 Oct" for a local date, without shifting it through the browser's zone. */
export const dayLabel = (date: string) =>
  new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  );
export const longDayLabel = (date: string) =>
  new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
export function shiftDate(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
/** The week shown next: never before the earliest day or after the last bookable one. */
export function nextWeek(from: string, step: -1 | 1, earliest: string, last: string) {
  const next = shiftDate(from, step * 7);
  if (next < earliest) return earliest;
  return next > last ? from : next;
}

/** The pre-written note when declining a booking, for staff to edit before sending. */
export function declineNote(clientName: string, companyName: string, when: string) {
  return `Hi ${clientName},\n\nThank you for booking with ${companyName}. Unfortunately we can't take the appointment on ${when}. Please contact us and we'll find another time.\n\n${companyName}`;
}
