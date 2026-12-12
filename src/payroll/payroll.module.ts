import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import {
  EarningsStatementIssuesRepository,
  SupabaseEarningsStatementIssuesRepository,
} from './earnings-statement-issues.repository';
import { EarningsStatementsService } from './earnings-statements.service';
import { MeEarningsStatementsController } from './me-earnings-statements.controller';
import { MeLessonsController } from './me-lessons.controller';
import { MeLessonsService } from './me-lessons.service';
import { PayrollController } from './payroll.controller';
import {
  PayrollRepository,
  SupabasePayrollRepository,
} from './payroll.repository';
import { PayrollService } from './payroll.service';

@Module({
  imports: [DocumentsModule],
  controllers: [
    PayrollController,
    MeLessonsController,
    MeEarningsStatementsController,
  ],
  providers: [
    { provide: PayrollRepository, useClass: SupabasePayrollRepository },
    PayrollService,
    MeLessonsService,
    {
      provide: EarningsStatementIssuesRepository,
      useClass: SupabaseEarningsStatementIssuesRepository,
    },
    EarningsStatementsService,
  ],
})
export class PayrollModule {}
