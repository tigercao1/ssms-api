import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { isActiveAdmin } from '../admin-api-tokens/admin-api-token-owners';
import { AuditService } from '../audit/audit.service';
import { AUDIT_ACTIONS } from '../audit/audit.types';
import type { SupabaseJwtPayload } from '../auth/jwt-payload.interface';
import { SUPABASE_CLIENT } from '../database/supabase-client.token';
import {
  parseViewAsAdminUserIds,
  VIEW_AS_ADMIN_USER_IDS,
} from './view-as-admins';
import { enterViewAs, outsideViewAs } from './view-as-context';
import { viewAsEnded } from './view-as.http';
import {
  type ViewAsEndReason,
  type ViewAsInstructorRow,
  ViewAsRepository,
} from './view-as.repository';
import { ViewAsResolver } from './view-as-resolver';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface StartedViewAs {
  sessionId: string;
  expiresAt: string;
  instructor: { id: string; name: string | null; email: string };
}

interface ViewAsTarget {
  instructor: ViewAsInstructorRow;
  user: User;
}

function notAllowed(): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: 'view_as_not_allowed',
    message: 'View as is not available for this account',
  });
}

function targetNotAllowed(): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: 'view_as_target_not_allowed',
    message: 'This person cannot be viewed as',
  });
}

function nameOf(row: ViewAsInstructorRow): string | null {
  const name = [row.first_name, row.last_name]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
  return name || row.display_name_en?.trim() || null;
}

function sessionIdOf(actor: SupabaseJwtPayload): string | null {
  return actor.auth_via === undefined &&
    typeof actor.session_id === 'string' &&
    UUID.test(actor.session_id)
    ? actor.session_id
    : null;
}

export type ViewAsExitReason = Extract<
  ViewAsEndReason,
  'exit' | 'signed_out' | 'expired'
>;

@Injectable()
export class ViewAsService extends ViewAsResolver {
  private readonly logger = new Logger(ViewAsService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly repo: ViewAsRepository,
    private readonly audit: AuditService,
    @Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient,
  ) {
    super();
  }

  private admins(): Set<string> {
    return parseViewAsAdminUserIds(this.config.get(VIEW_AS_ADMIN_USER_IDS));
  }

  async allowed(
    actor: SupabaseJwtPayload,
    instructorId?: string,
  ): Promise<boolean> {
    if (!(await this.permittedActor(actor))) {
      return false;
    }
    return (
      instructorId === undefined ||
      (await this.target(actor.sub, instructorId)) !== null
    );
  }

  async start(
    actor: SupabaseJwtPayload,
    instructorId: string,
    userAgent: string | null,
  ): Promise<StartedViewAs> {
    const actorSessionId = sessionIdOf(actor);
    if (actorSessionId === null || !(await this.permittedActor(actor))) {
      throw notAllowed();
    }
    const target = await this.target(actor.sub, instructorId);
    if (target === null) {
      throw targetNotAllowed();
    }
    const started = await this.repo.start(
      actor.sub,
      actorSessionId,
      instructorId,
    );
    if (started === null || started.target_user_id !== target.user.id) {
      throw targetNotAllowed();
    }
    await this.audit.record({
      action: AUDIT_ACTIONS.viewAsStart,
      actor: { userId: actor.sub, role: 'admin', userAgent },
      targetType: 'instructor',
      targetId: instructorId,
      metadata: {
        view_as_session_id: started.id,
        target_user_id: started.target_user_id,
        expires_at: started.expires_at,
      },
    });
    return {
      sessionId: started.id,
      expiresAt: new Date(started.expires_at).toISOString(),
      instructor: {
        id: target.instructor.id,
        name: nameOf(target.instructor),
        email: target.instructor.email,
      },
    };
  }

  async end(
    actor: SupabaseJwtPayload,
    sessionId: string,
    reason: ViewAsExitReason,
  ): Promise<void> {
    await this.repo.end(sessionId, actor.sub, reason);
  }

  endExpired(): Promise<number> {
    return this.repo.endExpired();
  }

