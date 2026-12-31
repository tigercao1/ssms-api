import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { SupabaseAuthGuard } from '../auth/supabase-auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { SessionOnly } from '../auth/session-only.decorator';
import type { SupabaseJwtPayload } from '../auth/jwt-payload.interface';
import { toActor } from '../audit/admin-actor';
import { NON_ASCII_NAMES_HEADER, TOTAL_COUNT_HEADER } from '../config/cors';
import { UpdateInstructorProfileDto } from '../instructors/dto/update-instructor-profile.dto';
import type { InstructorProfile } from '../instructors/instructors.types';
import { CreateSeasonDto, UpdateSeasonDto } from '../seasons/dto/season.dto';
import { type AdminSeason, SeasonsService } from '../seasons/seasons.service';
import { AdminService } from './admin.service';
import {
  AdminInstructorListRecord,
  AdminInstructorRecord,
  CurrentUserRoleRecord,
  DeletedReferenceRecord,
  InstructorStageCounts,
  ListInstructorsFilter,
  REFERENCE_SLUG_TO_TABLE,
  ReferenceRecord,
  ReferenceSlug,
  ReferenceUsage,
  UserRoleRecord,
} from './admin.types';
import { CreateReferenceDto } from './dto/create-reference.dto';
import { UpdateReferenceDto } from './dto/update-reference.dto';
import {
  InstructorFiltersQueryDto,
  ListInstructorsQueryDto,
} from './dto/list-instructors-query.dto';
import { UpdateActivationDto } from './dto/update-activation.dto';
import { UpdateApprovalStatusDto } from './dto/update-approval-status.dto';
import { UpdateDisplayOrderDto } from './dto/update-display-order.dto';
import { UpdateInstructorTypeDto } from './dto/update-instructor-type.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { Roles, RolesGuard } from './roles.guard';

function instructorFilter(
  query: InstructorFiltersQueryDto,
): ListInstructorsFilter {
  return {
    status: query.status,
    isActive: query.active,
    calendarConnected: query.calendarConnected,
    q: query.q,
    stages: query.stage,
    onboarding: query.onboarding,
    instructorType: query.instructorType,
  };
}

function parseReferenceSlug(type: string): ReferenceSlug {
  if (!(type in REFERENCE_SLUG_TO_TABLE)) {
    throw new BadRequestException(
      `Unknown reference type '${type}'. Expected one of: ` +
        Object.keys(REFERENCE_SLUG_TO_TABLE).join(', '),
    );
  }
  return type as ReferenceSlug;
}

/**
 * Admin surface (`/admin/*`). Every route requires a valid Supabase JWT
 * (SupabaseAuthGuard) AND `app_metadata.role === 'admin'` (RolesGuard) — see
 * ADMIN_ROLE_PLAN.md. Non-admins get 403 (T6.1).
 */
