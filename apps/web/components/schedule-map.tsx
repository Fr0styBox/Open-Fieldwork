'use client';

import Link from 'next/link';
import { useState } from 'react';
import { MapPinned, X } from 'lucide-react';
import { date, time, type Assessment, type Visit } from '@/lib/api';
import type { MapsConfig } from '@/lib/maps';
import { scheduleMap, type MapAssessment, type MapVisit } from '@/lib/schedule-map';
import { MapCanvas } from './maps';

/**
 * A drawer beside the schedule with a map of the appointments in the current day, week or month, and the unscheduled
 * visits while the unscheduled drawer is open. Each team member has a colour (see lib/schedule-map.ts); pointing at a
 * row in the list picks out its pin. Appointments without a pin are counted, with a way to place them (the property
 * page). Shown only when maps are set up.
 */
export function ScheduleMapDrawer({
  config,
  visits,
  assessments,
  unscheduled,
  period,
  linked,
  onClose,
}: {
  config: MapsConfig;
  visits: Visit[];
  assessments: Assessment[];
  unscheduled: Visit[] | null;
  period: string;
  /** Rows open their job or request; off for people who cannot open them (client name and address only). */
  linked: boolean;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const map = scheduleMap(
    {
      visits: visits as MapVisit[],
      assessments: assessments as MapAssessment[],
      unscheduled: (unscheduled ?? []) as MapVisit[],
    },
    (startAt, anytime) =>
      anytime
        ? `${date(startAt, { weekday: 'short', month: 'short', day: 'numeric' })}, anytime`
        : `${date(startAt, { weekday: 'short', month: 'short', day: 'numeric' })} ${time(startAt)}`,
  );
  const points = map.points.map((point) => ({
    id: point.id,
    latitude: point.latitude,
    longitude: point.longitude,
    label: point.label,
    color: point.color,
  }));
  return (
    <aside id="schedule-map-drawer" className="card schedule-map-drawer" aria-label="Map of appointments">
      <div className="unscheduled-drawer-head">
        <div>
          <h2>
            <MapPinned size={16} />
            Map
          </h2>
          <p>
            {period}
            {unscheduled ? ' and unscheduled visits' : ''}
          </p>
        </div>
        <button type="button" className="icon-button" aria-label="Close map" onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      {points.length ? (
        <MapCanvas config={config} points={points} highlighted={picked} label="Appointments on the map" />
      ) : (
        <p className="muted map-empty">No appointments here have a pin yet.</p>
      )}
      {map.missing > 0 && (
        <p className="field-note">
          {map.missing} {map.missing === 1 ? 'appointment has' : 'appointments have'} no pin yet: the address is still
          to be looked up, or it was not found. A pin can be placed on the property page.
        </p>
      )}
      {map.legend.length > 0 && (
        <ul className="map-legend" aria-label="Pin colours">
          {map.legend.map((row) => (
            <li key={row.name}>
              <i style={{ background: row.color }} />
              {row.name}
            </li>
          ))}
        </ul>
      )}
      {map.points.length > 0 && (
        <ol className="map-list">
          {map.points.map((point) => (
            <li
              key={point.id}
              className={picked === point.id ? 'picked' : ''}
              onMouseEnter={() => setPicked(point.id)}
              onMouseLeave={() => setPicked((current) => (current === point.id ? null : current))}
            >
              <i style={{ background: point.color }} />
              {linked && point.href ? (
                <Link
                  href={point.href}
                  onFocus={() => setPicked(point.id)}
                  onBlur={() => setPicked((current) => (current === point.id ? null : current))}
                >
                  {point.label}
                </Link>
              ) : (
                <span>{point.label}</span>
              )}
              <small>{point.who}</small>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
