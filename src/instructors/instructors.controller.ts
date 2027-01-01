import {
  Body,
  Controller,
  Get,
  HttpCode,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { EmailVerifiedGuard } from '../auth/email-verified.guard';
import { SupabaseAuthGuard } from '../auth/supabase-auth.guard';
import { ViewAsReadable } from '../view-as/view-as.http';
import type { SupabaseJwtPayload } from '../auth/jwt-payload.interface';
import { BioDraftDto } from './dto/bio-draft.dto';
import { UpdateOwnInstructorProfileDto } from './dto/update-own-instructor-profile.dto';
import {
  InstructorCalendarStatus,
  InstructorProfile,
} from './instructors.types';
import { InstructorsService } from './instructors.service';
import {
  BioAiUsage,
  BioDraftResponse,
  BioDraftService,
} from './bio-draft.service';

/**
 * Self-service instructor profile endpoints (`/me/instructor`).
 *
 * Both routes require a valid Supabase JWT (SupabaseAuthGuard) AND a verified
 * email (EmailVerifiedGuard) — see INSTRUCTOR_LOGIN.md. Ownership is implicit:
 * everything is scoped to the JWT subject (`sub`), so a token can only ever
 * touch its own row.
 */
@Controller('me/instructor')
@UseGuards(SupabaseAuthGuard, EmailVerifiedGuard)
export class InstructorsController {
  constructor(
    private readonly instructors: InstructorsService,
    private readonly bioDrafts: BioDraftService,
  ) {}

  /**
   * T3.1 — Fetch the caller's profile. First verified call auto-creates a
   * `pending` row; subsequent calls return the same row (idempotent).
   */
  @Get()
  @ViewAsReadable()
  getMe(@CurrentUser() user: SupabaseJwtPayload): Promise<InstructorProfile> {
    if (user.view_as) {
      return this.instructors.getForUser(user.sub);
    }
    return this.instructors.getOrCreateForUser(
      user.sub,
      user.email ?? '',
      user.user_metadata,
    );
  }

  /**
   * T3.2 — Update the caller's profile. Allowed in every approval_status;
   * email is not part of the DTO so it cannot be changed here.
   */
  @Patch()
  updateMe(
    @CurrentUser() user: SupabaseJwtPayload,
    @Body() dto: UpdateOwnInstructorProfileDto,
  ): Promise<InstructorProfile> {
    return this.instructors.updateOwnProfile(user.sub, dto);
  }

  @Get('calendar')
  @ViewAsReadable()
  getCalendarStatus(
    @CurrentUser() user: SupabaseJwtPayload,
  ): Promise<InstructorCalendarStatus> {
    return this.instructors.getCalendarStatus(user.sub);
  }

  /** Remaining bio refine / translate requests in the rolling 24 h window. */
  @Get('bio/ai-usage')
  @ViewAsReadable()
  getBioAiUsage(@CurrentUser() user: SupabaseJwtPayload): Promise<BioAiUsage> {
    return this.bioDrafts.getUsage(user.sub);
  }

  /** Refine or translate a bio into both languages. Saves nothing. */
  @Post('bio/draft')
  @HttpCode(200)
  draftBio(
    @CurrentUser() user: SupabaseJwtPayload,
    @Body() dto: BioDraftDto,
  ): Promise<BioDraftResponse> {
    return this.bioDrafts.draft(user.sub, dto);
  }
}
