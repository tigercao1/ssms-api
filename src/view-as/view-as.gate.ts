import {
  type CallHandler,
  type CanActivate,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import type { Observable } from 'rxjs';
import { isViewingAs } from './view-as-context';
import {
  hasMethodOverride,
  hasViewAsHeader,
  viewAsEnded,
  viewAsModeOf,
  viewAsReadOnly,
} from './view-as.http';

@Injectable()
export class ViewAsGate implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') {
      return true;
    }
    const request = context.switchToHttp().getRequest<Request>();
    if (!hasViewAsHeader(request)) {
      return true;
    }
    context
      .switchToHttp()
      .getResponse<Response>()
      .setHeader('Cache-Control', 'no-store');
    const mode = viewAsModeOf(this.reflector, context);
    const allowed =
      !hasMethodOverride(request) &&
      ((mode === 'readable' && request.method === 'GET') ||
        (mode === 'exit' && request.method === 'DELETE'));
    if (!allowed) {
      throw viewAsReadOnly();
    }
    return true;
  }
}

@Injectable()
export class ViewAsInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http') {
      const request = context.switchToHttp().getRequest<Request>();
      if (
        hasViewAsHeader(request) &&
        viewAsModeOf(this.reflector, context) === 'readable' &&
        !isViewingAs()
      ) {
        throw viewAsEnded();
      }
    }
    return next.handle();
  }
}
