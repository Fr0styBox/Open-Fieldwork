import assert from 'node:assert/strict';
import test from 'node:test';
import { starterDraft } from './legal-drafts';
import {
  createInput,
  draftInput,
  inEffect,
  kindOfSlug,
  LEGAL_KINDS,
  LEGAL_SLUGS,
  placeholdersIn,
  publishInput,
  publishProblems,
} from './legal-policy';

// Versioned legal documents.
test('each document has a public address and a title; unknown addresses are refused', () => {
  assert.deepEqual(
    LEGAL_KINDS.map((kind) => LEGAL_SLUGS[kind]),
    ['privacy-policy', 'client-hub-terms', 'data-retention-policy'],
  );
  for (const kind of LEGAL_KINDS) assert.equal(kindOfSlug(LEGAL_SLUGS[kind]), kind);
  for (const slug of ['', 'terms', 'PRIVACY-POLICY', 'privacy-policy/1']) assert.equal(kindOfSlug(slug), null);
});

test('inputs: a draft names its revision; effective dates are real days; nothing else is accepted', () => {
  assert.deepEqual(createInput.parse({ kind: 'PRIVACY_POLICY', startFrom: 'STARTER' }), {
    kind: 'PRIVACY_POLICY',
    startFrom: 'STARTER',
  });
  for (const invalid of [
    { kind: 'COOKIE_POLICY', startFrom: 'BLANK' },
    { kind: 'PRIVACY_POLICY' },
    { kind: 'PRIVACY_POLICY', startFrom: 'BLANK', publish: true },
  ])
    assert.equal(createInput.safeParse(invalid).success, false, JSON.stringify(invalid));
  assert.deepEqual(draftInput.parse({ revision: 2, title: '  Privacy Policy ', changeSummary: '  ' }), {
    revision: 2,
    title: 'Privacy Policy',
    changeSummary: null,
  });
  assert.deepEqual(draftInput.parse({ revision: 1, effectiveDate: null }), { revision: 1, effectiveDate: null });
  for (const invalid of [
    { title: 'x' },
    { revision: 0 },
    { revision: 1, title: ' ' },
    { revision: 1, body: 'x'.repeat(60001) },
    { revision: 1, effectiveDate: '2026-02-30' },
    { revision: 1, status: 'PUBLISHED' },
  ])
    assert.equal(draftInput.safeParse(invalid).success, false, JSON.stringify(invalid).slice(0, 60));
  assert.equal(publishInput.safeParse({ revision: 3, effectiveDate: '2026-11-01' }).success, true);
  for (const invalid of [
    { revision: 3 },
    { revision: 3, effectiveDate: '1 Nov 2026' },
    { revision: 3, effectiveDate: '2026-11-01', effectiveAt: 'now' },
  ])
    assert.equal(publishInput.safeParse(invalid).success, false, JSON.stringify(invalid));
});

test('placeholders in double square brackets, including an unclosed one, stop publishing', () => {
  assert.deepEqual(placeholdersIn('[[Legal name]] at [[Business address]], [[Legal name]]'), [
    '[[Legal name]]',
    '[[Business address]]',
  ]);
  assert.deepEqual(placeholdersIn('Plain text with [single brackets] and [1] references'), []);
  assert.deepEqual(placeholdersIn('Started [[but never closed'), ['[' + '[']);
  assert.deepEqual(placeholdersIn('Title', 'Body [[Contact email]]'), ['[[Contact email]]']);
});

test('a version takes effect today or later, never before the previous one, and only when its text is complete', () => {
  const ready = { title: 'Privacy Policy', body: 'Finished text' };
  assert.deepEqual(publishProblems(ready, '2026-10-20', '2026-10-20', null), []);
  assert.deepEqual(
    publishProblems(ready, '2026-11-01', '2026-10-20', '2026-11-01'),
    [],
    'the same day as the previous version',
  );
  assert.deepEqual(publishProblems(ready, '2026-10-19', '2026-10-20', null), ['EFFECTIVE_DATE_PAST']);
  assert.deepEqual(publishProblems(ready, '2026-10-25', '2026-10-20', '2026-11-01'), ['EFFECTIVE_BEFORE_PREVIOUS']);
  assert.deepEqual(publishProblems({ title: 'Privacy Policy', body: '  ' }, '2026-10-20', '2026-10-20', null), [
    'EMPTY_TEXT',
  ]);
  assert.deepEqual(publishProblems({ title: '[[Title]]', body: 'Text' }, '2026-10-20', '2026-10-20', null), [
    'PLACEHOLDERS_LEFT',
  ]);
});

test('the version in effect is the latest effective one on or before today; later ones are scheduled', () => {
  const rows = [
    { version: 1, effectiveDate: '2026-10-01' },
    { version: 2, effectiveDate: '2026-10-20' },
    { version: 3, effectiveDate: '2026-10-20' },
    { version: 4, effectiveDate: '2026-12-01' },
    { version: 5, effectiveDate: '2027-01-01' },
  ];
  const today = inEffect(rows, '2026-10-20');
  assert.equal(today.current?.version, 3, 'the higher version wins on the same day');
  assert.deepEqual(
    today.earlier.map((row) => row.version),
    [2, 1],
  );
  assert.equal(today.upcoming?.version, 4);
  assert.deepEqual(
    today.scheduled.map((row) => row.version),
    [4, 5],
  );
  assert.equal(inEffect(rows, '2026-09-30').current, null, 'nothing is in effect before the first effective date');
  assert.equal(inEffect(rows, '2026-12-01').current?.version, 4, 'a scheduled version takes effect on its day');
  assert.equal(inEffect([], '2026-10-20').current, null);
});

test('starter drafts describe Open Fieldwork and leave every business and legal detail as a placeholder', () => {
  for (const kind of LEGAL_KINDS) {
    const draft = starterDraft(kind);
    const placeholders = placeholdersIn(draft.title, draft.body);
    assert.ok(placeholders[0]?.startsWith('[[Review note:'), `${kind} starts with the review note`);
    assert.ok(
      placeholders.some((item) => item.includes('Legal name of your business')),
      `${kind} names no business`,
    );
    assert.ok(placeholders.length >= 4, `${kind} has placeholders to complete`);
    assert.deepEqual(
      publishProblems(draft, '2026-10-20', '2026-10-20', null),
      ['PLACEHOLDERS_LEFT'],
      `${kind} cannot be published as it is`,
    );
    // Nothing invented: no email address, web address, phone number, year, currency or named law or regulator.
    const outside = draft.body.replace(/\[\[[^\]]*\]\]/g, '');
    assert.doesNotMatch(outside, /@|https?:|www\.|\+?\d[\d ()-]{6,}|\b(19|20)\d{2}\b|₹|\$|€|\bAED\b|\bINR\b/, kind);
    assert.doesNotMatch(outside, /\b(GDPR|DPDP|CCPA|PDPL|HIPAA|ISO ?27001|SOC ?2|Act|Regulation)\b/, kind);
    assert.doesNotMatch(outside, /\b\d+ (days|months|years)\b/, `${kind} states no retention period`);
    assert.ok(draft.body.length < 10000);
  }
  assert.match(starterDraft('CLIENT_HUB_TERMS').body, /accept it before you approve, confirm, pay or request anything/);
  assert.match(starterDraft('DATA_RETENTION_POLICY').body, /voided\) rather than deleted/);
});
