import {
  type ExecutionContext,
  ForbiddenException,
  SetMetadata,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { Request } from 'express';

export const VIEW_AS_HEADER = 'x-view-as';
export const VIEW_AS_KEY = 'viewAs';

export type ViewAsMode = 'readable' | 'exit';

export const ViewAsReadable = () => SetMetadata(VIEW_AS_KEY, 'readable');
export const ViewAsExit = () => SetMetadata(VIEW_AS_KEY, 'exit');

const METHOD_OVERRIDE_HEADERS = [
  'x-http-method-override',
  'x-http-method',
  'x-method-override',
];

export function hasViewAsHeader(request: Request): boolean {
  return request.headers?.[VIEW_AS_HEADER] !== undefined;
}

export function viewAsHeader(request: Request): string {
  const value = request.headers[VIEW_AS_HEADER];
  return typeof value === 'string' ? value : '';
}

export function hasMethodOverride(request: Request): boolean {
  return (
    METHOD_OVERRIDE_HEADERS.some(
      (header) => request.headers?.[header] !== undefined,
    ) || /[?&]_method=/i.test(request.originalUrl ?? request.url ?? '')
  );
}

export function viewAsModeOf(
  reflector: Reflector,
  context: ExecutionContext,
): ViewAsMode | undefined {
  return reflector.get<ViewAsMode | undefined>(
    VIEW_AS_KEY,
    context.getHandler(),
  );
}

export function viewAsReadOnly(): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: 'view_as_read_only',
    message: 'Nothing can be changed while viewing as someone else',
  });
}

export function viewAsEnded(): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: 'view_as_ended',
    message: 'This view-as session has ended',
  });
}
