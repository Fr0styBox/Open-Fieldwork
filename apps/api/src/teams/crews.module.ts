import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { office } from '../common/access';
import { RequirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { id, parse, patchOf } from '../common/validation';

type Tx = Prisma.TransactionClient;

/**
 * Named crews of team members. Choosing a crew when assigning work adds its members; the
 * schedule can be filtered by crew. A team member belongs to at most one crew. Visits keep their own assignees, so
 * changing a crew or deleting it never changes work already scheduled.
 */
const crewInput = z
  .object({ name: z.string().trim().min(1).max(80), memberIds: z.array(id).max(200).default([]) })
  .strict();
const crewUpdate = patchOf(crewInput).extend({ moveFromOtherCrews: z.boolean().default(false) });
const crewSelect = {
  id: true,
  name: true,
  createdAt: true,
  updatedAt: true,
  members: {
    select: { user: { select: { id: true, name: true, role: true, active: true } } },
    orderBy: { user: { name: 'asc' as const } },
  },
} as const;
const view = (crew: Prisma.CrewGetPayload<{ select: typeof crewSelect }>) => ({
  id: crew.id,
  name: crew.name,
  createdAt: crew.createdAt,
  updatedAt: crew.updatedAt,
  members: crew.members.map((member) => member.user),
});

/** Members must be active team members of the company; one already in another crew moves only when staff say so. */
async function checkMembers(
  tx: Tx,
  companyId: string,
  memberIds: string[],
  crewId: string | null,
  moveFromOtherCrews: boolean,
) {
  if (new Set(memberIds).size !== memberIds.length) throw new BadRequestException('Each team member can be added once');
  const users = await tx.user.findMany({
    where: { companyId, id: { in: memberIds } },
    select: {
      id: true,
      name: true,
      active: true,
      crewMembership: { select: { crew: { select: { id: true, name: true } } } },
    },
  });
  if (users.length !== memberIds.length) throw new BadRequestException('A team member was not found');
  const inactive = users.find((user) => !user.active);
  if (inactive) throw new BadRequestException(`${inactive.name} is deactivated and cannot join a crew`);
  const elsewhere = users.filter((user) => user.crewMembership && user.crewMembership.crew.id !== crewId);
  if (elsewhere.length && !moveFromOtherCrews)
    throw new ConflictException({
      message: `${elsewhere[0].name} is already in ${elsewhere[0].crewMembership!.crew.name}; a team member belongs to one crew`,
      userIds: elsewhere.map((user) => user.id),
    });
  return elsewhere;
}

@ApiTags('Crews')
@Controller('crews')
class CrewsController {
  constructor(private readonly db: PrismaService) {}

  /** Crews for assignment fields and the schedule filter (office users; everyone with the schedule can see who is assigned). */
  @Get() async list(@Req() req: AuthRequest) {
    office(req.actor);
    return (
      await this.db.crew.findMany({
        where: { companyId: req.actor.companyId },
        select: crewSelect,
        orderBy: { name: 'asc' },
      })
    ).map(view);
  }

  @RequirePermission({ schedule: 'EDIT_ALL' })
  @Post()
  create(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const input = parse(crewInput.extend({ moveFromOtherCrews: z.boolean().default(false) }), body);
    return this.db.serial(async (tx) => {
      const moved = await checkMembers(tx, req.actor.companyId, input.memberIds, null, input.moveFromOtherCrews);
      await tx.crewMember.deleteMany({
        where: { companyId: req.actor.companyId, userId: { in: moved.map((user) => user.id) } },
      });
      const crew = await tx.crew
        .create({
          data: {
            companyId: req.actor.companyId,
            name: input.name,
            members: { create: input.memberIds.map((userId) => ({ companyId: req.actor.companyId, userId })) },
          },
          select: crewSelect,
        })
        .catch(duplicateName);
      await record(tx, req.actor, 'crew.created', 'crew', crew.id, {
        name: crew.name,
        memberIds: input.memberIds,
        ...(moved.length ? { movedFrom: moved.map((user) => [user.id, user.crewMembership!.crew.id]) } : {}),
      });
      return view(crew);
    });
  }

  /** Renames a crew or replaces its members (an omitted field stays as it is); visits already scheduled keep their assignees. */
  @RequirePermission({ schedule: 'EDIT_ALL' })
  @Patch(':id')
  update(@Req() req: AuthRequest, @Param('id') crewId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(crewUpdate, body);
    return this.db.serial(async (tx) => {
      const crew = await tx.crew.findFirst({
        where: { id: crewId, companyId: req.actor.companyId },
        select: crewSelect,
      });
      if (!crew) throw new NotFoundException('Crew not found');
      const before = crew.members.map((member) => member.user.id);
      const memberIds = input.memberIds ?? before;
      const name = input.name ?? crew.name;
      const moved = input.memberIds
        ? await checkMembers(tx, req.actor.companyId, input.memberIds, crewId, input.moveFromOtherCrews)
        : [];
      await tx.crewMember.deleteMany({
        where: {
          companyId: req.actor.companyId,
          OR: [{ crewId, userId: { notIn: memberIds } }, { userId: { in: moved.map((user) => user.id) } }],
        },
      });
      const kept = new Set(before.filter((userId) => memberIds.includes(userId)));
      await tx.crewMember.createMany({
        data: memberIds
          .filter((userId) => !kept.has(userId))
          .map((userId) => ({ companyId: req.actor.companyId, crewId, userId })),
      });
      const updated = await tx.crew
        .update({ where: { id: crewId }, data: { name }, select: crewSelect })
        .catch(duplicateName);
      await record(tx, req.actor, 'crew.updated', 'crew', crewId, {
        ...(crew.name !== name ? { name: { from: crew.name, to: name } } : {}),
        added: memberIds.filter((userId) => !before.includes(userId)),
        removed: before.filter((userId) => !memberIds.includes(userId)),
        ...(moved.length ? { movedFrom: moved.map((user) => [user.id, user.crewMembership!.crew.id]) } : {}),
      });
      return view(updated);
    });
  }

  /** Deleting a crew removes only the crew; anyone assigned to a visit through it stays assigned. */
  @RequirePermission({ schedule: 'EDIT_ALL' })
  @Delete(':id')
  remove(@Req() req: AuthRequest, @Param('id') crewId: string) {
    office(req.actor);
    return this.db.serial(async (tx) => {
      const crew = await tx.crew.findFirst({
        where: { id: crewId, companyId: req.actor.companyId },
        select: crewSelect,
      });
      if (!crew) throw new NotFoundException('Crew not found');
      await tx.crew.delete({ where: { id: crewId } });
      await record(tx, req.actor, 'crew.deleted', 'crew', crewId, {
        name: crew.name,
        memberIds: crew.members.map((member) => member.user.id),
      });
      return { deleted: true };
    });
  }
}

function duplicateName(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
    throw new ConflictException('A crew with this name already exists');
  if (error instanceof Error && /Crew_company_name_key/.test(error.message))
    throw new ConflictException('A crew with this name already exists');
  throw error;
}

@Module({ controllers: [CrewsController] })
export class CrewsModule {}
