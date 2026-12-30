import assert from 'node:assert/strict';
import test from 'node:test';
import { removesLastAdministrator } from './user-policy';
test('last active administrator cannot lose access by role or activation change', () => {
  assert.equal(removesLastAdministrator({ role: 'ADMIN', active: true }, { role: 'FIELD' }, 1), true);
  assert.equal(removesLastAdministrator({ role: 'ADMIN', active: true }, { active: false }, 1), true);
  assert.equal(removesLastAdministrator({ role: 'ADMIN', active: true }, { role: 'ADMIN', active: true }, 1), false);
  assert.equal(removesLastAdministrator({ role: 'ADMIN', active: true }, { role: 'OFFICE' }, 2), false);
  assert.equal(removesLastAdministrator({ role: 'ADMIN', active: false }, { active: false }, 1), false);
  assert.equal(removesLastAdministrator({ role: 'FIELD', active: true }, { active: false }, 1), false);
});
