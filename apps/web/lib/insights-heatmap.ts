/**
 * Presenting GET /insights/revenue-heatmap. Each postal area is a circle whose area follows its share of the largest
 * area's value (so the radius follows the square root), placed at the middle of its pins.
 */
export type HeatArea = {
  area: string;
  invoices: number;
  totalCents: number;
  latitude: number | null;
  longitude: number | null;
  pins: number;
};
export type Heatmap = {
  period: string;
  from: string;
  to: string;
  today: string;
  timeZone: string;
  country: string | null;
  totalCents: number;
  areas: HeatArea[];
  unplaced: { invoices: number; totalCents: number };
};

/** 0–1: the circle's size for an area against the largest one (area proportional to value). */
export function bubbleWeight(totalCents: number, largest: number) {
  if (largest <= 0 || totalCents <= 0) return 0;
  return Math.min(1, Math.sqrt(totalCents / largest));
}

/** The circles to draw: areas with a place and a positive value. */
export function heatPoints(heatmap: Heatmap) {
  const placed = heatmap.areas.filter(
    (row): row is HeatArea & { latitude: number; longitude: number } =>
      row.latitude !== null && row.longitude !== null && row.totalCents > 0,
  );
  const largest = Math.max(0, ...placed.map((row) => row.totalCents));
  return placed.map((row) => ({
    id: row.area,
    latitude: row.latitude,
    longitude: row.longitude,
    weight: bubbleWeight(row.totalCents, largest),
    area: row.area,
    totalCents: row.totalCents,
    invoices: row.invoices,
  }));
}

/** Each area's share of all the period's revenue, in whole percent ("<1%" for a small one). */
export function shareText(totalCents: number, allCents: number) {
  if (allCents <= 0) return '—';
  const share = (totalCents / allCents) * 100;
  return share > 0 && share < 1 ? '<1%' : `${Math.round(share)}%`;
}
