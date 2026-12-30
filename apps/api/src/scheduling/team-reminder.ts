import { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';

/**
 * (the signed-in assessment form's team reminder: none, at start, or 30 minutes, 1, 2, 5 or 24 hours before): a visit
 * or assessment can email its assigned team before its start. The worker queues the reminder once it is due, one per
 * appointment and start time (the database refuses a second), so a new time gets its own reminder and a changed
 * setting applies to reminders not yet queued. Anytime and unscheduled work has no start to remind before. The email
 * goes through the outbox and re-checks the appointment when it is sent.
 */
export const TEAM_REMINDER_MINUTES = [0, 30, 60, 120, 300, 1440] as const;
/** A reminder is still worth sending this long after the start (a worker that was stopped, or "at start"). */
export const TEAM_REMINDER_GRACE_MS = 15 * 60_000;
export const teamReminderField = z
  .number()
  .int()
  .refine(
    (minutes) => (TEAM_REMINDER_MINUTES as readonly number[]).includes(minutes),
    'Choose a team reminder at the start or 30 minutes, 1, 2, 5 or 24 hours before',
  )
  .nullable()
  .optional();
export const teamReminderPayload = z
  .object({
    kind: z.enum(['VISIT', 'ASSESSMENT', 'TASK']),
    id: z.string().min(1).max(100),
    startAt: z.string().datetime(),
    minutesBefore: z.number().int(),
  })
  .strict();

/** "at the start", "30 minutes before", "1 hour before", "24 hours before". */
export function teamReminderLabel(minutes: number) {
  if (minutes === 0) return 'at the start';
  if (minutes < 60) return `${minutes} minutes before`;
  const hours = minutes / 60;
  return `${hours} ${hours === 1 ? 'hour' : 'hours'} before`;
}

type DueReminder = {
  kind: 'VISIT' | 'ASSESSMENT' | 'TASK';
  id: string;
  companyId: string;
  startAt: Date;
  minutes: number;
};
type Db = PrismaClient | Prisma.TransactionClient;

/** Scheduled, timed visits and assessments whose reminder is due now and not yet queued for this start. */
export function dueTeamReminders(db: Db, now: Date, companyId?: string, limit = 50) {
  const since = new Date(now.getTime() - TEAM_REMINDER_GRACE_MS);
  const company = (alias: Prisma.Sql) =>
    companyId ? Prisma.sql`AND ${alias}."companyId" = ${companyId}` : Prisma.empty;
  const queued = (
    kind: string,
    alias: Prisma.Sql,
  ) => Prisma.sql`NOT EXISTS (SELECT 1 FROM "OutboxEvent" e WHERE e.type = 'team.reminder'
    AND e.payload->>'kind' = ${kind} AND e.payload->>'id' = ${alias}.id
    AND e.payload->>'startAt' = to_char(${alias}."startAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`;
  return db.$queryRaw<DueReminder[]>`
    SELECT * FROM (
      SELECT 'VISIT' AS kind, v.id, v."companyId", v."startAt", v."teamReminderMinutes" AS minutes FROM "Visit" v
      WHERE v."teamReminderMinutes" IS NOT NULL AND v.status = 'SCHEDULED' AND NOT v.anytime AND v."startAt" IS NOT NULL
        AND v."startAt" > ${since} AND v."startAt" - make_interval(mins => v."teamReminderMinutes") <= ${now}
        ${company(Prisma.sql`v`)} AND ${queued('VISIT', Prisma.sql`v`)}
      UNION ALL
      SELECT 'ASSESSMENT' AS kind, a.id, a."companyId", a."startAt", a."teamReminderMinutes" AS minutes FROM "RequestAssessment" a
      WHERE a."teamReminderMinutes" IS NOT NULL AND a.status = 'SCHEDULED' AND NOT a.anytime AND a."startAt" IS NOT NULL
        AND a."startAt" > ${since} AND a."startAt" - make_interval(mins => a."teamReminderMinutes") <= ${now}
        ${company(Prisma.sql`a`)} AND ${queued('ASSESSMENT', Prisma.sql`a`)}
      UNION ALL
      -- Open, timed schedule tasks.
      SELECT 'TASK' AS kind, t.id, t."companyId", t."startAt", t."teamReminderMinutes" AS minutes FROM "ScheduleTask" t
      WHERE t."teamReminderMinutes" IS NOT NULL AND t."completedAt" IS NULL AND NOT t.anytime
        AND t."startAt" > ${since} AND t."startAt" - make_interval(mins => t."teamReminderMinutes") <= ${now}
        ${company(Prisma.sql`t`)} AND ${queued('TASK', Prisma.sql`t`)}
    ) due ORDER BY "startAt", id LIMIT ${Prisma.raw(String(Math.max(1, Math.trunc(limit))))}`;
}

/** Queues the due reminders; another worker queuing the same one first is not an error. Returns how many were queued. */
export async function queueDueTeamReminders(db: PrismaClient, now = new Date(), companyId?: string) {
  let queued = 0;
  for (const due of await dueTeamReminders(db, now, companyId)) {
    try {
      await db.outboxEvent.create({
        data: {
          companyId: due.companyId,
          type: 'team.reminder',
          payload: { kind: due.kind, id: due.id, startAt: due.startAt.toISOString(), minutesBefore: due.minutes },
        },
      });
      queued++;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue;
      throw error;
    }
  }
  return queued;
}
