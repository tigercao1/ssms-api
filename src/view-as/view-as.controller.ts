import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Roles, RolesGuard } from '../admin/roles.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { EmailVerifiedGuard } from '../auth/email-verified.guard';
import type { SupabaseJwtPayload } from '../auth/jwt-payload.interface';
import { SessionOnly } from '../auth/session-only.decorator';
import { SupabaseAuthGuard } from '../auth/supabase-auth.guard';
import {
  EndViewAsQueryDto,
  StartViewAsDto,
  ViewAsAllowedQueryDto,
} from './dto/view-as.dto';
import { ViewAsExit } from './view-as.http';
import { type StartedViewAs, ViewAsService } from './view-as.service';

@Controller('admin/view-as')
@UseGuards(SupabaseAuthGuard, EmailVerifiedGuard, RolesGuard)
@Roles('admin')
@SessionOnly()
export class ViewAsController {
  constructor(private readonly viewAs: ViewAsService) {}

  @Get()
  async allowed(
    @Query() query: ViewAsAllowedQueryDto,
    @CurrentUser() user: SupabaseJwtPayload,
  ): Promise<{ allowed: boolean }> {
    return { allowed: await this.viewAs.allowed(user, query.instructorId) };
  }

  @Post()
  start(
    @Body() dto: StartViewAsDto,
    @CurrentUser() user: SupabaseJwtPayload,
    @Headers('user-agent') userAgent?: string,
  ): Promise<StartedViewAs> {
    return this.viewAs.start(user, dto.instructorId, userAgent ?? null);
  }

  @Delete(':id')
  @ViewAsExit()
  @HttpCode(HttpStatus.NO_CONTENT)
  end(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: EndViewAsQueryDto,
    @CurrentUser() user: SupabaseJwtPayload,
  ): Promise<void> {
    return this.viewAs.end(user, id, query.reason ?? 'exit');
  }
}
