import {
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthRequest } from '../auth/auth.module';
import { office } from '../common/access';
import { RequirePermission } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { parse, patchOf } from '../common/validation';
import { normalizeLabel } from './contact-policy';

const labelSchema = z.object({ name: z.string().trim().min(1).max(100) }).strict();
const labelPatch = patchOf(labelSchema).extend({ active: z.boolean().optional() }).strict();
const listSchema = z
  .object({
    status: z.enum(['active', 'inactive', 'all']).default('active'),
    search: z.string().trim().max(100).optional(),
  })
  .strict();

@ApiTags('Client tags and lead sources')
@Controller()
export class LabelsController {
  constructor(private readonly db: PrismaService) {}

  @Get('tags') tags(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    const input = parse(listSchema, query);
    return this.db.tag.findMany({
      where: {
        companyId: req.actor.companyId,
        ...(input.status === 'all' ? {} : { active: input.status === 'active' }),
        ...(input.search ? { name: { contains: input.search, mode: 'insensitive' } } : {}),
      },
      orderBy: { name: 'asc' },
      include: { _count: { select: { clients: true } } },
    });
  }

  // Labels are client data, so changing them needs client editing (not just an office role).
  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Post('tags')
  @ApiBody({ schema: { $ref: '#/components/schemas/LabelInput' } })
  createTag(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const input = parse(labelSchema, body);
    return this.db.serial(async (tx) => {
      const normalizedName = normalizeLabel(input.name);
      if (
        await tx.tag.findUnique({
          where: {
            companyId_normalizedName: {
              companyId: req.actor.companyId,
              normalizedName,
            },
          },
        })
      )
        throw new ConflictException('A tag with this name already exists, including inactive tags');
      const result = await tx.tag.create({
        data: {
          name: input.name,
          normalizedName,
          companyId: req.actor.companyId,
        },
      });
      await record(tx, req.actor, 'tag.created', 'tag', result.id);
      return result;
    });
  }

  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Patch('tags/:id')
  @ApiBody({ schema: { $ref: '#/components/schemas/LabelPatch' } })
  updateTag(@Req() req: AuthRequest, @Param('id') tagId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(labelPatch, body);
    return this.db.serial(async (tx) => {
      const existing = await tx.tag.findFirst({
        where: { id: tagId, companyId: req.actor.companyId },
      });
      if (!existing) throw new NotFoundException('Tag not found');
      const normalizedName = input.name === undefined ? existing.normalizedName : normalizeLabel(input.name);
      if (
        await tx.tag.findFirst({
          where: {
            companyId: req.actor.companyId,
            normalizedName,
            id: { not: tagId },
          },
        })
      )
        throw new ConflictException('A tag with this name already exists');
      const result = await tx.tag.update({
        where: { id: tagId },
        data: { ...input, normalizedName },
      });
      await record(tx, req.actor, 'tag.updated', 'tag', tagId);
      return result;
    });
  }

  @Get('lead-sources') sources(@Req() req: AuthRequest, @Query() query: unknown) {
    office(req.actor);
    const input = parse(listSchema, query);
    return this.db.leadSource.findMany({
      where: {
        companyId: req.actor.companyId,
        ...(input.status === 'all' ? {} : { active: input.status === 'active' }),
        ...(input.search ? { name: { contains: input.search, mode: 'insensitive' } } : {}),
      },
      orderBy: { name: 'asc' },
      include: { _count: { select: { clients: true } } },
    });
  }

  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Post('lead-sources')
  @ApiBody({ schema: { $ref: '#/components/schemas/LabelInput' } })
  createSource(@Req() req: AuthRequest, @Body() body: unknown) {
    office(req.actor);
    const input = parse(labelSchema, body);
    return this.db.serial(async (tx) => {
      const normalizedName = normalizeLabel(input.name);
      if (
        await tx.leadSource.findUnique({
          where: {
            companyId_normalizedName: {
              companyId: req.actor.companyId,
              normalizedName,
            },
          },
        })
      )
        throw new ConflictException('A lead source with this name already exists, including inactive sources');
      const result = await tx.leadSource.create({
        data: {
          name: input.name,
          normalizedName,
          companyId: req.actor.companyId,
        },
      });
      await record(tx, req.actor, 'lead_source.created', 'leadSource', result.id);
      return result;
    });
  }

  @RequirePermission({ area: 'clients', level: 'EDIT' })
  @Patch('lead-sources/:id')
  @ApiBody({ schema: { $ref: '#/components/schemas/LabelPatch' } })
  updateSource(@Req() req: AuthRequest, @Param('id') sourceId: string, @Body() body: unknown) {
    office(req.actor);
    const input = parse(labelPatch, body);
    return this.db.serial(async (tx) => {
      const existing = await tx.leadSource.findFirst({
        where: { id: sourceId, companyId: req.actor.companyId },
      });
      if (!existing) throw new NotFoundException('Lead source not found');
      const normalizedName = input.name === undefined ? existing.normalizedName : normalizeLabel(input.name);
      if (
        await tx.leadSource.findFirst({
          where: {
            companyId: req.actor.companyId,
            normalizedName,
            id: { not: sourceId },
          },
        })
      )
        throw new ConflictException('A lead source with this name already exists');
      const result = await tx.leadSource.update({
        where: { id: sourceId },
        data: { ...input, normalizedName },
      });
      await record(tx, req.actor, 'lead_source.updated', 'leadSource', sourceId);
      return result;
    });
  }
}
