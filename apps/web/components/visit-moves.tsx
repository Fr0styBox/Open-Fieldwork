'use client';

import { useState } from 'react';
import { companyDateKey, date, getTimeZone, save, visitTimeRange, type Visit } from '@/lib/api';
import {
  dayDifference,
  moveProblems,
  movePayload,
  offsetLabel,
  shiftAll,
  validDate,
  type MoveRow,
} from '@/lib/visit-moves';
import { Button, Form, Modal } from './ui';

/** Move the selected visits of a one-off job to new dates, together or one by one. */
export function MoveVisitsDialog({
  jobId,
  visits,
  onClose,
  onMoved,
}: {
  jobId: string;
  visits: Visit[];
  onClose: () => void;
  onMoved: (moved: number) => void;
}) {
  const [sorted] = useState(() => [...visits].sort((a, b) => (a.startAt ?? '').localeCompare(b.startAt ?? '')));
  const [rows, setRows] = useState<MoveRow[]>(() =>
    sorted.map((visit) => ({
      visitId: visit.id,
      from: companyDateKey(visit.startAt!),
      to: companyDateKey(visit.startAt!),
    })),
  );
  const [offer, setOffer] = useState<number | null>(null);
  const today = companyDateKey(new Date());
  const problems = moveProblems(rows, today);
  const change = (index: number, value: string) => {
    setRows((current) => current.map((row, i) => (i === index ? { ...row, to: value } : row)));
    // Changing the first visit offers to move every selected visit by the same number of days.
    if (index === 0)
      setOffer(
        rows.length > 1 && validDate(value) && value !== rows[0].from ? dayDifference(rows[0].from, value) : null,
      );
  };
  return (
    <Modal title="Move visits" subtitle={`${rows.length} selected · dates in ${getTimeZone()}`} onClose={onClose}>
      <Form
        submitLabel="Update"
        onCancel={onClose}
        onSubmit={async () => {
          if (problems.length) throw new Error(problems[0]);
          const result = await save<{ moved: number }>(`jobs/${jobId}/visits/move`, movePayload(rows));
          onMoved(result.moved);
        }}
      >
        <div className="visit-moves">
          {rows.map((row, index) => {
            const visit = sorted[index];
            return (
              <div className="visit-move-row" key={row.visitId}>
                <div>
                  <strong>{date(visit.startAt!, { weekday: 'short', month: 'short', day: 'numeric' })}</strong>
                  <small>{visitTimeRange(visit)}</small>
                </div>
                <input
                  type="date"
                  aria-label={`New date for the visit on ${date(visit.startAt!, { month: 'short', day: 'numeric' })}`}
                  min={today}
                  value={row.to}
                  onChange={(event) => change(index, event.target.value)}
                />
                <small className="visit-move-offset">
                  {row.to !== row.from && validDate(row.to)
                    ? offsetLabel(dayDifference(row.from, row.to))
                    : 'Not moved'}
                </small>
              </div>
            );
          })}
        </div>
        {offer !== null && (
          <div className="info-note move-offer" role="status">
            <span>
              Move all {rows.length} visits {offsetLabel(offer)}?
            </span>
            <div className="action-group">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setRows((current) => current.map((row, i) => (i === 0 ? { ...row, to: row.from } : row)));
                  setOffer(null);
                }}
              >
                Dismiss
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setRows((current) => shiftAll(current, offer));
                  setOffer(null);
                }}
              >
                Move
              </Button>
            </div>
          </div>
        )}
        {problems[0] && problems[0] !== 'Change at least one date.' && (
          <p className="schedule-problem" role="status">
            {problems[0]}
          </p>
        )}
        <p className="confirm-copy">
          Each visit keeps its time, length, team and instructions. Client confirmations for moved visits are cleared,
          and appointment reminders follow the new times.
        </p>
      </Form>
    </Modal>
  );
}
