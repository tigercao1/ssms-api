\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111c01', 'ci-viewer@example.com'),
  ('11111111-1111-4111-8111-111111111c02', 'ci-viewed@example.com'),
  ('11111111-1111-4111-8111-111111111c03', 'ci-other-viewer@example.com');
insert into auth.sessions (id, user_id, not_after) values
  ('33333333-3333-4333-8333-333333333c01', '11111111-1111-4111-8111-111111111c01', null),
  ('33333333-3333-4333-8333-333333333c02', '11111111-1111-4111-8111-111111111c01', now() - interval '1 minute'),
  ('33333333-3333-4333-8333-333333333c03', '11111111-1111-4111-8111-111111111c03', null);
insert into instructors (id, auth_user_id, email, approval_status, is_active) values
  ('22222222-2222-4222-8222-222222222c01', '11111111-1111-4111-8111-111111111c01', 'ci-viewer@example.com', 'approved', true),
  ('22222222-2222-4222-8222-222222222c02', '11111111-1111-4111-8111-111111111c02', 'ci-viewed@example.com', 'pending', true);

create temp table ci_view_as (name text primary key, id uuid) on commit drop;

do $$
declare
  actor constant uuid := '11111111-1111-4111-8111-111111111c01';
  live constant uuid := '33333333-3333-4333-8333-333333333c01';
  v_row record;
begin
  select * into v_row from start_view_as_session(actor, live, '22222222-2222-4222-8222-222222222c02');
  if v_row.id is null then
    raise exception 'a session was not started for an instructor with an account';
  end if;
  if v_row.target_user_id <> '11111111-1111-4111-8111-111111111c02' then
    raise exception 'the session targets the wrong user';
  end if;
  if v_row.expires_at <> now() + interval '30 minutes' then
    raise exception 'the session does not expire after 30 minutes';
  end if;
  insert into ci_view_as values ('live', v_row.id);

  if exists (select 1 from start_view_as_session(actor, live, '22222222-2222-4222-8222-222222222c01')) then
    raise exception 'an admin could view as themselves';
  end if;
  if exists (select 1 from start_view_as_session(actor, live, gen_random_uuid())) then
    raise exception 'a session was started for an unknown instructor';
  end if;

  begin
    insert into view_as_sessions (actor_user_id, actor_session_id, target_instructor_id, target_user_id, expires_at)
    values (actor, live, '22222222-2222-4222-8222-222222222c02', '11111111-1111-4111-8111-111111111c02', now() + interval '31 minutes');
    raise exception 'a session longer than 30 minutes was stored';
  exception when check_violation then null;
  end;
  begin
    insert into view_as_sessions (actor_user_id, actor_session_id, target_instructor_id, target_user_id, expires_at)
    values (actor, live, '22222222-2222-4222-8222-222222222c01', actor, now() + interval '5 minutes');
    raise exception 'a self session was stored';
  exception when check_violation then null;
  end;
end
$$;

insert into ci_view_as
select 'expired', id from start_view_as_session(
  '11111111-1111-4111-8111-111111111c01', '33333333-3333-4333-8333-333333333c01', '22222222-2222-4222-8222-222222222c02');
update view_as_sessions
   set created_at = now() - interval '40 minutes', expires_at = now() - interval '10 minutes'
 where id = (select id from ci_view_as where name = 'expired');

insert into ci_view_as
select 'signed_out', id from start_view_as_session(
  '11111111-1111-4111-8111-111111111c01', '33333333-3333-4333-8333-333333333c02', '22222222-2222-4222-8222-222222222c02');

do $$
declare
  actor constant uuid := '11111111-1111-4111-8111-111111111c01';
  other constant uuid := '11111111-1111-4111-8111-111111111c03';
  live constant uuid := '33333333-3333-4333-8333-333333333c01';
  v_live uuid := (select id from ci_view_as where name = 'live');
  v_row record;
begin
  select * into v_row from view_as_session(v_live, actor, live);
  if v_row.target_user_id is distinct from '11111111-1111-4111-8111-111111111c02'
     or v_row.target_instructor_id is distinct from '22222222-2222-4222-8222-222222222c02' then
    raise exception 'a live session did not resolve to its target';
  end if;
  if exists (select 1 from view_as_session(v_live, other, '33333333-3333-4333-8333-333333333c03')) then
    raise exception 'another admin resolved someone else''s session';
  end if;
  if exists (select 1 from view_as_session(v_live, actor, '33333333-3333-4333-8333-333333333c02')) then
    raise exception 'a session resolved from another sign-in of the same admin';
  end if;
  if exists (select 1 from view_as_session((select id from ci_view_as where name = 'expired'), actor, live)) then
    raise exception 'an expired session resolved';
  end if;
  if exists (select 1 from view_as_session((select id from ci_view_as where name = 'signed_out'), actor, '33333333-3333-4333-8333-333333333c02')) then
    raise exception 'a session resolved after its sign-in expired';
  end if;
  if exists (select 1 from view_as_session(gen_random_uuid(), actor, live)) then
    raise exception 'an unknown session resolved';
  end if;

  update instructors set auth_user_id = other where id = '22222222-2222-4222-8222-222222222c02';
  if exists (select 1 from view_as_session(v_live, actor, live)) then
    raise exception 'a session resolved after the instructor moved to another account';
  end if;
  update instructors set auth_user_id = '11111111-1111-4111-8111-111111111c02' where id = '22222222-2222-4222-8222-222222222c02';

  if end_view_as_session(v_live, other) then
    raise exception 'another admin ended someone else''s session';
  end if;
  if not exists (select 1 from view_as_session(v_live, actor, live)) then
    raise exception 'a failed end stopped the session';
  end if;
  if not end_view_as_session(v_live, actor) then
    raise exception 'the actor could not end their session';
  end if;
  if exists (select 1 from view_as_session(v_live, actor, live)) then
    raise exception 'an ended session resolved';
  end if;
  if end_view_as_session(v_live, actor) then
    raise exception 'ending twice reported a change';
  end if;
  if (select ended_at from view_as_sessions where id = v_live) is null then
    raise exception 'the end time was not recorded';
  end if;
end
$$;

set local role anon;
do $$
begin
  perform 1 from view_as_sessions;
  raise exception 'anon could read view_as_sessions';
exception when insufficient_privilege then null;
end
$$;
reset role;

set local role authenticated;
do $$
begin
  perform 1 from view_as_sessions;
  raise exception 'authenticated could read view_as_sessions';
exception when insufficient_privilege then null;
end
$$;
reset role;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.start_view_as_session(uuid,uuid,uuid)',
    'public.view_as_session(uuid,uuid,uuid)',
    'public.end_view_as_session(uuid,uuid)'
  ] loop
    if has_function_privilege('anon', f, 'execute')
       or has_function_privilege('authenticated', f, 'execute') then
      raise exception 'a client role can execute %', f;
    end if;
    if not has_function_privilege('service_role', f, 'execute') then
      raise exception 'service_role cannot execute %', f;
    end if;
  end loop;
  if not (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.view_as_sessions'::regclass) then
    raise exception 'view_as_sessions does not force row level security';
  end if;
end
$$;

rollback;
\echo 'View-as session checks passed.'
