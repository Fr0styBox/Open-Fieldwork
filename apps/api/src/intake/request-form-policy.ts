import { z } from 'zod';
import { validLocalDate } from '../time/time-policy';
import { bookingInput } from './booking-policy';

/**
 * Request forms built from sections and typed questions, and what a public submission must contain. Contract:
 * docs/features/request-forms.md.
 */
// IMAGE: images the client uploads with the form (request-form-images.ts).
export const questionTypes = [
  'SHORT',
  'LONG',
  'SELECT',
  'MULTISELECT',
  'CHECKBOXES',
  'RADIO',
  'NUMBER',
  'AREA',
  'YES_NO',
  'DATE',
  'LEAD_SOURCE',
  'IMAGE',
] as const;
export type QuestionType = (typeof questionTypes)[number];
const choiceTypes = new Set<QuestionType>(['SELECT', 'MULTISELECT', 'CHECKBOXES', 'RADIO']);
export const LIMITS = { sections: 10, questions: 30, options: 20 } as const;
/** Up to 10 files, each under 10 MB (JPEG and PNG here; HEIC is not read yet). */
export const IMAGE_LIMITS = { files: 10, bytes: 10 * 1024 * 1024, types: ['image/jpeg', 'image/png'] } as const;

const key = z.string().regex(/^[a-z0-9]{4,24}$/, 'Use 4–24 lowercase letters or digits');
const label = (max: number) => z.string().trim().min(1).max(max);
const question = z
  .object({
    id: key,
    type: z.enum(questionTypes),
    label: label(200),
    help: z
      .string()
      .trim()
      .max(300)
      .optional()
      .transform((value) => value || undefined),
    required: z.boolean(),
    options: z.array(label(80)).max(LIMITS.options).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (choiceTypes.has(value.type)) {
      if (!value.options || value.options.length < 2)
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'A choice question needs at least two options',
          path: ['options'],
        });
      else if (new Set(value.options.map((option) => option.toLowerCase())).size !== value.options.length)
        context.addIssue({ code: z.ZodIssueCode.custom, message: 'Options must differ', path: ['options'] });
    } else if (value.options?.length)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Only choice questions have options',
        path: ['options'],
      });
  });
const section = z.object({ id: key, title: label(80), questions: z.array(question).max(LIMITS.questions) }).strict();
const url = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((value) => /^https:\/\//i.test(value), 'Use an https:// link');
export const formInput = z
  .object({
    title: label(120),
    description: z
      .string()
      .trim()
      .max(1000)
      .optional()
      .transform((value) => value || null),
    pages: z.boolean(),
    active: z.boolean(),
    isDefault: z.boolean(),
    sections: z.array(section).max(LIMITS.sections),
    confirmationTitle: z
      .string()
      .trim()
      .max(120)
      .optional()
      .transform((value) => value || null),
    confirmationMessage: z
      .string()
      .trim()
      .max(1000)
      .optional()
      .transform((value) => value || null),
    confirmationUrl: url
      .nullable()
      .optional()
      .transform((value) => value || null),
    /** Only clients whose postal code is in the company service area may submit. */
    serviceAreaOnly: z.boolean().optional().default(false),
    /** An assessment booking question; null keeps a request form. */
    booking: bookingInput.nullable().optional().default(null),
  })
  .strict()
  .superRefine((value, context) => {
    const ids = [
      ...value.sections.map((row) => row.id),
      ...value.sections.flatMap((row) => row.questions.map((item) => item.id)),
    ];
    if (new Set(ids).size !== ids.length)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Section and question keys must be unique',
        path: ['sections'],
      });
    if (value.sections.flatMap((row) => row.questions).filter((item) => item.type === 'LEAD_SOURCE').length > 1)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Ask how they heard about you once',
        path: ['sections'],
      });
  });
export type FormInput = z.infer<typeof formInput>;
export type Section = z.infer<typeof section>;
export type Question = z.infer<typeof question>;

/** The built-in contact section: a name or company, the address, and an email or phone. */
export const contactInput = z
  .object({
    firstName: z.string().trim().max(80).optional().default(''),
    lastName: z.string().trim().max(80).optional().default(''),
    companyName: z.string().trim().max(120).optional().default(''),
    email: z.string().trim().max(254).optional().default(''),
    phone: z.string().trim().max(40).optional().default(''),
    address: z.string().trim().max(200).optional().default(''),
    city: z.string().trim().max(80).optional().default(''),
    postalCode: z.string().trim().max(20).optional().default(''),
  })
  .strict();
export type Contact = z.infer<typeof contactInput>;
export function contactErrors(contact: Contact) {
  const errors: Record<string, string> = {};
  if (!(contact.firstName && contact.lastName) && !contact.companyName)
    errors.name = 'Enter a first and last name, or a company name';
  if (!contact.address) errors.address = 'Enter the service address';
  if (!contact.email && !contact.phone) errors.contact = 'Enter an email address or a phone number';
  if (contact.email && !z.string().email().safeParse(contact.email).success)
    errors.email = 'Enter a valid email address';
  if (contact.phone && !/^[+()\d\s.-]{5,40}$/.test(contact.phone)) errors.phone = 'Enter a valid phone number';
  return errors;
}
/** The client's display name: the company, or first and last name. */
export const contactName = (contact: Contact) =>
  contact.companyName || `${contact.firstName} ${contact.lastName}`.trim();
/** A new client keeps the form's name parts; a company given on the form is the primary name (commercial). */
export const contactNameParts = (contact: Contact) => ({
  name: contactName(contact),
  firstName: contact.firstName || null,
  lastName: contact.lastName || null,
  companyName: contact.companyName || null,
  companyNamePrimary: !!contact.companyName,
});

