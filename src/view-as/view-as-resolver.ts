import type { SupabaseJwtPayload } from '../auth/jwt-payload.interface';

export abstract class ViewAsResolver {
  abstract resolve(
    sessionId: string,
    actor: SupabaseJwtPayload,
  ): Promise<SupabaseJwtPayload>;
}
