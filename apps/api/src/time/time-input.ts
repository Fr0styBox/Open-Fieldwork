import { z } from 'zod';
import { date, id, optionalText } from '../common/validation';
import { validLocalDate } from './time-policy';
export const version = z.number().int().min(1);
export const key = z.string().trim().min(8).max(150);
export const calendarDate = z
  .string()
  .refine(validLocalDate, 'Expected calendar date YYYY-MM-DD between 1900 and 2200');
const activity = {
  userId: id.optional(),
  categoryId: id.optional(),
  jobId: id.nullable().optional(),
  visitId: id.nullable().optional(),
  assessmentId: id.nullable().optional(),
  note: optionalText,
};
export const manualInput = z
  .object({ ...activity, startedAt: date, endedAt: date, idempotencyKey: key.optional() })
  .strict();
/** A timer started, switched or stopped offline sends the time it was tapped on the device. */
/** A Break timer may have a length (minutes) for its reminder; null or absent is no reminder. */
export const breakMinutesInput = z.number().int().min(1).max(240).nullable();
/** GPS waypoints: the browser's location when the timer starts or stops, if the company records it. */
export const locationInput = z
  .object({
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
    accuracyMeters: z.number().finite().positive().max(100000),
    capturedAt: date,
  })
  .strict();
export const startInput = z
  .object({
    ...activity,
    idempotencyKey: key,
    expectedActiveId: id.nullable(),
    clientAt: date.optional(),
    breakMinutes: breakMinutesInput.optional(),
    location: locationInput.optional(),
  })
  .strict();
export const stopInput = z
  .object({ idempotencyKey: key, clientAt: date.optional(), location: locationInput.optional() })
  .strict();
export const editInput = z
  .object({ ...activity, version, startedAt: date.optional(), endedAt: date.optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 1, 'Provide an edit');
export const deleteInput = z.object({ version, idempotencyKey: key }).strict();
export const reviewInput = z
  .object({
    userIds: z
      .array(id)
      .min(1)
      .max(100)
      .refine((v) => new Set(v).size === v.length, 'Duplicate employee'),
    throughDate: calendarDate,
    idempotencyKey: key,
  })
  .strict();
export type ActivityInput = z.infer<typeof startInput> | z.infer<typeof manualInput>;
