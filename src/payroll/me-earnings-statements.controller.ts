import {
  Controller,
  Get,
  Header,
  Query,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../auth/current-user.decorator';
import { EmailVerifiedGuard } from '../auth/email-verified.guard';
import type { SupabaseJwtPayload } from '../auth/jwt-payload.interface';
import { SupabaseAuthGuard } from '../auth/supabase-auth.guard';
import { ViewAsReadable } from '../view-as/view-as.http';
import { PDF_CONTENT_TYPE } from '../documents/template-pdf';
import { EarningsStatementQueryDto } from './dto/payroll.dto';
import {
  EarningsStatementsService,
  type EarningsStatementsResponse,
} from './earnings-statements.service';

@Controller('me/earnings-statements')
@UseGuards(SupabaseAuthGuard, EmailVerifiedGuard)
export class MeEarningsStatementsController {
  constructor(private readonly statements: EarningsStatementsService) {}

  @Get()
  @ViewAsReadable()
  list(
    @CurrentUser() user: SupabaseJwtPayload,
  ): Promise<EarningsStatementsResponse> {
    return this.statements.list(user.sub);
  }

  @Get('statement.pdf')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async statement(
    @CurrentUser() user: SupabaseJwtPayload,
    @Query() query: EarningsStatementQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const file = await this.statements.generate(user.sub, query.periods);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.filename}"`,
    );
    return new StreamableFile(file.bytes, {
      type: PDF_CONTENT_TYPE,
      length: file.bytes.length,
    });
  }
}
