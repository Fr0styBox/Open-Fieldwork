import assert from 'node:assert/strict';
import test from 'node:test';
import {
  answerText,
  checkAnswers,
  contactErrors,
  contactInput,
  contactName,
  formInput,
  starterSections,
  type Section,
} from './request-form-policy';

// The contract is docs/features/request-forms.md.
const base = { title: 'Lawn care request', pages: true, active: true, isDefault: false, sections: starterSections() };

test('a form has unique keys, choice questions with distinct options, one lead-source question and an https redirect', () => {
  assert.equal(formInput.safeParse(base).success, true);
  const choice = (options?: string[]) => ({
    ...base,
    sections: [
      {
        id: 'extra',
        title: 'Extra',
        questions: [{ id: 'size', type: 'RADIO', label: 'Lawn size', required: true, ...(options ? { options } : {}) }],
      },
    ],
  });
  for (const [input, label] of [
    [choice(), 'a choice needs options'],
    [choice(['Small']), 'two options at least'],
    [choice(['Small', 'small']), 'options differ ignoring case'],
    [
      {
        ...base,
        sections: [
          { id: 'details', title: 'A', questions: [] },
          { id: 'details', title: 'B', questions: [] },
        ],
      },
      'unique keys',
    ],
    [
      {
        ...base,
        sections: [
          {
            id: 'x1x1',
            title: 'A',
            questions: [
              { id: 'hear', type: 'LEAD_SOURCE', label: 'How did you hear?', required: false },
              { id: 'hear2', type: 'LEAD_SOURCE', label: 'Again?', required: false },
            ],
          },
        ],
      },
      'one lead-source question',
    ],
    [
      {
        ...base,
        sections: [
          {
            id: 'x1x1',
            title: 'A',
            questions: [{ id: 'note', type: 'SHORT', label: 'Note', required: false, options: ['a', 'b'] }],
          },
        ],
      },
      'options only on choices',
    ],
    [{ ...base, confirmationUrl: 'http://example.invalid/thanks' }, 'https only'],
    [{ ...base, sections: [{ id: 'BAD KEY', title: 'A', questions: [] }] }, 'key format'],
  ] as const)
    assert.equal(formInput.safeParse(input).success, false, label);
  assert.equal(
    formInput.parse({ ...base, confirmationUrl: 'https://example.invalid/thanks', description: '  ' }).description,
    null,
  );
});

test('the contact section needs a name or company, the address, and an email or phone', () => {
  const contact = (value: object) => contactInput.parse(value);
  assert.deepEqual(
    contactErrors(
      contact({ firstName: 'Asha', lastName: 'Rao', email: 'asha@example.invalid', address: '1 Synthetic Way' }),
    ),
    {},
  );
  assert.deepEqual(
    contactErrors(contact({ companyName: 'Alder Works', phone: '+91 90000 00000', address: '1 Synthetic Way' })),
    {},
  );
  assert.deepEqual(Object.keys(contactErrors(contact({ firstName: 'Asha' }))).sort(), ['address', 'contact', 'name']);
  assert.deepEqual(
    Object.keys(contactErrors(contact({ companyName: 'A', address: 'x', email: 'not-an-email', phone: 'abc' }))).sort(),
    ['email', 'phone'],
  );
  assert.deepEqual(
    [
      contactName(contact({ firstName: 'Asha', lastName: 'Rao' })),
      contactName(contact({ firstName: 'Asha', lastName: 'Rao', companyName: 'Alder Works' })),
    ],
    ['Asha Rao', 'Alder Works'],
  );
});

