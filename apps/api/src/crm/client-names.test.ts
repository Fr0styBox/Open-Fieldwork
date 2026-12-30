import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { emptyParts, nameFromParts, namePartsInput, resolveName } from './client-names';

const parts = z.object(namePartsInput).strict();

test('The name is the company when it is primary, else the first and last name, else the company', () => {
  assert.equal(
    nameFromParts({ firstName: 'Asha', lastName: 'Rao', companyName: 'Alder Works', companyNamePrimary: false }),
    'Asha Rao',
  );
  assert.equal(
    nameFromParts({ firstName: 'Asha', lastName: 'Rao', companyName: 'Alder Works', companyNamePrimary: true }),
    'Alder Works',
  );
  assert.equal(
    nameFromParts({ firstName: null, lastName: 'Rao', companyName: null, companyNamePrimary: false }),
    'Rao',
  );
  assert.equal(
    nameFromParts({ firstName: null, lastName: null, companyName: 'Alder Works', companyNamePrimary: false }),
    'Alder Works',
  );
  assert.equal(nameFromParts({ ...emptyParts }), null);
  // Parts are trimmed; an empty one clears it.
  assert.deepEqual(parts.parse({ firstName: '  Asha ', lastName: '', companyName: null }), {
    firstName: 'Asha',
    lastName: null,
    companyName: null,
  });
  assert.throws(() => parts.parse({ firstName: 'x'.repeat(201) }));
  assert.throws(() => parts.parse({ title: 'SIR' }));
});

test('A new client takes a name or its parts, not both, and the parts must name someone', () => {
  assert.deepEqual(resolveName({ name: 'Asha Rao' }), { name: 'Asha Rao' });
  assert.deepEqual(resolveName({ title: 'MS', firstName: 'Asha', lastName: 'Rao', companyName: 'Alder Works' }), {
    title: 'MS',
    firstName: 'Asha',
    lastName: 'Rao',
    companyName: 'Alder Works',
    companyNamePrimary: false,
    name: 'Asha Rao',
  });
  assert.equal(
    resolveName({ companyName: 'Alder Works', companyNamePrimary: true, firstName: 'Asha' }).name,
    'Alder Works',
  );
  for (const input of [
    {},
    { name: 'Asha', firstName: 'Asha' },
    { title: 'MR' as const, companyName: 'Alder Works' },
    { firstName: 'Asha', companyNamePrimary: true },
    { companyNamePrimary: false },
  ])
    assert.throws(() => resolveName(input), BadRequestException, JSON.stringify(input));
});

test('Changes merge with the current parts; a single name cannot replace them', () => {
  const legacy = { ...emptyParts, name: 'Asha Rao' };
  assert.deepEqual(resolveName({ name: 'Asha R.' }, legacy), { name: 'Asha R.' });
  assert.deepEqual(resolveName({}, legacy), {});
  assert.equal(
    resolveName({ firstName: 'Asha', lastName: 'Rao' }, legacy).name,
    'Asha Rao',
    'parts replace a single name',
  );
  const current = { ...emptyParts, firstName: 'Asha', lastName: 'Rao', companyName: 'Alder Works', name: 'Asha Rao' };
  assert.deepEqual(resolveName({ companyNamePrimary: true }, current), {
    title: null,
    firstName: 'Asha',
    lastName: 'Rao',
    companyName: 'Alder Works',
    companyNamePrimary: true,
    name: 'Alder Works',
  });
  assert.equal(resolveName({ firstName: null, lastName: null }, current).name, 'Alder Works');
  assert.throws(() => resolveName({ name: 'Someone' }, current), BadRequestException);
  assert.throws(
    () => resolveName({ firstName: null, lastName: null, companyName: null }, current),
    BadRequestException,
  );
  assert.throws(
    () => resolveName({ companyName: null }, { ...current, companyNamePrimary: true, name: 'Alder Works' }),
    BadRequestException,
  );
});
