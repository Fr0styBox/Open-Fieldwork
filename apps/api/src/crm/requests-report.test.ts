import assert from 'node:assert/strict';
import test from 'node:test';
import {
  answersByLabel,
  assessmentText,
  requestCell,
  requestsReportQuery,
  requestStatusLabels,
} from './requests-report';

test('Requests Report: assessment dates, answers by question and statuses', () => {
  assert.deepEqual(
    [
      assessmentText(null, 'Asia/Kolkata'),
      assessmentText({ startAt: null }, 'Asia/Kolkata'),
      assessmentText({ startAt: new Date('2026-11-02T20:00:00Z') }, 'Asia/Kolkata'),
    ],
    ['No assessment', 'Unscheduled', '2026-11-03'],
  );
  const answers = [
    { questionId: 'q1', section: 'About', label: 'How did you hear about us?', type: 'DROPDOWN', value: 'Friend' },
    { questionId: 'q2', section: 'About', label: 'Pets on site', type: 'CHECKBOX', value: true },
    { questionId: 'q3', section: 'Area', label: 'Lawn size', type: 'AREA', value: { length: 10, width: 4, unit: 'm' } },
    { questionId: 'q4', section: 'About', label: 'How did you hear about us?', type: 'SHORT_TEXT', value: 'Repeat' },
  ];
  assert.deepEqual(answersByLabel(answers), {
    'How did you hear about us?': 'Friend',
    'Pets on site': 'Yes',
    'Lawn size': '10 × 4 m',
  });
  assert.deepEqual([answersByLabel(null), answersByLabel('x')], [{}, {}]);
  assert.deepEqual(Object.values(requestStatusLabels), [
    'New',
    'Assessment scheduled',
    'Assessment completed',
    'Converted',
    'Archived',
  ]);
});

test('Request cells and filters', () => {
  const row = {
    statusLabel: 'Converted',
    assignedTo: ['Ana', 'Ben'],
    quoteNumbers: [7],
    jobNumbers: [12],
    answers: { 'Pets on site': 'Yes' },
    title: 'Hedges',
    assessment: 'Unscheduled',
  };
  const cell = (key: string) => requestCell(row as never, key);
  assert.deepEqual(
    [
      'status',
      'assignedTo',
      'quoteNumbers',
      'jobNumbers',
      'question:Pets on site',
      'question:Gate code',
      'title',
      'assessment',
    ].map(cell),
    ['Converted', 'Ana, Ben', '#7', '#12', 'Yes', null, 'Hedges', 'Unscheduled'],
  );
  assert.equal(requestsReportQuery.parse({}).dateField, 'CREATED');
  for (const query of [{ dateField: 'REQUESTED' }, { status: 'LOST' }, { salespersonId: 'x' }])
    assert.equal(requestsReportQuery.safeParse(query).success, false, JSON.stringify(query));
});
