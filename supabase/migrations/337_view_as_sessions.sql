create table if not exists view_as_sessions (
  id                    uuid primary key default gen_random_uuid(),
  actor_user_id         uuid not null references auth.users (id) on delete cascade,
  actor_session_id      uuid not null,
  target_instructor_id  uuid not null references instructors (id) on delete cascade,
  target_user_id        uuid not null references auth.users (id) on delete cascade,
  created_at            timestamptz not null default now(),
  expires_at            timestamptz not null,
  ended_at              timestamptz,
  constraint view_as_sessions_not_self_check
    check (actor_user_id <> target_user_id),
  constraint view_as_sessions_expiry_check
    check (expires_at > created_at and expires_at <= created_at + interval '30 minutes')
);

create index if not exists view_as_sessions_actor_idx
  on view_as_sessions (actor_user_id, created_at desc);
create index if not exists view_as_sessions_target_idx
  on view_as_sessions (target_instructor_id, created_at desc);

alter table view_as_sessions enable row level security;
alter table view_as_sessions force row level security;
revoke all on view_as_sessions from public, anon, authenticated;

create or replace function public.start_view_as_session(
  p_actor_user_id uuid,
  p_actor_session_id uuid,
  p_instructor_id uuid
)
returns table (id uuid, target_user_id uuid, expires_at timestamptz)
language sql
volatile
security invoker
set search_path = public
as $$
  insert into view_as_sessions (
    actor_user_id, actor_session_id, target_instructor_id, target_user_id, expires_at
  )
  select p_actor_user_id, p_actor_session_id, i.id, i.auth_user_id, now() + interval '30 minutes'
    from instructors i
   where i.id = p_instructor_id
     and i.auth_user_id <> p_actor_user_id
  returning view_as_sessions.id, view_as_sessions.target_user_id, view_as_sessions.expires_at;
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
  expires_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select s.target_user_id, s.target_instructor_id, s.expires_at
    from public.view_as_sessions s
    join public.instructors i
      on i.id = s.target_instructor_id
     and i.auth_user_id = s.target_user_id
    join auth.sessions a
      on a.id = s.actor_session_id
     and a.user_id = s.actor_user_id
     and (a.not_after is null or a.not_after > now())
   where s.id = p_session_id
     and s.actor_user_id = p_actor_user_id
     and s.actor_session_id = p_actor_session_id
     and s.ended_at is null
     and s.expires_at > now();
$$;

revoke all on function public.view_as_session(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.view_as_session(uuid, uuid, uuid)
  to service_role;

create or replace function public.end_view_as_session(
  p_session_id uuid,
  p_actor_user_id uuid
)
returns boolean
language sql
volatile
security invoker
set search_path = public
as $$
  with ended as (
    update view_as_sessions
       set ended_at = now()
     where id = p_session_id
       and actor_user_id = p_actor_user_id
       and ended_at is null
    returning 1
  )
  select exists (select 1 from ended);
$$;

revoke all on function public.end_view_as_session(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.end_view_as_session(uuid, uuid)
  to service_role;