  async resolve(
    sessionId: string,
    actor: SupabaseJwtPayload,
  ): Promise<SupabaseJwtPayload> {
    const actorSessionId = sessionIdOf(actor);
    if (!UUID.test(sessionId) || actorSessionId === null) {
      throw viewAsEnded();
    }
    const session = await this.repo.find(sessionId, actor.sub, actorSessionId);
    if (
      session === null ||
      session.state === 'ended' ||
      session.state === 'other_sign_in'
    ) {
      throw viewAsEnded();
    }
    if (session.state === 'signed_out') {
      return this.refuseAndEnd(
        sessionId,
        actor.sub,
        (await this.stillPermitted(actor)) ? 'signed_out' : 'permission_lost',
      );
    }
    if (session.state !== 'live') {
      return this.refuseAndEnd(sessionId, actor.sub, session.state);
    }
    const [permitted, target] = await Promise.all([
      this.permittedActor(actor),
      this.user(session.target_user_id),
    ]);
    if (!permitted) {
      return this.refuseAndEnd(sessionId, actor.sub, 'permission_lost');
    }
    if (target === null || !this.viewable(target, actor.sub)) {
      return this.refuseAndEnd(sessionId, actor.sub, 'target_changed');
    }
    const entered = enterViewAs({
      sessionId,
      actorUserId: actor.sub,
      targetUserId: target.id,
      targetInstructorId: session.target_instructor_id,
    });
    if (!entered) {
      throw viewAsEnded();
    }
    return {
      sub: target.id,
      email: target.email ?? undefined,
      email_confirmed_at: target.email_confirmed_at ?? null,
      aud: 'authenticated',
      app_metadata: {},
      user_metadata: {
        email_verified: target.user_metadata?.email_verified === true,
      },
      view_as: { session_id: sessionId, actor_user_id: actor.sub },
    };
  }

  private async permittedActor(actor: SupabaseJwtPayload): Promise<boolean> {
    const admins = this.admins();
    if (
      admins.size === 0 ||
      sessionIdOf(actor) === null ||
      actor.app_metadata?.role !== 'admin'
    ) {
      return false;
    }
    const user = await this.user(actor.sub);
    return (
      user !== null &&
      isActiveAdmin(user, Date.now()) &&
      Boolean(user.email_confirmed_at) &&
      admins.has(user.id.toLowerCase())
    );
  }

  private async stillPermitted(actor: SupabaseJwtPayload): Promise<boolean> {
    try {
      return await this.permittedActor(actor);
    } catch {
      return true;
    }
  }

  private async refuseAndEnd(
    sessionId: string,
    actorUserId: string,
    reason: ViewAsEndReason,
  ): Promise<never> {
    try {
      await outsideViewAs(() => this.repo.end(sessionId, actorUserId, reason));
    } catch (err) {
      this.logger.error(
        `Could not record the end of view-as session ${sessionId}: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
    throw viewAsEnded();
  }

  private async target(
    actorUserId: string,
    instructorId: string,
  ): Promise<ViewAsTarget | null> {
    const instructor = await this.repo.findInstructor(instructorId);
    if (instructor === null) {
      throw new NotFoundException('Instructor not found');
    }
    if (instructor.auth_user_id === actorUserId) {
      return null;
    }
    const user = await this.user(instructor.auth_user_id);
    return user !== null && this.viewable(user, actorUserId)
      ? { instructor, user }
      : null;
  }

  private viewable(user: User, actorUserId: string): boolean {
    return (
      user.id !== actorUserId &&
      user.app_metadata?.role !== 'admin' &&
      !user.deleted_at
    );
  }

  private async user(id: string): Promise<User | null> {
    let result: Awaited<
      ReturnType<SupabaseClient['auth']['admin']['getUserById']>
    >;
    try {
      result = await this.supabase.auth.admin.getUserById(id);
    } catch {
      throw new ServiceUnavailableException('User check unavailable');
    }
    if (result.error) {
      if (result.error.status === 404) {
        return null;
      }
      throw new ServiceUnavailableException('User check unavailable');
    }
    return result.data.user ?? null;
  }
}