export type Answer = {
  questionId: string;
  section: string;
  label: string;
  type: QuestionType;
  value:
    | string
    | number
    | boolean
    | string[]
    | { length: number; width: number; unit: string }
    | { images: { id: string; fileName: string }[] };
};
/** An image answer as the browser sends it: the upload and the token it was given when the upload began. */
export type ImageClaim = { questionId: string; id: string; token: string };
const imageChoice = z
  .object({ id: z.string().regex(/^[a-z0-9]{20,40}$/), token: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();
const present = (value: unknown) =>
  value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && value.length === 0);

/**
 * Checks answers against the form: unknown questions are refused, required ones must be answered, and each type keeps
 * its shape and bounds. Returns the errors by question and, when there are none, the snapshot kept with the request.
 */
export function checkAnswers(
  sections: Section[],
  answers: Record<string, unknown>,
  leadSources: { id: string; name: string }[],
) {
  const errors: Record<string, string> = {};
  const questions = sections.flatMap((row) => row.questions.map((item) => ({ ...item, section: row.title })));
  const known = new Set(questions.map((item) => item.id));
  for (const id of Object.keys(answers)) if (!known.has(id)) errors[id] = 'Unknown question';
  const snapshot: Answer[] = [];
  const images: ImageClaim[] = [];
  let leadSourceId: string | null = null;
  for (const item of questions) {
    const raw = answers[item.id];
    if (!present(raw)) {
      if (item.required) errors[item.id] = 'This question is required';
      continue;
    }
    const fail = (message: string) => {
      errors[item.id] = message;
    };
    let value: Answer['value'] | undefined;
    switch (item.type) {
      case 'SHORT':
      case 'LONG': {
        const max = item.type === 'SHORT' ? 200 : 5000;
        if (typeof raw !== 'string' || raw.trim().length > max) {
          fail(`At most ${max} characters`);
          break;
        }
        if (!raw.trim()) {
          if (item.required) fail('This question is required');
          break;
        }
        value = raw.trim();
        break;
      }
      case 'SELECT':
      case 'RADIO':
        if (typeof raw !== 'string' || !item.options!.includes(raw)) fail('Choose one of the options');
        else value = raw;
        break;
      case 'MULTISELECT':
      case 'CHECKBOXES':
        if (
          !Array.isArray(raw) ||
          raw.some((option) => typeof option !== 'string' || !item.options!.includes(option)) ||
          new Set(raw).size !== raw.length
        )
          fail('Choose from the options');
        else value = item.options!.filter((option) => raw.includes(option));
        break;
      case 'NUMBER': {
        const number = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
        if (!Number.isFinite(number) || Math.abs(number) > 1e9) fail('Enter a number');
        else value = number;
        break;
      }
      case 'AREA': {
        const area = raw as { length?: unknown; width?: unknown; unit?: unknown };
        const length = Number(area?.length),
          width = Number(area?.width),
          unit = typeof area?.unit === 'string' ? area.unit.trim() : '';
        if (!(length > 0 && width > 0 && length <= 1e6 && width <= 1e6) || unit.length > 20)
          fail('Enter a length and width above zero');
        else value = { length, width, unit };
        break;
      }
      case 'YES_NO':
        if (typeof raw !== 'boolean') fail('Choose yes or no');
        else value = raw;
        break;
      case 'DATE':
        if (typeof raw !== 'string' || !validLocalDate(raw)) fail('Choose a date');
        else value = raw;
        break;
      case 'IMAGE': {
        // The uploads are checked against the database when the request is created (their form, question and token).
        const parsed = z.array(imageChoice).min(1).max(IMAGE_LIMITS.files).safeParse(raw);
        if (!parsed.success || new Set(parsed.data.map((image) => image.id)).size !== parsed.data.length) {
          fail(`Add up to ${IMAGE_LIMITS.files} images`);
          break;
        }
        images.push(...parsed.data.map((image) => ({ questionId: item.id, ...image })));
        value = { images: parsed.data.map((image) => ({ id: image.id, fileName: '' })) };
        break;
      }
      case 'LEAD_SOURCE': {
        const source = leadSources.find((row) => row.id === raw);
        if (!source) fail('Choose one of the options');
        else {
          value = source.name;
          leadSourceId = source.id;
        }
        break;
      }
    }
    if (value !== undefined && !errors[item.id])
      snapshot.push({ questionId: item.id, section: item.section, label: item.label, type: item.type, value });
  }
  return { errors, snapshot, images, leadSourceId };
}

/** An answer as text, for the request page and the notification. */
export function answerText(answer: Pick<Answer, 'type' | 'value'>) {
  const value = answer.value;
  if (Array.isArray(value)) return value.join(', ');
  if (value && typeof value === 'object' && 'images' in value)
    return `${value.images.length} ${value.images.length === 1 ? 'image' : 'images'}`;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value && typeof value === 'object' && 'length' in value)
    return `${value.length} × ${value.width}${value.unit ? ` ${value.unit}` : ''}`;
  return String(value);
}

/** A form starts with a service details section; the contact section is built in. */
export const starterSections = (): Section[] => [
  {
    id: 'details',
    title: 'Service details',
    questions: [
      {
        id: 'describe',
        type: 'LONG',
        label: 'Please provide as much information as you can',
        help: undefined,
        required: false,
      },
      { id: 'when', type: 'DATE', label: 'Preferred date', help: undefined, required: false },
    ],
  },
];
