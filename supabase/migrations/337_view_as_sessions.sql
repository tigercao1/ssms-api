create table if not exists view_as_sessions (
  id                    uuid primary key default gen_random_uuid(),
  actor_user_id         uuid not null references auth.users (id) on delete cascade,
  actor_session_id      uuid not null,
  target_instructor_id  uuid not null references instructors (id) on delete cascade,
  target_user_id        uuid not null references auth.users (id) on delete cascade,
  created_at            timestamptz not null default now(),
  expires_at            timestamptz not null,
  ended_at              timestamptz,
  end_reason            text,
  constraint view_as_sessions_not_self_check
    check (actor_user_id <> target_user_id),
  constraint view_as_sessions_expiry_check
    check (expires_at > created_at and expires_at <= created_at + interval '30 minutes'),
  constraint view_as_sessions_end_check
    check (
      (ended_at is null) = (end_reason is null)
      and end_reason in ('exit', 'signed_out', 'expired', 'replaced', 'permission_lost', 'target_changed')
    )
);

create unique index if not exists view_as_sessions_one_open_idx
  on view_as_sessions (actor_user_id) where ended_at is null;
create index if not exists view_as_sessions_actor_idx
  on view_as_sessions (actor_user_id, created_at desc);
create index if not exists view_as_sessions_target_idx
  on view_as_sessions (target_instructor_id, created_at desc);
create index if not exists view_as_sessions_open_expiry_idx
  on view_as_sessions (expires_at) where ended_at is null;

alter table view_as_sessions enable row level security;
alter table view_as_sessions force row level security;
revoke all on view_as_sessions from public, anon, authenticated;

create or replace function public.view_as_session_audit_end()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text;
  v_ended_at timestamptz;
begin
  if tg_op = 'UPDATE' then
    if old.ended_at is not null or new.ended_at is null then
      return null;
    end if;
    v_reason := new.end_reason;
    v_ended_at := new.ended_at;
  else
    if old.ended_at is not null then
      return null;
    end if;
    v_ended_at := least(now(), old.expires_at);
    v_reason := case
      when old.expires_at <= now() then 'expired'
      when not exists (select 1 from auth.users u where u.id = old.actor_user_id) then 'permission_lost'
      else 'target_changed'
    end;
  end if;
  insert into public.audit_log (actor_user_id, actor_role, action, target_type, target_id, metadata)
  values (
    old.actor_user_id,
    'admin',
    'view_as.end',
    'instructor',
    old.target_instructor_id,
    jsonb_build_object(
      'view_as_session_id', old.id,
      'target_user_id', old.target_user_id,
      'reason', v_reason,
      'ended_at', v_ended_at,
      'expires_at', old.expires_at
    )
  );
  return null;
end;
$$;

revoke all on function public.view_as_session_audit_end()
  from public, anon, authenticated;

drop trigger if exists view_as_sessions_audit_end on view_as_sessions;
create trigger view_as_sessions_audit_end
  after update of ended_at or delete on view_as_sessions
  for each row execute function public.view_as_session_audit_end();

create or replace function public.start_view_as_session(
  p_actor_user_id uuid,
  p_actor_session_id uuid,
  p_instructor_id uuid
)
returns table (id uuid, target_user_id uuid, expires_at timestamptz)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_target_user_id uuid;
begin
  select i.auth_user_id into v_target_user_id
    from public.instructors i
   where i.id = p_instructor_id
     and i.auth_user_id <> p_actor_user_id;
  if v_target_user_id is null then
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('view_as_sessions:' || p_actor_user_id::text, 0));

  update public.view_as_sessions s
     set ended_at = least(now(), s.expires_at),
         end_reason = case
           when s.expires_at <= now() then 'expired'
           when not exists (
             select 1 from auth.sessions a
              where a.id = s.actor_session_id
                and a.user_id = s.actor_user_id
                and (a.not_after is null or a.not_after > now())
           ) then 'signed_out'
           when not exists (
             select 1 from public.instructors i
              where i.id = s.target_instructor_id
                and i.auth_user_id = s.target_user_id
           ) then 'target_changed'
           else 'replaced'
         end
   where s.actor_user_id = p_actor_user_id
     and s.ended_at is null;

  return query
  insert into public.view_as_sessions as s (
    actor_user_id, actor_session_id, target_instructor_id, target_user_id, expires_at
  )
  values (
    p_actor_user_id, p_actor_session_id, p_instructor_id, v_target_user_id, now() + interval '30 minutes'
  )
  returning s.id, s.target_user_id, s.expires_at;
end;
$$;

revoke all on function public.start_view_as_session(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.start_view_as_session(uuid, uuid, uuid)
  to service_role;

create or replace function public.view_as_session(
  p_session_id uuid,
  p_actor_user_id uuid,
  p_actor_session_id uuid
)
returns table (
  target_user_id uuid,
  target_instructor_id uuid,
  expires_at timestamptz,
  state text
)
language sql
stable
security definer
set search_path = ''
as $$
  select s.target_user_id,
         s.target_instructor_id,
         s.expires_at,
         case
           when s.ended_at is not null then 'ended'
           when s.expires_at <= now() then 'expired'
           when not exists (
             select 1 from auth.sessions a
              where a.id = s.actor_session_id
                and a.user_id = s.actor_user_id
                and (a.not_after is null or a.not_after > now())
           ) then 'signed_out'
           when s.actor_session_id <> p_actor_session_id then 'other_sign_in'
           when not exists (
             select 1 from public.instructors i
              where i.id = s.target_instructor_id
                and i.auth_user_id = s.target_user_id
           ) then 'target_changed'
           else 'live'
         end
    from public.view_as_sessions s
   where s.id = p_session_id
     and s.actor_user_id = p_actor_user_id;
$$;

revoke all on function public.view_as_session(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.view_as_session(uuid, uuid, uuid)
  to service_role;

create or replace function public.end_view_as_session(
  p_session_id uuid,
  p_actor_user_id uuid,
  p_reason text
)
returns boolean
language sql
volatile
security invoker
set search_path = public
as $$
  with ended as (
    update view_as_sessions
       set ended_at = least(now(), expires_at),
           end_reason = case when expires_at <= now() then 'expired' else p_reason end
     where id = p_session_id
       and actor_user_id = p_actor_user_id
       and ended_at is null
    returning 1
  )
  select exists (select 1 from ended);
$$;

revoke all on function public.end_view_as_session(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.end_view_as_session(uuid, uuid, text)
  to service_role;

create or replace function public.end_expired_view_as_sessions()
returns integer
language sql
volatile
security invoker
set search_path = public
as $$
  with ended as (
    update view_as_sessions
       set ended_at = expires_at,
           end_reason = 'expired'
     where ended_at is null
       and expires_at <= now()
    returning 1
  )
  select count(*)::integer from ended;
$$;

revoke all on function public.end_expired_view_as_sessions()
  from public, anon, authenticated;
grant execute on function public.end_expired_view_as_sessions()
  to service_role;
