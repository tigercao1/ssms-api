import { Controller, Get, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { EmailVerifiedGuard } from '../auth/email-verified.guard';
import type { SupabaseJwtPayload } from '../auth/jwt-payload.interface';
import { SupabaseAuthGuard } from '../auth/supabase-auth.guard';
import { MeWaiverLinkService, type WaiverLink } from './me-waiver-link.service';

/** `GET /me/students/waiver-link`: the caller's personal waiver link code, created on first request. */
@Controller('me/students/waiver-link')
@UseGuards(SupabaseAuthGuard, EmailVerifiedGuard)
export class MeWaiverLinkController {
  constructor(private readonly links: MeWaiverLinkService) {}

  @Get()
  get(@CurrentUser() user: SupabaseJwtPayload): Promise<WaiverLink> {
    return this.links.waiverLink(user.sub);
  }
}