@Controller('admin')
@UseGuards(SupabaseAuthGuard, RolesGuard)
@Roles('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly seasons: SeasonsService,
  ) {}

  /** T6.3 — list instructors of every status, optional `?status=`/`?stage=`/`?active=`/`?calendarConnected=`. */
  @Get('instructors')
  async listInstructors(
    @Query() query: ListInstructorsQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AdminInstructorListRecord[]> {
    const { instructors, total } = await this.admin.listInstructors(
      instructorFilter(query),
      query.page,
      query.limit,
    );
    res.setHeader(TOTAL_COUNT_HEADER, String(total));
    return instructors;
  }

  @Get('instructors/stage-counts')
  instructorStageCounts(): Promise<InstructorStageCounts> {
    return this.admin.instructorStageCounts();
  }

  @Get('instructors/export.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async exportInstructors(
    @Query() query: InstructorFiltersQueryDto,
    @CurrentUser() user: SupabaseJwtPayload,
    @Res({ passthrough: true }) res: Response,
    @Headers('user-agent') userAgent?: string,
  ): Promise<string> {
    const file = await this.admin.exportInstructors(
      instructorFilter(query),
      toActor(user, userAgent),
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.filename}"`,
    );
    res.setHeader(NON_ASCII_NAMES_HEADER, String(file.nonAsciiNames));
    return file.body;
  }

  /** Single instructor core record (admin detail). */
  @Get('instructors/:id')
  getInstructor(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<AdminInstructorRecord> {
    return this.admin.getInstructor(id);
  }

  @Get('instructors/:id/profile')
  getInstructorProfile(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<InstructorProfile> {
    return this.admin.getInstructorProfile(id);
  }

  /** T6.4 — approve / reject a pending instructor, or re-approve a rejected one. */
  @Patch('instructors/:id/approval')
  setApproval(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateApprovalStatusDto,
    @CurrentUser() user: SupabaseJwtPayload,
    @Headers('user-agent') userAgent?: string,
  ): Promise<AdminInstructorRecord> {
    return this.admin.setApprovalStatus(
      id,
      dto.approvalStatus,
      dto.reason,
      toActor(user, userAgent),
    );
  }

  /** T6.5 — activate / deactivate (deactivation hides from the public API). */
  @Patch('instructors/:id/activation')
  setActivation(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateActivationDto,
    @CurrentUser() user: SupabaseJwtPayload,
    @Headers('user-agent') userAgent?: string,
  ): Promise<AdminInstructorRecord> {
    return this.admin.setActive(id, dto.isActive, toActor(user, userAgent));
  }

  @Patch('instructors/:id/display-order')
  setDisplayOrder(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateDisplayOrderDto,
    @CurrentUser() user: SupabaseJwtPayload,
    @Headers('user-agent') userAgent?: string,
  ): Promise<AdminInstructorRecord> {
    return this.admin.setDisplayOrder(
      id,
      dto.displayOrder,
      toActor(user, userAgent),
    );
  }

  @Patch('instructors/:id/type')
  setInstructorType(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateInstructorTypeDto,
    @CurrentUser() user: SupabaseJwtPayload,
    @Headers('user-agent') userAgent?: string,
  ): Promise<AdminInstructorRecord> {
    return this.admin.setInstructorType(
      id,
      dto.instructorType,
      toActor(user, userAgent),
    );
  }

  @Get('users/:id/role')
  getUserRole(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<CurrentUserRoleRecord> {
    return this.admin.getUserRole(id);
  }

  /** v1.x — promote / demote a user (sets server-only `app_metadata.role`). */
  @Patch('users/:id/role')
  @SessionOnly()
  setUserRole(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateRoleDto,
    @CurrentUser() user: SupabaseJwtPayload,
    @Headers('user-agent') userAgent?: string,
  ): Promise<UserRoleRecord> {
    return this.admin.setUserRole(id, dto.role, toActor(user, userAgent));
  }

  /** T6.6 — full edit of any instructor's profile (reuses instructor update). */
  @Patch('instructors/:id')
  updateProfile(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateInstructorProfileDto,
  ): Promise<InstructorProfile> {
    return this.admin.updateProfile(id, dto);
  }

  @Get('reference/seasons')
  listSeasons(): Promise<AdminSeason[]> {
    return this.seasons.adminList();
  }

  @Post('reference/seasons')
  addSeason(
    @Body() dto: CreateSeasonDto,
    @CurrentUser() user: SupabaseJwtPayload,
    @Headers('user-agent') userAgent?: string,
  ): Promise<AdminSeason> {
    return this.seasons.create(dto, toActor(user, userAgent));
  }

  @Patch('reference/seasons/:key')
  updateSeason(
    @Param('key') key: string,
    @Body() dto: UpdateSeasonDto,
    @CurrentUser() user: SupabaseJwtPayload,
    @Headers('user-agent') userAgent?: string,
  ): Promise<AdminSeason> {
    return this.seasons.update(key, dto, toActor(user, userAgent));
  }

  @Delete('reference/seasons/:key')
  deleteSeason(
    @Param('key') key: string,
    @CurrentUser() user: SupabaseJwtPayload,
    @Headers('user-agent') userAgent?: string,
  ): Promise<AdminSeason> {
    return this.seasons.remove(key, toActor(user, userAgent));
  }

  /** T6.7 — add a reference (lookup) row of the given `:type` slug. */
  @Post('reference/:type')
  addReference(
    @Param('type') type: string,
    @Body() dto: CreateReferenceDto,
  ): Promise<ReferenceRecord> {
    if (!(type in REFERENCE_SLUG_TO_TABLE)) {
      throw new BadRequestException(
        `Unknown reference type '${type}'. Expected one of: ` +
          Object.keys(REFERENCE_SLUG_TO_TABLE).join(', '),
      );
    }
    return this.admin.addReference(type as ReferenceSlug, dto);
  }

  @Get('reference/:type')
  listReferences(@Param('type') type: string): Promise<ReferenceRecord[]> {
    return this.admin.listReferences(parseReferenceSlug(type));
  }

  @Patch('reference/:type/:id')
  updateReference(
    @Param('type') type: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateReferenceDto,
    @CurrentUser() user: SupabaseJwtPayload,
    @Headers('user-agent') userAgent?: string,
  ): Promise<ReferenceRecord> {
    return this.admin.updateReference(
      parseReferenceSlug(type),
      id,
      dto,
      toActor(user, userAgent),
    );
  }

  @Get('reference/:type/:id/usage')
  getReferenceUsage(
    @Param('type') type: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ReferenceUsage> {
    return this.admin.getReferenceUsage(parseReferenceSlug(type), id);
  }

  @Delete('reference/:type/:id')
  deleteReference(
    @Param('type') type: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: SupabaseJwtPayload,
    @Headers('user-agent') userAgent?: string,
  ): Promise<DeletedReferenceRecord> {
    return this.admin.deleteReference(
      parseReferenceSlug(type),
      id,
      toActor(user, userAgent),
    );
  }
}
