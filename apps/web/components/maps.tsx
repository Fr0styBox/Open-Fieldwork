'use client';

import { useEffect, useRef, useState } from 'react';
import { Crosshair, ExternalLink, LocateFixed, MapPin, Navigation, Trash2 } from 'lucide-react';
import { save, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  formatLatLng,
  hasPin,
  locationStatus,
  mapsLinks,
  parseLatLng,
  plotPositions,
  type LatLng,
  type Located,
  type MapsConfig,
  type Place,
} from '@/lib/maps';
import { can } from '@/lib/permissions';
import { Button, ErrorMessage, Field, Form, Modal, SectionTitle } from './ui';

/** `weight` (0–1) draws a circle sized by it instead of a pin. */
export type MapPoint = LatLng & { id: string; label: string; color?: string; weight?: number };
const bubbleRadius = (weight: number) => 5 + 19 * Math.max(0, Math.min(1, weight));

/** The maps set-up for this deployment (GET /maps/config); null while it loads. */
export function useMapsConfig() {
  return useResource<MapsConfig>('maps/config').data;
}

/**
 * A map of points: Google Maps when the deployment has it, a plain plot labelled as test locations in fake mode, and
 * nothing when maps are off (the caller says so). `draggable` lets one point be moved on Google Maps.
 */
export function MapCanvas({
  config,
  points,
  draggable,
  onMove,
  label,
  highlighted,
}: {
  config: MapsConfig | null;
  points: MapPoint[];
  draggable?: string;
  onMove?: (id: string, point: LatLng) => void;
  label: string;
  highlighted?: string | null;
}) {
  if (!config?.configured || !points.length) return null;
  if (config.tiles && config.browserKey)
    return (
      <GoogleMap
        config={config}
        points={points}
        draggable={draggable}
        onMove={onMove}
        label={label}
        highlighted={highlighted ?? null}
      />
    );
  if (config.test) return <TestPlot points={points} label={label} highlighted={highlighted ?? null} />;
  return null;
}

function TestPlot({ points, label, highlighted }: { points: MapPoint[]; label: string; highlighted: string | null }) {
  const width = 320,
    height = 180,
    positions = plotPositions(points, width, height);
  // The picked pin is drawn last (on top) and larger; the others fade.
  const order = points
    .map((point, index) => ({ point, index }))
    .sort((a, b) => Number(a.point.id === highlighted) - Number(b.point.id === highlighted));
  return (
    <figure className="map-canvas test-plot">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${label}: test map, not a real map`}>
        <defs>
          <pattern id="test-plot-grid" width="20" height="20" patternUnits="userSpaceOnUse">
            <path d="M 20 0 L 0 0 0 20" fill="none" />
          </pattern>
        </defs>
        <rect width={width} height={height} fill="url(#test-plot-grid)" />
        {order.map(({ point, index }) =>
          point.weight !== undefined ? (
            <g
              key={point.id}
              data-pin={point.id}
              className={`bubble${highlighted ? (point.id === highlighted ? ' picked' : ' faded') : ''}`}
              transform={`translate(${positions[index].x} ${positions[index].y})`}
            >
              <title>{point.label}</title>
              <circle r={bubbleRadius(point.weight)} style={point.color ? { fill: point.color } : undefined} />
            </g>
          ) : (
            <g
              key={point.id}
              data-pin={point.id}
              className={highlighted ? (point.id === highlighted ? 'picked' : 'faded') : undefined}
              transform={`translate(${positions[index].x} ${positions[index].y})${point.id === highlighted ? ' scale(1.4)' : ''}`}
            >
              <title>{point.label}</title>
              <path
                d="M0 0 C -7 -9 -7 -16 0 -18 C 7 -16 7 -9 0 0 Z"
                style={point.color ? { fill: point.color } : undefined}
              />
              <circle cy="-12" r="2.6" />
            </g>
          ),
        )}
      </svg>
      <figcaption>
        Test map: pins on a plain grid, not a real map. Pins found from an address here are made up.
      </figcaption>
    </figure>
  );
}

// The parts of the Maps JavaScript API used here (loaded at run time, so there is no package to type it).
type GoogleLatLng = { lat: () => number; lng: () => number } | { lat: number; lng: number };
type GoogleMarker = {
  map: unknown;
  position: GoogleLatLng | null;
  zIndex?: number | null;
  addListener: (event: string, handler: () => void) => void;
};
type GoogleMapInstance = {
  fitBounds: (bounds: unknown, padding?: number) => void;
  setCenter: (center: { lat: number; lng: number }) => void;
  setZoom: (zoom: number) => void;
};
type GoogleMaps = {
  importLibrary: (name: string) => Promise<Record<string, unknown>>;
  LatLngBounds: new () => { extend: (point: { lat: number; lng: number }) => void };
};
declare global {
  interface Window {
    google?: { maps?: GoogleMaps };
    __openFieldworkMapsReady?: () => void;
  }
}
let loading: Promise<GoogleMaps> | null = null;

/** Loads the Maps JavaScript API once, with the browser key (restricted to this site in Google Cloud). */
function loadGoogleMaps(key: string) {
  if (window.google?.maps?.importLibrary) return Promise.resolve(window.google.maps);
  loading ??= new Promise<GoogleMaps>((resolve, reject) => {
    window.__openFieldworkMapsReady = () =>
      window.google?.maps ? resolve(window.google.maps) : reject(new Error('Google Maps could not be loaded.'));
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=__openFieldworkMapsReady`;
    script.async = true;
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error('Google Maps could not be loaded. Check the connection and try again.'));
    };
    document.head.appendChild(script);
  });
  return loading;
}
const coordinate = (position: GoogleLatLng | null) =>
  position
    ? typeof position.lat === 'function'
      ? { latitude: position.lat(), longitude: (position.lng as () => number)() }
      : { latitude: position.lat as number, longitude: position.lng as number }
    : null;

