import {
  Global,
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ViewAsController } from './view-as.controller';
import { ViewAsGate, ViewAsInterceptor } from './view-as.gate';
import { ViewAsRepository } from './view-as.repository';
import { ViewAsResolver } from './view-as-resolver';
import { ViewAsScopeMiddleware } from './view-as-scope.middleware';
import { ViewAsService } from './view-as.service';

@Global()
@Module({
  controllers: [ViewAsController],
  providers: [
    ViewAsRepository,
    ViewAsService,
    { provide: ViewAsResolver, useExisting: ViewAsService },
    { provide: APP_GUARD, useClass: ViewAsGate },
    { provide: APP_INTERCEPTOR, useClass: ViewAsInterceptor },
  ],
  exports: [ViewAsResolver, ViewAsService],
})
export class ViewAsModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(ViewAsScopeMiddleware).forRoutes('{*path}');
  }
}
