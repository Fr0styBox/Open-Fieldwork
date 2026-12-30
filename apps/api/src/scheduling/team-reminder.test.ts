import assert from 'node:assert/strict';
import test from 'node:test';
import { TEAM_REMINDER_MINUTES, teamReminderField, teamReminderLabel, teamReminderPayload } from './team-reminder';

test('Team reminder: only the offered choices, or none', () => {
  assert.deepEqual(
    TEAM_REMINDER_MINUTES.map((minutes) => teamReminderField.parse(minutes)),
    [0, 30, 60, 120, 300, 1440],
  );
  assert.equal(teamReminderField.parse(null), null);
  assert.equal(teamReminderField.parse(undefined), undefined);
  for (const value of [45, -30, 2880, 1.5, '60', true])
    assert.equal(teamReminderField.safeParse(value).success, false, String(value));
  assert.match(
    teamReminderField.safeParse(45).error!.issues[0].message,
    /^Choose a team reminder at the start or 30 minutes, 1, 2, 5 or 24 hours before$/,
  );
});

test("Reminder wording and the queued event's shape", () => {
  assert.deepEqual(TEAM_REMINDER_MINUTES.map(teamReminderLabel), [
    'at the start',
    '30 minutes before',
    '1 hour before',
    '2 hours before',
    '5 hours before',
    '24 hours before',
  ]);
  assert.equal(
    teamReminderPayload.safeParse({ kind: 'VISIT', id: 'v1', startAt: '2026-11-02T04:30:00.000Z', minutesBefore: 60 })
      .success,
    true,
  );
  assert.equal(
    teamReminderPayload.safeParse({ kind: 'VISIT', id: 'v1', startAt: 'tomorrow', minutesBefore: 60 }).success,
    false,
  );
  assert.equal(
    teamReminderPayload.safeParse({ kind: 'JOB', id: 'v1', startAt: '2026-11-02T04:30:00.000Z', minutesBefore: 60 })
      .success,
    false,
  );
  assert.equal(
    teamReminderPayload.safeParse({
      kind: 'VISIT',
      id: 'v1',
      startAt: '2026-11-02T04:30:00.000Z',
      minutesBefore: 60,
      extra: 1,
    }).success,
    false,
  );
});
