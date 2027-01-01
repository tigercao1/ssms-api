import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { runInViewAsScope } from './view-as-context';

@Injectable()
export class ViewAsScopeMiddleware implements NestMiddleware {
  use(_request: Request, _response: Response, next: NextFunction): void {
    runInViewAsScope(next);
  }
}