test('answers follow their question types and the required flags, and unknown questions are refused', () => {
  const sections: Section[] = [
    {
      id: 'about',
      title: 'About the job',
      questions: [
        { id: 'summary', type: 'SHORT', label: 'Summary', required: true },
        { id: 'size', type: 'RADIO', label: 'Size', required: false, options: ['Small', 'Large'] },
        {
          id: 'extras',
          type: 'CHECKBOXES',
          label: 'Extras',
          required: false,
          options: ['Edging', 'Weeding', 'Leaves'],
        },
        { id: 'count', type: 'NUMBER', label: 'Trees', required: false },
        { id: 'area', type: 'AREA', label: 'Area', required: false },
        { id: 'pets', type: 'YES_NO', label: 'Pets?', required: false },
        { id: 'when', type: 'DATE', label: 'Date', required: false },
        { id: 'heard', type: 'LEAD_SOURCE', label: 'How did you hear about us?', required: false },
      ],
    },
  ];
  const sources = [{ id: 'src-google', name: 'Google' }];
  const good = checkAnswers(
    sections,
    {
      summary: '  Mow and edge  ',
      size: 'Large',
      extras: ['Leaves', 'Edging'],
      count: '3',
      area: { length: 10, width: 4, unit: 'm' },
      pets: false,
      when: '2026-11-02',
      heard: 'src-google',
    },
    sources,
  );
  assert.deepEqual(good.errors, {});
  assert.equal(good.leadSourceId, 'src-google');
  assert.deepEqual(
    good.snapshot.map((answer) => [answer.questionId, answerText(answer)]),
    [
      ['summary', 'Mow and edge'],
      ['size', 'Large'],
      ['extras', 'Edging, Leaves'],
      ['count', '3'],
      ['area', '10 × 4 m'],
      ['pets', 'No'],
      ['when', '2026-11-02'],
      ['heard', 'Google'],
    ],
  );
  const bad = checkAnswers(
    sections,
    {
      summary: '   ',
      size: 'Medium',
      extras: ['Edging', 'Edging'],
      count: 'lots',
      area: { length: 0, width: 4 },
      pets: 'no',
      when: '2026-02-30',
      heard: 'src-unknown',
      sneaky: 'x',
    },
    sources,
  );
  assert.deepEqual(Object.keys(bad.errors).sort(), [
    'area',
    'count',
    'extras',
    'heard',
    'pets',
    'size',
    'sneaky',
    'summary',
    'when',
  ]);
  assert.equal(checkAnswers(sections, {}, sources).errors.summary, 'This question is required');
  assert.match(checkAnswers(sections, { summary: 'x'.repeat(201) }, sources).errors.summary, /At most 200/);
});

test('An image question takes up to ten uploads with their tokens', () => {
  const sections: Section[] = [
    {
      id: 'photos',
      title: 'Photos',
      questions: [{ id: 'site', type: 'IMAGE', label: 'Photos of the area', required: true }],
    },
  ];
  assert.equal(formInput.safeParse({ ...base, sections }).success, true);
  assert.equal(
    formInput.safeParse({
      ...base,
      sections: [{ ...sections[0], questions: [{ ...sections[0].questions[0], options: ['a', 'b'] }] }],
    }).success,
    false,
    'no options on an image question',
  );
  const token = 'a'.repeat(64),
    image = (index: number) => ({ id: `cimage${String(index).padStart(20, '0')}`, token });
  const ok = checkAnswers(sections, { site: [image(1), image(2)] }, []);
  assert.deepEqual(ok.errors, {});
  assert.deepEqual(ok.images, [
    { questionId: 'site', ...image(1) },
    { questionId: 'site', ...image(2) },
  ]);
  assert.deepEqual(
    ok.snapshot[0].value,
    {
      images: [
        { id: image(1).id, fileName: '' },
        { id: image(2).id, fileName: '' },
      ],
    },
    'file names are filled from the uploads',
  );
  assert.equal(checkAnswers(sections, {}, []).errors.site, 'This question is required');
  for (const bad of [
    Array.from({ length: 11 }, (_, index) => image(index)),
    [image(1), image(1)],
    [{ id: image(1).id }],
    [{ ...image(1), token: 'short' }],
    ['not-an-image'],
    [{ ...image(1), extra: true }],
  ])
    assert.equal(
      checkAnswers(sections, { site: bad }, []).errors.site,
      'Add up to 10 images',
      JSON.stringify(bad).slice(0, 80),
    );
  assert.equal(
    answerText({
      type: 'IMAGE',
      value: {
        images: [
          { id: 'a', fileName: 'a.jpg' },
          { id: 'b', fileName: 'b.jpg' },
        ],
      },
    }),
    '2 images',
  );
  assert.equal(answerText({ type: 'IMAGE', value: { images: [{ id: 'a', fileName: 'a.jpg' }] } }), '1 image');
  assert.equal(
    answerText({ type: 'AREA', value: { length: 3, width: 4, unit: 'm' } }),
    '3 × 4 m',
    'areas still read as before',
  );
});
