import { BadRequestException, Body, Controller, HttpCode, Module, NotFoundException, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthRequest } from '../auth/auth.module';
import { office } from '../common/access';
import { RequirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { date as instant, id, parse } from '../common/validation';
import { readHours, readMemberHours } from '../intake/booking-policy';
import { MapsModule } from '../maps/maps.module';
import { MAX_MATRIX_SIDE, MapsProviderError } from '../maps/maps-provider';
import { MapsService } from '../maps/maps.service';
import { addDays, localMidnight, validLocalDate } from '../time/time-policy';
import {
  driveTotal,
  findSlots,
  FIND_STEPS,
  fitFor,
  MAX_FIND_MINUTES,
  startTimes,
  workingHours,
  type Booked,
  type Drives,
  type Fit,
  type MemberDay,
} from './availability-policy';

const unique = (ids: string[]) => new Set(ids).size === ids.length;
const people = z.array(id).max(20).refine(unique, 'Duplicate team member');
const findInput = z
  .object({
    from: z.string().refine(validLocalDate, 'A date as YYYY-MM-DD'),
    days: z.number().int().min(1).max(7).default(1),
    minutes: z.number().int().min(15).max(MAX_FIND_MINUTES),
    step: z.union([z.literal(FIND_STEPS[0]), z.literal(FIND_STEPS[1]), z.literal(FIND_STEPS[2])]).default(30),
    userIds: people.default([]),
    propertyId: id.optional(),
    exceptVisitId: id.optional(),
    exceptAssessmentId: id.optional(),
  })
  .strict();
const feasibilityInput = z
  .object({
    startAt: instant,
    endAt: instant,
    userIds: z.array(id).min(1).max(20).refine(unique, 'Duplicate team member'),
    propertyId: id.optional(),
    exceptVisitId: id.optional(),
    exceptAssessmentId: id.optional(),
  })
  .strict();

/** Whether drive time was part of the answer, and if not, why. */
export type DriveState = 'ON' | 'OFF' | 'NO_PROPERTY' | 'NO_PIN' | 'UNAVAILABLE' | 'PARTIAL';
const open = { in: ['SCHEDULED', 'IN_PROGRESS'] as ('SCHEDULED' | 'IN_PROGRESS')[] };
const pinned = (
  property:
    { id: string; latitude: number | null; longitude: number | null; locationSource: string | null } | null | undefined,
) =>
  property &&
  property.latitude !== null &&
  property.longitude !== null &&
  (property.locationSource === 'MANUAL' || property.locationSource === 'GEOCODED')
    ? { id: property.id, latitude: property.latitude, longitude: property.longitude }
    : null;
const pinSelect = { id: true, latitude: true, longitude: true, locationSource: true } as const;

/**
 * When team members are free for an appointment, and whether a chosen time fits each of them. Drive times come from
 * the maps provider between the appointment's property and each member's neighbouring appointments, two small
 * matrices per answer, never stored.
 */
@ApiTags('Schedule')
@Controller('schedule')
export class AvailabilityController {
  constructor(
    private readonly db: PrismaService,
    private readonly maps: MapsService,
  ) {}

  @RequirePermission({ schedule: 'EDIT_ALL' })
  @Post('find-a-time')
  @HttpCode(200)
  @ApiOperation({ summary: 'Times team members are free for an appointment, with drive time when maps are set up' })
  async find(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const input = parse(findInput, body);
    const dates = Array.from({ length: input.days }, (_, index) => addDays(input.from, index));
    const context = await this.load(req.actor, input.userIds, dates, input.propertyId, input);
    const now = Date.now();
    const days = dates.map((date) => {
      const members = context.members.map((member) => context.dayOf(member, date));
      const times = startTimes(date, context.timeZone, members, input.minutes, input.step, now);
      const slots = findSlots(members, times, input.minutes, context.drives, input.userIds);
      const known = slots
        .flatMap((slot) => slot.members.map((row) => row.driveSeconds))
        .filter((value): value is number => value !== null);
      // The shortest drive is "best" only when the drives differ; equal drives single nothing out.
      const best = known.length && Math.min(...known) < Math.max(...known) ? Math.min(...known) : null;
      return {
        date,
        members: members.map((member) => ({
          id: member.id,
          name: member.name,
          hours: member.hours && { startAt: new Date(member.hours.start), endAt: new Date(member.hours.end) },
        })),
        slots: slots.map((slot) => ({
          startAt: new Date(slot.start),
          endAt: new Date(slot.end),
          members: slot.members.map((row) => ({
            id: row.id,
            name: context.names.get(row.id)!,
            driveSeconds: row.driveSeconds,
            ...legs(row.fit),
            best: best !== null && row.driveSeconds === best,
          })),
        })),
      };
    });
    return { timeZone: context.timeZone, driveTimes: context.driveState, days };
  }

  @RequirePermission({ schedule: 'EDIT_ALL' })
  @Post('feasibility')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Whether a chosen time fits each chosen team member: available, unavailable or unfeasible (drive time)',
  })
  async feasibility(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const input = parse(feasibilityInput, body),
      companyId = req.actor.companyId;
    const start = Date.parse(input.startAt),
      end = Date.parse(input.endAt);
    if (!(end > start) || end - start > MAX_FIND_MINUTES * 60_000)
      throw new BadRequestException('The appointment must end after it starts, within 12 hours');
    const timeZone = (await this.db.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } }))
      .timeZone;
    // The local dates the appointment touches (its neighbours are read for each).
    const dates = [
      ...new Set(
        [new Date(start), new Date(end - 1)].map((at) =>
          new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at),
        ),
      ),
    ];
    const context = await this.load(req.actor, input.userIds, dates, input.propertyId, input);
    const date = dates[0];
    return {
      driveTimes: context.driveState,
      members: context.members.map((member) => {
        const fit = fitFor(context.dayOf(member, date), start, end, context.drives);
        return {
          id: member.id,
          name: member.name,
          status: fit.status,
          ...(fit.status === 'AVAILABLE' ? {} : { reason: fit.reason }),
          ...(fit.status === 'UNAVAILABLE' && fit.conflict ? { conflict: fit.conflict } : {}),
          ...legs(fit),
          driveSeconds: driveTotal(fit),
        };
      }),
    };
  }

  /** The members, their working hours and timed work on these dates, and the drives to and from the property. */
  private async load(
    actor: { id: string; companyId: string },
    userIds: string[],
    dates: string[],
    propertyId: string | undefined,
    except: { exceptVisitId?: string; exceptAssessmentId?: string },
  ) {
    const companyId = actor.companyId;
    const company = await this.db.company.findUniqueOrThrow({
      where: { id: companyId },
      select: { timeZone: true, businessHours: true },
    });
    const users = await this.db.user.findMany({
      where: { companyId, active: true, ...(userIds.length ? { id: { in: userIds } } : {}) },
      select: { id: true, name: true, bookingHours: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: 100,
    });
    if (userIds.length && users.length !== userIds.length) throw new BadRequestException('Invalid assignee');
    const target = propertyId
      ? await this.db.property.findFirst({ where: { id: propertyId, companyId }, select: pinSelect })
      : null;
    if (propertyId && !target) throw new NotFoundException('Property not found');
    const ids = users.map((user) => user.id);
    const from = localMidnight(dates[0], company.timeZone),
      to = localMidnight(addDays(dates[dates.length - 1], 1), company.timeZone);
    const timed = {
      companyId,
      anytime: false,
      status: open,
      startAt: { lt: to },
      endAt: { gt: from },
      assignments: { some: { userId: { in: ids } } },
    };
    const [visits, assessments, tasks, events] = await Promise.all([
      this.db.visit.findMany({
        where: { ...timed, ...(except.exceptVisitId ? { id: { not: except.exceptVisitId } } : {}) },
        select: {
          id: true,
          startAt: true,
          endAt: true,
          assignments: { select: { userId: true } },
          job: { select: { title: true, property: { select: pinSelect } } },
        },
      }),
      this.db.requestAssessment.findMany({
        where: { ...timed, ...(except.exceptAssessmentId ? { id: { not: except.exceptAssessmentId } } : {}) },
        select: {
          id: true,
          startAt: true,
          endAt: true,
          assignments: { select: { userId: true } },
          request: { select: { title: true, property: { select: pinSelect } } },
        },
      }),
      this.db.scheduleTask.findMany({
        where: {
          companyId,
          anytime: false,
          completedAt: null,
          startAt: { lt: to },
          endAt: { gt: from },
          assignments: { some: { userId: { in: ids } } },
        },
        select: { id: true, title: true, startAt: true, endAt: true, assignments: { select: { userId: true } } },
      }),
      // A timed event keeps the whole team busy (as for online booking).
      this.db.scheduleEvent.findMany({
        where: { companyId, anytime: false, startAt: { lt: to }, endAt: { gt: from } },
        select: { id: true, title: true, startAt: true, endAt: true },
      }),
    ]);
    const places = new Map<string, { latitude: number; longitude: number }>();
    const booked = new Map<string, Booked[]>(ids.map((userId) => [userId, []]));
    const add = (userIdsOf: string[], row: Booked, pin: ReturnType<typeof pinned>) => {
      if (pin) places.set(pin.id, pin);
      for (const userId of userIdsOf) booked.get(userId)?.push(row);
    };
    for (const visit of visits) {
      const pin = pinned(visit.job.property);
      add(
        visit.assignments.map((row) => row.userId),
        {
          id: visit.id,
          kind: 'VISIT',
          title: visit.job.title,
          start: visit.startAt!.getTime(),
          end: visit.endAt!.getTime(),
          place: pin?.id ?? null,
        },
        pin,
      );
    }
    for (const row of assessments) {
      const pin = pinned(row.request.property);
      add(
        row.assignments.map((item) => item.userId),
        {
          id: row.id,
          kind: 'ASSESSMENT',
          title: `Assessment: ${row.request.title}`,
          start: row.startAt!.getTime(),
          end: row.endAt!.getTime(),
          place: pin?.id ?? null,
        },
        pin,
      );
    }
    for (const task of tasks)
      add(
        task.assignments.map((row) => row.userId),
        {
          id: task.id,
          kind: 'TASK',
          title: task.title,
          start: task.startAt!.getTime(),
          end: task.endAt!.getTime(),
          place: null,
        },
        null,
      );
    for (const event of events)
      add(
        ids,
        {
          id: event.id,
          kind: 'EVENT',
          title: event.title,
          start: event.startAt!.getTime(),
          end: event.endAt!.getTime(),
          place: null,
        },
        null,
      );
    const { drives, driveState } = await this.drives(actor, target, places);
    const business = readHours(company.businessHours);
    const names = new Map(users.map((user) => [user.id, user.name]));
    const members = users.map((user) => ({ id: user.id, name: user.name, own: readMemberHours(user.bookingHours) }));
    return {
      timeZone: company.timeZone,
      drives,
      driveState,
      names,
      members,
      /** One member's day: working hours on `date` and their timed work on all the dates read, so neighbours across midnight count. */
      dayOf: (
        member: { id: string; name: string; own: ReturnType<typeof readMemberHours> },
        date: string,
      ): MemberDay => ({
        id: member.id,
        name: member.name,
        hours: workingHours(date, company.timeZone, member.own, business),
        booked: booked.get(member.id) ?? [],
      }),
    };
  }

  /** Two small matrices: from each neighbouring place to the property, and from the property to each. Never stored. */
  private async drives(
    actor: { id: string; companyId: string },
    target: { id: string; latitude: number | null; longitude: number | null; locationSource: string | null } | null,
    places: Map<string, { latitude: number; longitude: number }>,
  ): Promise<{ drives: Drives | null; driveState: DriveState }> {
    const provider = this.maps.provider;
    if (!provider || !provider.capabilities.driveTimes) return { drives: null, driveState: 'OFF' };
    if (!target) return { drives: null, driveState: 'NO_PROPERTY' };
    const here = pinned(target);
    if (!here) return { drives: null, driveState: 'NO_PIN' };
    const others = [...places.entries()].filter(([key]) => key !== here.id);
    const asked = others.slice(0, MAX_MATRIX_SIDE);
    const from = new Map<string, number | null>([[here.id, 0]]),
      to = new Map<string, number | null>([[here.id, 0]]);
    if (asked.length) {
      try {
        const points = asked.map(([, point]) => point);
        const [inbound, outbound] = await Promise.all([
          provider.driveTimes(points, [here]),
          provider.driveTimes([here], points),
        ]);
        for (const leg of inbound) from.set(asked[leg.originIndex][0], leg.seconds);
        for (const leg of outbound) to.set(asked[leg.destinationIndex][0], leg.seconds);
        await this.db.serial((tx) =>
          record(tx, actor, 'maps.drive_times', 'property', here.id, {
            provider: provider.name,
            places: asked.length,
            elements: asked.length * 2,
          }),
        );
      } catch (error) {
        if (!(error instanceof MapsProviderError)) throw error;
        return { drives: null, driveState: 'UNAVAILABLE' };
      }
    }
    const drives: Drives = { from: (place) => from.get(place) ?? null, to: (place) => to.get(place) ?? null };
    return { drives, driveState: others.length > asked.length ? 'PARTIAL' : 'ON' };
  }
}

/** The drives on either side of a fit, for the answer. */
function legs(fit: Fit) {
  if (fit.status === 'UNAVAILABLE') return { previous: null, next: null };
  return { previous: fit.previous, next: fit.next };
}

@Module({ imports: [MapsModule], controllers: [AvailabilityController] })
export class AvailabilityModule {}
