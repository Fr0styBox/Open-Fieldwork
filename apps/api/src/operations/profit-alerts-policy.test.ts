import assert from 'node:assert/strict';
import test from 'node:test';
import {
  alertLabel,
  belowAlert,
  DIGEST_LIMIT,
  digestDue,
  digestText,
  flagChanges,
  MARGIN_FLOOR_BPS,
  profitAlertView,
} from './profit-alerts-policy';

// The contract is docs/features/job-costing.md.
test('a margin is below the alert only when both are known and the margin is lower', () => {
  assert.equal(belowAlert(4999, 5000), true);
  assert.equal(belowAlert(5000, 5000), false, 'exactly at the alert is not below it');
  assert.equal(belowAlert(null, 5000), false, 'a job without a price has no margin');
  assert.equal(belowAlert(-100, null), false, 'no alert, no flag');
});

test("the job page label reads ('42% – 8pts below your 50% alert')", () => {
  assert.equal(alertLabel(4200, 5000), '42% – 8pts below your 50% alert');
  assert.equal(alertLabel(4250, 5000), '42.5% – 7.5pts below your 50% alert');
  assert.equal(alertLabel(-1234, 1550), '-12.34% – 27.84pts below your 15.5% alert');
  assert.deepEqual(profitAlertView(false, 4200, 5000), {
    thresholdBps: 5000,
    below: true,
    label: '42% – 8pts below your 50% alert',
  });
  assert.deepEqual(profitAlertView(false, 6000, 5000), { thresholdBps: 5000, below: false, label: null });
  assert.deepEqual(profitAlertView(false, null, 5000), { thresholdBps: 5000, below: false, label: null });
  assert.equal(profitAlertView(true, 100, 5000), null, 'recurring jobs are not covered by the alert');
  assert.equal(profitAlertView(false, 100, null), null, 'no alert set');
});

test('an evaluation raises new drops, keeps jobs still below without a new notice, and clears recoveries', () => {
  const flagged = new Set(['kept', 'recovered', 'gone']);
  const evaluated = [
    { jobId: 'new', marginBps: 3000 },
    { jobId: 'kept', marginBps: 1000 },
    { jobId: 'recovered', marginBps: 5000 },
    { jobId: 'fine', marginBps: 9000 },
    { jobId: 'unpriced', marginBps: null },
    { jobId: 'huge-loss', marginBps: -5_000_000_000 },
  ];
  assert.deepEqual(flagChanges(evaluated, flagged, 5000, true), {
    raise: [
      { jobId: 'new', marginBps: 3000 },
      { jobId: 'huge-loss', marginBps: MARGIN_FLOOR_BPS },
    ],
    keep: [{ jobId: 'kept', marginBps: 1000 }],
    clear: ['recovered', 'gone'],
  });
  assert.deepEqual(
    flagChanges(evaluated, flagged, 5000, false).clear,
    ['recovered'],
    'a partial evaluation leaves jobs it did not cover',
  );
  assert.deepEqual(
    flagChanges(evaluated, flagged, null, true),
    { raise: [], keep: [], clear: ['kept', 'recovered', 'gone'] },
    'turning the alert off clears every flag',
  );
});

test('the digest goes out once per local day from 08:00 while the alert is on', () => {
  assert.equal(digestDue('2026-10-17', 7, null, 5000), false);
  assert.equal(digestDue('2026-10-17', 8, null, 5000), true);
  assert.equal(digestDue('2026-10-17', 23, '2026-10-17', 5000), false, 'already sent today');
  assert.equal(digestDue('2026-10-18', 9, '2026-10-17', 5000), true);
  assert.equal(digestDue('2026-10-18', 9, '2026-10-17', null), false, 'the alert is off');
  assert.equal(digestDue('2026-10-18', 0, null, 5000, 0), true, 'the hour can be moved');
});

test('the digest lists each job with its label and link, up to a limit', () => {
  const job = (index: number) => ({
    id: `job-${index}`,
    number: index,
    title: `Patio ${index}`,
    clientName: 'Asha',
    marginBps: 4200,
  });
  const one = digestText({
    companyName: 'Greenway Gardens',
    thresholdBps: 5000,
    date: '2026-10-17',
    webOrigin: 'http://localhost:3100',
    jobs: [job(7)],
    recovered: 0,
  });
  assert.equal(one.subject, '1 job dropped below your 50% profit alert');
  assert.match(
    one.text,
    /^A job at Greenway Gardens dropped below your minimum profit threshold of 50% \(daily summary for 2026-10-17\)\./,
  );
  assert.match(
    one.text,
    /Job #7 – Patio 7 \(Asha\): 42% – 8pts below your 50% alert\nhttp:\/\/localhost:3100\/jobs\/job-7/,
  );
  assert.doesNotMatch(one.text, /recovered|more\./);
  const many = digestText({
    companyName: 'Greenway Gardens',
    thresholdBps: 5000,
    date: '2026-10-17',
    webOrigin: 'http://localhost:3100',
    jobs: Array.from({ length: DIGEST_LIMIT + 2 }, (_, index) => job(index + 1)),
    recovered: 1,
  });
  assert.equal(many.subject, `${DIGEST_LIMIT + 2} jobs dropped below your 50% profit alert`);
  assert.equal(many.text.match(/^Job #/gm)?.length, DIGEST_LIMIT);
  assert.match(many.text, /…and 2 more\. See the job profitability report\./);
  assert.match(many.text, /1 other job has since recovered\./);
});
