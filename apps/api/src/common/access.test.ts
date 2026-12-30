import assert from 'node:assert/strict';
import test from 'node:test';
import { nameAndAddressVisit } from './access';

test("A name-and-address user sees a visit's work, the client's name and the service address only", () => {
  const visit = {
    id: 'v1',
    status: 'SCHEDULED',
    startAt: new Date('2026-11-03T04:30:00Z'),
    taxBps: 1800,
    pricingCapturedAt: new Date(),
    pricingCustomized: true,
    assignments: [{ userId: 'u1' }],
    job: {
      id: 'j1',
      number: 7,
      title: 'Lawn care',
      status: 'ACTIVE',
      bookedAt: null,
      totalCents: 25000,
      client: { id: 'c1', name: 'Asha Rao', phone: '+91 90000 00000', email: 'asha@example.invalid' },
      property: {
        id: 'p1',
        name: 'Home',
        address: '12 Lane',
        city: 'Kochi',
        postalCode: '682001',
        accessNotes: 'Gate code 1234',
        taxId: 't1',
        clientId: 'c1',
        latitude: 9.93,
        longitude: 76.26,
        locationSource: 'MANUAL',
        locatedAt: new Date(),
        locationPlaceId: null,
      },
    },
  };
  const shown = nameAndAddressVisit(visit);
  assert.deepEqual(shown, {
    id: 'v1',
    status: 'SCHEDULED',
    startAt: visit.startAt,
    assignments: [{ userId: 'u1' }],
    job: {
      id: 'j1',
      number: 7,
      title: 'Lawn care',
      status: 'ACTIVE',
      bookedAt: null,
      client: { id: 'c1', name: 'Asha Rao' },
      property: {
        id: 'p1',
        name: 'Home',
        address: '12 Lane',
        city: 'Kochi',
        postalCode: '682001',
        latitude: 9.93,
        longitude: 76.26,
        locationSource: 'MANUAL',
      },
    },
  });
  assert.equal(
    nameAndAddressVisit({ ...visit, job: { ...visit.job, property: null } }).job.property,
    null,
    'a job without a property',
  );
});
