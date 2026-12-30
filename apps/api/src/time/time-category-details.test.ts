import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CATEGORY_ICONS,
  categoryDescription,
  categoryIcon,
  detailsAllowed,
  MAX_CATEGORY_DESCRIPTION,
} from './time-category-details';

// Categories and breaks.
test('descriptions are trimmed, blank clears them, and they are at most 200 characters', () => {
  assert.equal(categoryDescription.parse('  Servicing mowers and trimmers  '), 'Servicing mowers and trimmers');
  assert.equal(categoryDescription.parse('   '), null);
  assert.equal(categoryDescription.safeParse('x'.repeat(MAX_CATEGORY_DESCRIPTION)).success, true);
  assert.equal(categoryDescription.safeParse('x'.repeat(MAX_CATEGORY_DESCRIPTION + 1)).success, false);
});

test("icons come from Open Fieldwork's fixed set", () => {
  assert.equal(CATEGORY_ICONS.length, 12);
  for (const icon of CATEGORY_ICONS) assert.equal(categoryIcon.parse(icon), icon);
  const refused = categoryIcon.safeParse('rocket');
  assert.equal(refused.success, false);
  assert.equal(refused.error?.issues[0].message, 'Choose one of the activity icons');
});

test('only custom activities take a description or an icon', () => {
  assert.equal(detailsAllowed({ builtIn: false }, { description: 'x', icon: 'wrench' }), true);
  assert.equal(detailsAllowed({ builtIn: true }, { name: 'Desk work' } as { description?: unknown }), true);
  assert.equal(detailsAllowed({ builtIn: true }, { description: null }), false);
  assert.equal(detailsAllowed({ builtIn: true }, { icon: 'wrench' }), false);
});