/** Not verified against Google: it needs the owner's browser key (docs/features/maps.md). */
function GoogleMap({
  config,
  points,
  draggable,
  onMove,
  label,
  highlighted,
}: {
  config: MapsConfig;
  points: MapPoint[];
  draggable?: string;
  onMove?: (id: string, point: LatLng) => void;
  label: string;
  highlighted: string | null;
}) {
  const element = useRef<HTMLDivElement>(null);
  // Markers and their pins by point id, so picking one out does not redraw the map.
  const drawn = useRef(new Map<string, { marker: GoogleMarker; pin?: { scale?: number } }>());
  const [error, setError] = useState('');
  const moved = useRef(onMove);
  moved.current = onMove;
  const key =
    JSON.stringify(
      points.map((point) => [point.id, point.latitude, point.longitude, point.label, point.color, point.weight]),
    ) + (draggable ?? '');
  useEffect(() => {
    let cancelled = false;
    const markers: GoogleMarker[] = [];
    const byId = drawn.current;
    byId.clear();
    (async () => {
      const maps = await loadGoogleMaps(config.browserKey!);
      const { Map } = (await maps.importLibrary('maps')) as {
        Map: new (element: HTMLElement, options: Record<string, unknown>) => GoogleMapInstance;
      };
      const { AdvancedMarkerElement, PinElement } = (await maps.importLibrary('marker')) as {
        AdvancedMarkerElement: new (options: Record<string, unknown>) => GoogleMarker;
        PinElement: new (options: Record<string, unknown>) => { element: HTMLElement };
      };
      if (cancelled || !element.current) return;
      const first = { lat: points[0].latitude, lng: points[0].longitude };
      const map = new Map(element.current, {
        center: first,
        zoom: 15,
        mapId: config.mapId ?? 'DEMO_MAP_ID',
        streetViewControl: false,
        mapTypeControl: false,
      });
      if (points.length > 1) {
        const bounds = new maps.LatLngBounds();
        points.forEach((point) => bounds.extend({ lat: point.latitude, lng: point.longitude }));
        map.fitBounds(bounds, 40);
      }
      for (const point of points) {
        // A weighted point is a translucent circle (its own element); others are pins, coloured when asked.
        const bubble =
          point.weight !== undefined ? Object.assign(document.createElement('div'), { className: 'map-bubble' }) : null;
        if (bubble) {
          const size = `${bubbleRadius(point.weight!) * 2}px`;
          Object.assign(bubble.style, {
            width: size,
            height: size,
            ...(point.color ? { background: point.color } : {}),
          });
        }
        const pin =
          !bubble && point.color
            ? new PinElement({ background: point.color, borderColor: point.color, glyphColor: '#ffffff' })
            : undefined;
        const marker = new AdvancedMarkerElement({
          map,
          position: { lat: point.latitude, lng: point.longitude },
          title: point.label,
          gmpDraggable: point.id === draggable,
          ...(bubble ? { content: bubble } : pin ? { content: pin.element } : {}),
        });
        if (point.id === draggable)
          marker.addListener('dragend', () => {
            const at = coordinate(marker.position);
            if (at) moved.current?.(point.id, at);
          });
        markers.push(marker);
        byId.set(point.id, { marker, pin: pin as { scale?: number } | undefined });
      }
    })().catch((cause) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : 'Google Maps could not be loaded.');
    });
    return () => {
      cancelled = true;
      markers.forEach((marker) => {
        marker.map = null;
      });
      byId.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, config.browserKey, config.mapId]);
  useEffect(() => {
    for (const [id, { marker, pin }] of drawn.current) {
      marker.zIndex = id === highlighted ? 1000 : null;
      if (pin) pin.scale = id === highlighted ? 1.4 : 1;
    }
  }, [highlighted]);
  if (error) return <ErrorMessage message={error} />;
  return <div className="map-canvas google-map" ref={element} role="region" aria-label={label} />;
}

