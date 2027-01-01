import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { DatabaseModule } from './database/database.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { AuthHooksModule } from './auth-hooks/auth-hooks.module';
import { HealthModule } from './health/health.module';
import { envFilePaths } from './config/env-files';
import { validateEnv } from './config/env.validation';
import { ReferenceDataModule } from './reference-data/reference-data.module';
import { BioTranslationModule } from './bio-translation/bio-translation.module';
import { InstructorsModule } from './instructors/instructors.module';
import { MediaModule } from './media/media.module';
import { AdminModule } from './admin/admin.module';
import { AdminApiTokensModule } from './admin-api-tokens/admin-api-tokens.module';
import { PublicApiModule } from './public-api/public-api.module';
import { MailerModule } from './mailer/mailer.module';
import { ShopifySyncModule } from './shopify-sync/shopify-sync.module';
import { PublicPagesModule } from './public-pages/public-pages.module';
import { GoogleModule } from './google/google.module';
import { ActivationModule } from './activation/activation.module';
import { LessonsModule } from './lessons/lessons.module';
import { CustomersModule } from './customers/customers.module';
import { BookingModule } from './booking/booking.module';
import { PayrollModule } from './payroll/payroll.module';
import { InsuranceModule } from './insurance/insurance.module';
import { ClassImportModule } from './class-import/class-import.module';
import { DocumentsModule } from './documents/documents.module';
import { ShopifyWebhooksModule } from './shopify-webhooks/shopify-webhooks.module';
import { RemindersModule } from './reminders/reminders.module';
import { BugReportsModule } from './bug-reports/bug-reports.module';
import { ViewAsModule } from './view-as/view-as.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
      envFilePath: envFilePaths(),
    }),
    DatabaseModule,
    AuditModule,
    AuthModule,
    HealthModule,
    ReferenceDataModule,
    BioTranslationModule,
    InstructorsModule,
    MediaModule,
    AdminModule,
    AdminApiTokensModule,
    PublicApiModule,
    MailerModule,
    ShopifySyncModule,
    PublicPagesModule,
    GoogleModule,
    ActivationModule,
    LessonsModule,
    CustomersModule,
    BookingModule,
    PayrollModule,
    InsuranceModule,
    ClassImportModule,
    DocumentsModule,
    ShopifyWebhooksModule,
    AuthHooksModule,
    RemindersModule,
    BugReportsModule,
    ViewAsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
