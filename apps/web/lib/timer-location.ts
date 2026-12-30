/**
 * The browser's location when a person starts or stops their own timer, when the company records them. The browser
 * asks the person first; if they decline, or no position comes within a few seconds, the timer goes ahead without
 * one. Background tracking is not built yet.
 */
export type TimerLocation = { latitude: number; longitude: number; accuracyMeters: number; capturedAt: string };
export type Waypoint = {
  kind: 'START' | 'STOP';
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  capturedAt: string;
};
type Geo = {
  getCurrentPosition: (
    ok: (position: { coords: { latitude: number; longitude: number; accuracy: number }; timestamp: number }) => void,
    fail: (error: unknown) => void,
    options: { enableHighAccuracy: boolean; timeout: number; maximumAge: number },
  ) => void;
};

/** The position now, or null (declined, unavailable or too slow). Never throws. */
export function locate(
  geo: Geo | undefined = typeof navigator !== 'undefined' ? navigator.geolocation : undefined,
  timeoutMs = 8000,
): Promise<TimerLocation | null> {
  if (!geo) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: TimerLocation | null) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(value);
      }
    };
    const timer = setTimeout(() => done(null), timeoutMs + 500);
    try {
      geo.getCurrentPosition(
        (position) => {
          const { latitude, longitude, accuracy } = position.coords;
          const usable =
            Number.isFinite(latitude) &&
            Number.isFinite(longitude) &&
            Math.abs(latitude) <= 90 &&
            Math.abs(longitude) <= 180 &&
            accuracy > 0;
          done(
            usable
              ? {
                  latitude,
                  longitude,
                  accuracyMeters: Math.min(accuracy, 100000),
                  capturedAt: new Date(position.timestamp || Date.now()).toISOString(),
                }
              : null,
          );
        },
        () => done(null),
        { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60_000 },
      );
    } catch {
      done(null);
    }
  });
}

/** "Started · 9.931200, 76.267300 · within 25 m". */
export function waypointText(waypoint: Waypoint) {
  const accuracy =
    waypoint.accuracyMeters >= 1000
      ? `${Math.round(waypoint.accuracyMeters / 100) / 10} km`
      : `${Math.round(waypoint.accuracyMeters)} m`;
  return `${waypoint.kind === 'START' ? 'Started' : 'Stopped'} · ${waypoint.latitude.toFixed(6)}, ${waypoint.longitude.toFixed(6)} · within ${accuracy}`;
}

/** Google Maps at the point (no key, no billing); the person chooses to open it. */
export const waypointLink = (waypoint: Pick<Waypoint, 'latitude' | 'longitude'>) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${waypoint.latitude},${waypoint.longitude}`)}`;