/**
 * The property's location card. Editors place the pin by hand (any maps mode), find it from the address (when maps
 * are set up), drag it on Google Maps, or remove it. Everyone gets Google Maps links to open the place or get
 * directions.
 */
export function PropertyLocationCard({
  property: record,
  user,
  notify,
}: {
  property: Place & { id: string };
  user: User;
  notify: (message: string) => void;
}) {
  const config = useMapsConfig();
  const [placing, setPlacing] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  // The card updates in place from each answer, so the page keeps its place.
  const [location, setLocation] = useState<Located>(record);
  useEffect(() => {
    setLocation(record);
  }, [record]);
  const property = { ...record, ...location };
  const canEdit = user.role !== 'FIELD' && can(user, { area: 'clients', level: 'EDIT' });
  const pinned = hasPin(property),
    links = mapsLinks(property);
  async function act(run: () => Promise<string>) {
    setBusy(true);
    setError('');
    try {
      notify(await run());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }
  const find = () =>
    act(async () => {
      const found = await save<Located & { outcome: string }>(`properties/${record.id}/locate`, {});
      setLocation(found);
      return found.outcome === 'FOUND' ? 'Pin found from the address.' : 'The address was not found on the map.';
    });
  const remove = () =>
    act(async () => {
      setLocation(await save<Located>(`properties/${record.id}/location`, {}, 'DELETE'));
      return config?.configured ? 'Pin removed. It will be looked up from the address again.' : 'Pin removed.';
    });
  const place = async (point: LatLng) =>
    setLocation(await save<Located>(`properties/${record.id}/location`, point, 'PUT'));
  const move = (_: string, point: LatLng) =>
    act(async () => {
      await place(point);
      return 'Pin moved.';
    });
  return (
    <section className="card location-card">
      <SectionTitle
        title="Location"
        description={config?.mode === 'google' ? 'Addresses are looked up with Google Maps.' : undefined}
      />
      {pinned && (
        <MapCanvas
          config={config}
          points={[
            {
              id: property.id,
              latitude: property.latitude,
              longitude: property.longitude,
              label: property.address || 'Property',
            },
          ]}
          draggable={canEdit && config?.tiles ? property.id : undefined}
          onMove={move}
          label="Property location"
        />
      )}
      <div className="property-compact">
        <MapPin size={17} />
        <div>
          <small>{pinned ? formatLatLng(property) : 'Pin'}</small>
          <p>{locationStatus(property as Located, config)}</p>
        </div>
      </div>
      {error && <ErrorMessage message={error} />}
      {canEdit && (
        <div className="location-actions">
          <Button variant="secondary" disabled={busy} onClick={() => setPlacing(true)}>
            <Crosshair size={14} />
            {pinned ? 'Change coordinates' : 'Enter coordinates'}
          </Button>
          {config?.configured && property.locationSource !== 'MANUAL' && (
            <Button variant="secondary" disabled={busy} onClick={find}>
              <LocateFixed size={14} />
              Find from address
            </Button>
          )}
          {property.locationSource && (
            <Button variant="ghost" disabled={busy} onClick={remove}>
              <Trash2 size={14} />
              Remove pin
            </Button>
          )}
        </div>
      )}
      {links && (
        <div className="stack-links location-links">
          <a href={links.open} target="_blank" rel="noopener noreferrer">
            Open in Google Maps
            <ExternalLink size={14} />
          </a>
          <a href={links.directions} target="_blank" rel="noopener noreferrer">
            Directions
            <Navigation size={14} />
          </a>
        </div>
      )}
      {placing && (
        <PinDialog
          initial={pinned ? property : null}
          onClose={() => setPlacing(false)}
          onSave={async (point) => {
            await place(point);
            setPlacing(false);
            notify('Pin placed.');
          }}
        />
      )}
    </section>
  );
}

/** Entering coordinates, or taking them from this device's location (the browser asks first). */
function PinDialog({
  initial,
  onClose,
  onSave,
}: {
  initial: LatLng | null;
  onClose: () => void;
  onSave: (point: LatLng) => Promise<void>;
}) {
  const [latitude, setLatitude] = useState(initial ? String(initial.latitude) : ''),
    [longitude, setLongitude] = useState(initial ? String(initial.longitude) : '');
  const [locating, setLocating] = useState(false),
    [note, setNote] = useState('');
  const here = () => {
    if (!('geolocation' in navigator)) {
      setNote('This browser cannot share its location. Enter the coordinates instead.');
      return;
    }
    setLocating(true);
    setNote('');
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLatitude(position.coords.latitude.toFixed(6));
        setLongitude(position.coords.longitude.toFixed(6));
        setNote(
          `Your current location, accurate to about ${Math.round(position.coords.accuracy)} m. Check it before saving.`,
        );
        setLocating(false);
      },
      (failure) => {
        setNote(
          failure.code === failure.PERMISSION_DENIED
            ? 'Location access was not allowed. Enter the coordinates instead.'
            : 'Your location could not be found. Enter the coordinates instead.',
        );
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  };
  return (
    <Modal
      title={initial ? 'Change coordinates' : 'Enter coordinates'}
      subtitle="Decimal degrees, for example 25.2048 and 55.2708"
      onClose={onClose}
    >
      <Form
        submitLabel="Save pin"
        onCancel={onClose}
        onSubmit={async () => {
          const parsed = parseLatLng(latitude, longitude);
          if (!parsed.ok) throw new Error(parsed.problem);
          await onSave(parsed.point);
        }}
      >
        <div className="form-row">
          <Field label="Latitude" required>
            <input
              name="latitude"
              inputMode="decimal"
              autoComplete="off"
              value={latitude}
              onChange={(event) => setLatitude(event.target.value)}
            />
          </Field>
          <Field label="Longitude" required>
            <input
              name="longitude"
              inputMode="decimal"
              autoComplete="off"
              value={longitude}
              onChange={(event) => setLongitude(event.target.value)}
            />
          </Field>
        </div>
        <div>
          <Button type="button" variant="secondary" busy={locating} onClick={here}>
            <LocateFixed size={14} />
            Use my current location
          </Button>
          {note && <p className="field-note">{note}</p>}
        </div>
      </Form>
    </Modal>
  );
}
