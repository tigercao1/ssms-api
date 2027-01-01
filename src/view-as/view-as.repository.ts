import { Inject, Injectable } from '@nestjs/common';
import type { SupabaseClient } from '@supabase/supabase-js';
import { check, type DbResult } from '../database/db-result';
import { SUPABASE_CLIENT } from '../database/supabase-client.token';

export interface ViewAsInstructorRow {
  id: string;
  auth_user_id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  display_name_en: string | null;
}

export interface StartedViewAsSession {
  id: string;
  target_user_id: string;
  expires_at: string;
}

export type ViewAsSessionState =
  | 'live'
  | 'ended'
  | 'expired'
  | 'signed_out'
  | 'other_sign_in'
  | 'target_changed';

export type ViewAsEndReason =
  | 'exit'
  | 'signed_out'
  | 'expired'
  | 'permission_lost'
  | 'target_changed';

export interface ViewAsSessionRow {
  target_user_id: string;
  target_instructor_id: string;
  expires_at: string;
  state: ViewAsSessionState;
}

const INSTRUCTOR_COLUMNS =
  'id, auth_user_id, email, first_name, last_name, display_name_en';

@Injectable()
export class ViewAsRepository {
  constructor(
    @Inject(SUPABASE_CLIENT) private readonly supabase: SupabaseClient,
  ) {}

  async findInstructor(id: string): Promise<ViewAsInstructorRow | null> {
    const { data, error } = (await this.supabase
      .from('instructors')
      .select(INSTRUCTOR_COLUMNS)
      .eq('id', id)
      .maybeSingle()) as DbResult<ViewAsInstructorRow>;
    check(error, 'load instructor for view-as');
    return data ?? null;
  }

  async start(
    actorUserId: string,
    actorSessionId: string,
    instructorId: string,
  ): Promise<StartedViewAsSession | null> {
    const { data, error } = (await this.supabase.rpc('start_view_as_session', {
      p_actor_user_id: actorUserId,
      p_actor_session_id: actorSessionId,
      p_instructor_id: instructorId,
    })) as DbResult<StartedViewAsSession[]>;
    check(error, 'start view-as session');
    return data?.[0] ?? null;
  }

  async find(
    sessionId: string,
    actorUserId: string,
    actorSessionId: string,
  ): Promise<ViewAsSessionRow | null> {
    const { data, error } = (await this.supabase.rpc('view_as_session', {
      p_session_id: sessionId,
      p_actor_user_id: actorUserId,
      p_actor_session_id: actorSessionId,
    })) as DbResult<ViewAsSessionRow[]>;
    check(error, 'resolve view-as session');
    return data?.[0] ?? null;
  }

  async end(
    sessionId: string,
    actorUserId: string,
    reason: ViewAsEndReason,
  ): Promise<boolean> {
    const { data, error } = (await this.supabase.rpc('end_view_as_session', {
      p_session_id: sessionId,
      p_actor_user_id: actorUserId,
      p_reason: reason,
    })) as DbResult<boolean>;
    check(error, 'end view-as session');
    return data === true;
  }

  async endExpired(): Promise<number> {
    const { data, error } = (await this.supabase.rpc(
      'end_expired_view_as_sessions',
    )) as DbResult<number>;
    check(error, 'end expired view-as sessions');
    return data ?? 0;
  }
}
