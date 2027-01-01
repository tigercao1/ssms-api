import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { SeasonsModule } from '../seasons/seasons.module';
import { AdminInsuranceController } from './admin-insurance.controller';
import { AdminInsuranceService } from './admin-insurance.service';
import {
  LessonInsuranceRepository,
  SupabaseLessonInsuranceRepository,
} from './lesson-insurance.repository';
import {
  LessonWaiverRepository,
  SupabaseLessonWaiverRepository,
} from './lesson-waiver.repository';
import { LessonWaiverService } from './lesson-waiver.service';
import { MeInsuranceController } from './me-insurance.controller';
import { MeInsuranceService } from './me-insurance.service';

@Module({
  imports: [DocumentsModule, SeasonsModule],
  controllers: [MeInsuranceController, AdminInsuranceController],
  providers: [
    {
      provide: LessonInsuranceRepository,
      useClass: SupabaseLessonInsuranceRepository,
    },
    {
      provide: LessonWaiverRepository,
      useClass: SupabaseLessonWaiverRepository,
    },
    LessonWaiverService,
    MeInsuranceService,
    AdminInsuranceService,
  ],
  exports: [AdminInsuranceService],
})
export class InsuranceModule {}
