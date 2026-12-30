import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canMarkLost,
  cardTask,
  freshness,
  quoteStage,
  requestStage,
  sortOpportunities,
  stageSince,
  taskLimit,
  boardColumns,
  cardColumn,
  stageSection,
  type CustomStage,
} from './pipeline-policy';

// The contract is docs/features/sales-pipeline.md.
test('requests and quotes map to the pipeline stages; closed ones leave the board', () => {
  assert.deepEqual(
    (
      ['NEW', 'UNSCHEDULED', 'TODAY', 'UPCOMING', 'OVERDUE', 'ASSESSMENT_COMPLETED', 'CONVERTED', 'ARCHIVED'] as const
    ).map(requestStage),
    [
      'NEW_REQUEST',
      'ASSESSMENT_UNSCHEDULED',
      'ASSESSMENT_SCHEDULED',
      'ASSESSMENT_SCHEDULED',
      'ASSESSMENT_SCHEDULED',
      'ASSESSMENT_COMPLETED',
      null,
      null,
    ],
  );
  assert.deepEqual(
    ['DRAFT', 'AWAITING_RESPONSE', 'CHANGES_REQUESTED', 'APPROVED', 'CONVERTED', 'ARCHIVED'].map(quoteStage),
    ['DRAFT_QUOTE', 'AWAITING_RESPONSE', 'CHANGES_REQUESTED', null, null, null],
  );
  assert.deepEqual(
    [canMarkLost('NEW_REQUEST'), canMarkLost('CHANGES_REQUESTED'), canMarkLost('DRAFT_QUOTE'), canMarkLost(null)],
    [true, true, false, false],
    'not from Draft quote',
  );
});

test('freshness is green under an hour and red over a day, and stage times use what each stage records', () => {
  const now = new Date('2026-10-16T12:00:00Z');
  const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
  assert.deepEqual(
    [freshness(ago(0.5), now), freshness(ago(1), now), freshness(ago(24), now), freshness(ago(24.01), now)],
    ['NEW', null, null, 'STALE'],
  );
  const at = {
    createdAt: ago(100),
    updatedAt: ago(1),
    assessmentCreatedAt: ago(50),
    assessmentCompletedAt: ago(10),
    sentAt: ago(20),
    changesRequestedAt: ago(5),
  };
  assert.deepEqual(
    (
      [
        'NEW_REQUEST',
        'ASSESSMENT_SCHEDULED',
        'ASSESSMENT_COMPLETED',
        'DRAFT_QUOTE',
        'AWAITING_RESPONSE',
        'CHANGES_REQUESTED',
      ] as const
    ).map((stage) => (now.getTime() - stageSince(stage, at).getTime()) / 3_600_000),
    [100, 50, 10, 100, 20, 5],
  );
  assert.equal(
    stageSince('AWAITING_RESPONSE', { createdAt: ago(9), updatedAt: ago(3) }).getTime(),
    ago(3).getTime(),
    'without a stage time, the last update',
  );
});

test('a card shows the open task due first, else the oldest, and flags it overdue', () => {
  const task = (id: string, dueOn: string | null, created: number, completed = false) => ({
    id,
    title: id,
    dueOn,
    completedAt: completed ? new Date() : null,
    createdAt: new Date(created),
  });
  assert.equal(
    cardTask(
      [
        task('late', '2026-10-20', 1),
        task('soon', '2026-10-18', 3),
        task('tie', '2026-10-18', 2),
        task('undated', null, 0),
        task('done', '2026-10-01', 0, true),
      ],
      '2026-10-16',
    )?.id,
    'tie',
    'earliest due; the first created on a tie',
  );
  assert.equal(cardTask([task('b', null, 5), task('a', null, 2)], '2026-10-16')?.id, 'a', 'no due dates: the oldest');
  assert.equal(cardTask([task('x', '2026-10-15', 1)], '2026-10-16')?.overdue, true);
  assert.equal(cardTask([task('x', '2026-10-16', 1)], '2026-10-16')?.overdue, false, 'due today is not overdue');
  assert.equal(cardTask([task('done', null, 1, true)], '2026-10-16'), null);
});

test('opportunities sort by time in stage, created date or value', () => {
  const item = (id: string, created: number, since: number, valueCents: number | null) => ({
    id,
    createdAt: new Date(created),
    stageSince: new Date(since),
    valueCents,
  });
  const items = [item('a', 10, 9, 5000), item('b', 30, 5, null), item('c', 20, 1, 9000)];
  assert.deepEqual(
    sortOpportunities(items, 'time_in_stage').map((row) => row.id),
    ['c', 'b', 'a'],
    'the longest in stage first',
  );
  assert.deepEqual(
    sortOpportunities(items, 'created').map((row) => row.id),
    ['b', 'c', 'a'],
    'newest first',
  );
  assert.deepEqual(
    sortOpportunities(items, 'value').map((row) => row.id),
    ['c', 'a', 'b'],
    'requests without a value last',
  );
});

test('an opportunity keeps at most five open and five completed tasks', () => {
  const open = Array.from({ length: 5 }, () => ({ completedAt: null })),
    done = Array.from({ length: 5 }, () => ({ completedAt: new Date() }));
  assert.match(taskLimit(open, 'open') ?? '', /5 open tasks/);
  assert.equal(taskLimit(open.slice(1), 'open'), null);
  assert.match(taskLimit([...open.slice(1), ...done], 'completed') ?? '', /5 completed tasks/);
  assert.equal(taskLimit(done.slice(1), 'completed'), null);
});

test('Columns follow their built-in stage, and system states win over a placement', () => {
  const custom: CustomStage[] = [
    { id: 'c2', name: 'Price check', section: 'QUOTE', afterStage: 'AWAITING_RESPONSE', position: 1 },
    { id: 'c1', name: 'Call back', section: 'REQUEST', afterStage: 'NEW_REQUEST', position: 0 },
    { id: 'c3', name: 'Site visit booked', section: 'QUOTE', afterStage: 'AWAITING_RESPONSE', position: 0 },
  ];
  assert.deepEqual(
    boardColumns(custom).map((column) => column.key),
    [
      'NEW_REQUEST',
      'c1',
      'ASSESSMENT_UNSCHEDULED',
      'ASSESSMENT_SCHEDULED',
      'ASSESSMENT_COMPLETED',
      'DRAFT_QUOTE',
      'AWAITING_RESPONSE',
      'c3',
      'c2',
      'CHANGES_REQUESTED',
    ],
  );
  assert.deepEqual([stageSection('ASSESSMENT_COMPLETED'), stageSection('DRAFT_QUOTE')], ['REQUEST', 'QUOTE']);
  const ids = new Set(['c1', 'c3']);
  assert.equal(
    cardColumn('NEW_REQUEST', { stageId: 'c1', systemStage: 'NEW_REQUEST' }, ids),
    'c1',
    'placed and still in the stage it was placed from',
  );
  assert.equal(
    cardColumn('ASSESSMENT_SCHEDULED', { stageId: 'c1', systemStage: 'NEW_REQUEST' }, ids),
    'ASSESSMENT_SCHEDULED',
    'a new built-in state wins',
  );
  assert.equal(
    cardColumn('NEW_REQUEST', { stageId: 'gone', systemStage: 'NEW_REQUEST' }, ids),
    'NEW_REQUEST',
    'a deleted stage leaves the card in its built-in stage',
  );
  assert.equal(cardColumn('DRAFT_QUOTE', null, ids), 'DRAFT_QUOTE');
});
