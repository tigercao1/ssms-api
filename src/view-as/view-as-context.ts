import { AsyncLocalStorage } from 'node:async_hooks';

export interface ViewAsIdentity {
  sessionId: string;
  actorUserId: string;
  targetUserId: string;
  targetInstructorId: string;
}

interface ViewAsScope {
  identity: ViewAsIdentity | null;
}

const scopes = new AsyncLocalStorage<ViewAsScope>();

export function runInViewAsScope<T>(fn: () => T): T {
  return scopes.run({ identity: null }, fn);
}

export function outsideViewAs<T>(fn: () => T): T {
  return scopes.exit(fn);
}

export function enterViewAs(identity: ViewAsIdentity): boolean {
  const scope = scopes.getStore();
  if (!scope || scope.identity !== null) {
    return false;
  }
  scope.identity = identity;
  return true;
}

export function currentViewAs(): ViewAsIdentity | null {
  return scopes.getStore()?.identity ?? null;
}

export function isViewingAs(): boolean {
  return currentViewAs() !== null;
}
