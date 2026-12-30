import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasTracking, leadSourceName, trackingInput, utmFields } from './link-tracking';

test('Clients Report: link tags are trimmed, blank ones dropped, unknown or long ones refused', () => {
  assert.deepEqual(
    trackingInput.parse({ source: ' facebook ', medium: '', campaign: 'summer_sale' }),
    { source: 'facebook', medium: undefined, campaign: 'summer_sale' },
    'absent tags stay absent',
  );
  for (const invalid of [{ source: 'x'.repeat(201) }, { gclid: 'abc' }, { source: 5 }])
    assert.equal(trackingInput.safeParse(invalid).success, false, JSON.stringify(invalid).slice(0, 30));
  assert.equal(hasTracking(trackingInput.parse({ source: '  ' })), false);
  assert.equal(hasTracking(undefined), false);
  assert.deepEqual(utmFields({ source: 'facebook', content: 'blue_banner' }), {
    utmSource: 'facebook',
    utmMedium: null,
    utmCampaign: null,
    utmTerm: null,
    utmContent: 'blue_banner',
  });
});

test('A lead source named from utm_source fits the lead source form (100 characters)', () => {
  assert.equal(leadSourceName('  Website  '), 'Website');
  assert.equal(leadSourceName(`${'a'.repeat(99)} b`).length, 99, 'trimmed after the cut');
});
