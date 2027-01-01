\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111c01', 'ci-viewer@example.com'),
  ('11111111-1111-4111-8111-111111111c02', 'ci-viewed@example.com'),
  ('11111111-1111-4111-8111-111111111c03', 'ci-other-viewer@example.com'),
  ('11111111-1111-4111-8111-111111111c04', 'ci-second-viewed@example.com'),
  ('11111111-1111-4111-8111-111111111c05', 'ci-leaving-viewer@example.com');
insert into auth.sessions (id, user_id, not_after) values
  ('33333333-3333-4333-8333-333333333c01', '11111111-1111-4111-8111-111111111c01', null),
  ('33333333-3333-4333-8333-333333333c02', '11111111-1111-4111-8111-111111111c01', now() - interval '1 minute'),
  ('33333333-3333-4333-8333-333333333c03', '11111111-1111-4111-8111-111111111c03', null),
  ('33333333-3333-4333-8333-333333333c04', '11111111-1111-4111-8111-111111111c01', null),
  ('33333333-3333-4333-8333-333333333c05', '11111111-1111-4111-8111-111111111c05', null);
insert into instructors (id, auth_user_id, email, approval_status, is_active) values
  ('22222222-2222-4222-8222-222222222c01', '11111111-1111-4111-8111-111111111c01', 'ci-viewer@example.com', 'approved', true),
  ('22222222-2222-4222-8222-222222222c02', '11111111-1111-4111-8111-111111111c02', 'ci-viewed@example.com', 'pending', true),
  ('22222222-2222-4222-8222-222222222c04', '11111111-1111-4111-8111-111111111c04', 'ci-second-viewed@example.com', 'approved', true);

create temp table ci_view_as (name text primary key, id uuid) on commit drop;

create function pg_temp.ci_view_as_ends(p_session_id uuid)
returns table (reason text, target_type text, target_id uuid, actor_user_id uuid, target_user_id uuid, ended_at timestamptz)
language sql
as $$
  select a.metadata ->> 'reason', a.target_type, a.target_id, a.actor_user_id,
         (a.metadata ->> 'target_user_id')::uuid, (a.metadata ->> 'ended_at')::timestamptz
    from audit_log a
   where a.action = 'view_as.end'
     and a.metadata ->> 'view_as_session_id' = p_session_id::text;
$$;

create function pg_temp.ci_expect_one_end(p_session_id uuid, p_reason text, p_target_instructor uuid)
returns void
language plpgsql
as $$
declare
  v_count integer;
  v_end record;
  v_row record;
begin
  select count(*) into v_count from pg_temp.ci_view_as_ends(p_session_id);
  if v_count <> 1 then
    raise exception 'session % has % end audit rows, expected 1', p_session_id, v_count;
  end if;
  select * into v_end from pg_temp.ci_view_as_ends(p_session_id);
  select * into v_row from view_as_sessions where id = p_session_id;
  if v_end.reason is distinct from p_reason or v_row.end_reason is distinct from p_reason then
    raise exception 'session % ended as % (row %), expected %', p_session_id, v_end.reason, v_row.end_reason, p_reason;
  end if;
  if v_end.target_type <> 'instructor' or v_end.target_id is distinct from p_target_instructor
     or v_end.target_user_id is distinct from v_row.target_user_id
     or v_end.actor_user_id is distinct from v_row.actor_user_id then
    raise exception 'the end audit row of % does not name the admin and the viewed person', p_session_id;
  end if;
  if v_row.ended_at is null or v_end.ended_at is distinct from v_row.ended_at then
    raise exception 'the end time of % was not recorded', p_session_id;
  end if;
end;
$$;

do $$
declare
  actor constant uuid := '11111111-1111-4111-8111-111111111c01';
  live constant uuid := '33333333-3333-4333-8333-333333333c01';
  viewed constant uuid := '22222222-2222-4222-8222-222222222c02';
  v_row record;
begin
  select * into v_row from start_view_as_session(actor, live, viewed);
  if v_row.id is null then
    raise exception 'a session was not started for an instructor with an account';
  end if;
  if v_row.target_user_id <> '11111111-1111-4111-8111-111111111c02' then
    raise exception 'the session targets the wrong user';
  end if;
  if v_row.expires_at <> now() + interval '30 minutes' then
    raise exception 'the session does not expire after 30 minutes';
  end if;
  insert into ci_view_as values ('first', v_row.id);

  if exists (select 1 from start_view_as_session(actor, live, '22222222-2222-4222-8222-222222222c01')) then
    raise exception 'an admin could view as themselves';
  end if;
  if exists (select 1 from start_view_as_session(actor, live, gen_random_uuid())) then
    raise exception 'a session was started for an unknown instructor';
  end if;
  if (select ended_at from view_as_sessions where id = v_row.id) is not null then
    raise exception 'a refused start ended the open session';
  end if;

  begin
    insert into view_as_sessions (actor_user_id, actor_session_id, target_instructor_id, target_user_id, expires_at)
    values (actor, live, viewed, '11111111-1111-4111-8111-111111111c02', now() + interval '31 minutes');
    raise exception 'a session longer than 30 minutes was stored';
  exception when check_violation then null;
  end;
  begin
    insert into view_as_sessions (actor_user_id, actor_session_id, target_instructor_id, target_user_id, expires_at)
    values (actor, live, '22222222-2222-4222-8222-222222222c01', actor, now() + interval '5 minutes');
    raise exception 'a self session was stored';
  exception when check_violation then null;
  end;
  begin
    insert into view_as_sessions (actor_user_id, actor_session_id, target_instructor_id, target_user_id, expires_at)
    values (actor, live, viewed, '11111111-1111-4111-8111-111111111c02', now() + interval '5 minutes');
    raise exception 'a second open session was stored for one admin';
  exception when unique_violation then null;
  end;
  begin
    update view_as_sessions set ended_at = now() where id = v_row.id;
    raise exception 'a session ended without a reason';
  exception when check_violation then null;
  end;
  begin
    update view_as_sessions set ended_at = now(), end_reason = 'bored' where id = v_row.id;
    raise exception 'a session ended with an unknown reason';
  exception when check_violation then null;
  end;

  select * into v_row from start_view_as_session(actor, live, '22222222-2222-4222-8222-222222222c04');
  insert into ci_view_as values ('second', v_row.id);
  perform pg_temp.ci_expect_one_end((select id from ci_view_as where name = 'first'), 'replaced', viewed);
  if (select count(*) from view_as_sessions where actor_user_id = actor and ended_at is null) <> 1 then
    raise exception 'an admin has more than one open session after a new start';
  end if;
  if (select count(*) from pg_temp.ci_view_as_ends(v_row.id)) <> 0 then
    raise exception 'the new session was audited as ended';
  end if;
end
$$;

do $$
declare
  actor constant uuid := '11111111-1111-4111-8111-111111111c01';
  other constant uuid := '11111111-1111-4111-8111-111111111c03';
  live constant uuid := '33333333-3333-4333-8333-333333333c01';
  v_second uuid := (select id from ci_view_as where name = 'second');
  v_row record;
begin
  select * into v_row from view_as_session(v_second, actor, live);
  if v_row.state is distinct from 'live'
     or v_row.target_user_id is distinct from '11111111-1111-4111-8111-111111111c04'
     or v_row.target_instructor_id is distinct from '22222222-2222-4222-8222-222222222c04' then
    raise exception 'a live session did not resolve to its target';
  end if;
  if exists (select 1 from view_as_session(v_second, other, '33333333-3333-4333-8333-333333333c03')) then
    raise exception 'another admin saw someone else''s session';
  end if;
  if (select state from view_as_session(v_second, actor, '33333333-3333-4333-8333-333333333c04')) <> 'other_sign_in' then
    raise exception 'another sign-in of the same admin was not told apart';
  end if;
  if (select state from view_as_session((select id from ci_view_as where name = 'first'), actor, live)) <> 'ended' then
    raise exception 'a replaced session did not read as ended';
  end if;
  if exists (select 1 from view_as_session(gen_random_uuid(), actor, live)) then
    raise exception 'an unknown session resolved';
  end if;

  update instructors set auth_user_id = other where id = '22222222-2222-4222-8222-222222222c04';
  if (select state from view_as_session(v_second, actor, live)) <> 'target_changed' then
    raise exception 'a session stayed live after the instructor moved to another account';
  end if;
  update instructors set auth_user_id = '11111111-1111-4111-8111-111111111c04' where id = '22222222-2222-4222-8222-222222222c04';

  if end_view_as_session(v_second, other, 'exit') then
    raise exception 'another admin ended someone else''s session';
  end if;
  if (select state from view_as_session(v_second, actor, live)) <> 'live' then
    raise exception 'a failed end stopped the session';
  end if;
  if not end_view_as_session(v_second, actor, 'exit') then
    raise exception 'the actor could not end their session';
  end if;
  if end_view_as_session(v_second, actor, 'signed_out') then
    raise exception 'ending twice reported a change';
  end if;
  perform pg_temp.ci_expect_one_end(v_second, 'exit', '22222222-2222-4222-8222-222222222c04');
end
$$;

do $$
declare
  actor constant uuid := '11111111-1111-4111-8111-111111111c01';
  live constant uuid := '33333333-3333-4333-8333-333333333c01';
  viewed constant uuid := '22222222-2222-4222-8222-222222222c02';
  v_id uuid;
  v_expires timestamptz;
begin
  select id into v_id from start_view_as_session(actor, live, viewed);
  update view_as_sessions
     set created_at = now() - interval '40 minutes', expires_at = now() - interval '10 minutes'
   where id = v_id
  returning expires_at into v_expires;
  if (select state from view_as_session(v_id, actor, live)) <> 'expired' then
    raise exception 'an expired session did not read as expired';
  end if;
  if not end_view_as_session(v_id, actor, 'exit') then
    raise exception 'an expired session could not be ended';
  end if;
  perform pg_temp.ci_expect_one_end(v_id, 'expired', viewed);
  if (select ended_at from view_as_sessions where id = v_id) <> v_expires then
    raise exception 'an expired session did not end at its expiry';
  end if;

  select id into v_id from start_view_as_session(actor, '33333333-3333-4333-8333-333333333c02', viewed);
  if (select state from view_as_session(v_id, actor, '33333333-3333-4333-8333-333333333c02')) <> 'signed_out' then
    raise exception 'a session stayed live after its sign-in expired';
  end if;
  if (select state from view_as_session(v_id, actor, live)) <> 'signed_out' then
    raise exception 'another sign-in did not see that the session''s sign-in ended';
  end if;
  insert into ci_view_as values ('signed_out', v_id);
  select id into v_id from start_view_as_session(actor, live, viewed);
  perform pg_temp.ci_expect_one_end((select id from ci_view_as where name = 'signed_out'), 'signed_out', viewed);

  update view_as_sessions
     set created_at = now() - interval '40 minutes', expires_at = now() - interval '10 minutes'
   where id = v_id
  returning expires_at into v_expires;
  insert into ci_view_as values ('expired_then_started', v_id);
  select id into v_id from start_view_as_session(actor, live, viewed);
  perform pg_temp.ci_expect_one_end((select id from ci_view_as where name = 'expired_then_started'), 'expired', viewed);
  if (select ended_at from view_as_sessions where id = (select id from ci_view_as where name = 'expired_then_started')) <> v_expires then
    raise exception 'a start did not record the true expiry of the previous session';
  end if;

  update instructors set auth_user_id = '11111111-1111-4111-8111-111111111c03' where id = viewed;
  insert into ci_view_as values ('moved', v_id);
  select id into v_id from start_view_as_session(actor, live, '22222222-2222-4222-8222-222222222c04');
  perform pg_temp.ci_expect_one_end((select id from ci_view_as where name = 'moved'), 'target_changed', viewed);
  update instructors set auth_user_id = '11111111-1111-4111-8111-111111111c02' where id = viewed;

  update view_as_sessions
     set created_at = now() - interval '40 minutes', expires_at = now() - interval '10 minutes'
   where id = v_id
  returning expires_at into v_expires;
  if end_expired_view_as_sessions() <> 1 then
    raise exception 'the daily job did not end exactly the one expired session';
  end if;
  perform pg_temp.ci_expect_one_end(v_id, 'expired', '22222222-2222-4222-8222-222222222c04');
  if (select ended_at from view_as_sessions where id = v_id) <> v_expires then
    raise exception 'the daily job did not record the true expiry';
  end if;
  if end_expired_view_as_sessions() <> 0 then
    raise exception 'the daily job ended a session twice';
  end if;
end
$$;

do $$
declare
  actor constant uuid := '11111111-1111-4111-8111-111111111c01';
  leaving constant uuid := '11111111-1111-4111-8111-111111111c05';
  live constant uuid := '33333333-3333-4333-8333-333333333c01';
  viewed constant uuid := '22222222-2222-4222-8222-222222222c04';
  v_live uuid;
  v_leaving uuid;
  v_ended uuid := (select id from ci_view_as where name = 'second');
begin
  select id into v_live from start_view_as_session(actor, live, viewed);
  select id into v_leaving from start_view_as_session(leaving, '33333333-3333-4333-8333-333333333c05', '22222222-2222-4222-8222-222222222c02');
  delete from auth.users where id = leaving;
  if exists (select 1 from view_as_sessions where id = v_leaving) then
    raise exception 'a session outlived its admin';
  end if;
  if (select count(*) from pg_temp.ci_view_as_ends(v_leaving)) <> 1
     or (select reason from pg_temp.ci_view_as_ends(v_leaving)) <> 'permission_lost' then
    raise exception 'deleting the admin did not audit the end once as permission_lost';
  end if;

  delete from instructors where id = viewed;
  delete from auth.users where id = '11111111-1111-4111-8111-111111111c04';
  if exists (select 1 from view_as_sessions where id = v_live) then
    raise exception 'a session outlived the viewed person';
  end if;
  if (select count(*) from pg_temp.ci_view_as_ends(v_live)) <> 1
     or (select reason from pg_temp.ci_view_as_ends(v_live)) <> 'target_changed' then
    raise exception 'deleting the viewed person did not audit the end once as target_changed';
  end if;
  if (select count(*) from pg_temp.ci_view_as_ends(v_ended)) <> 1 then
    raise exception 'deleting an already ended session audited it again';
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
    'public.end_view_as_session(uuid,uuid,text)',
    'public.end_expired_view_as_sessions()'
  ] loop
    if has_function_privilege('anon', f, 'execute')
       or has_function_privilege('authenticated', f, 'execute') then
      raise exception 'a client role can execute %', f;
    end if;
    if not has_function_privilege('service_role', f, 'execute') then
      raise exception 'service_role cannot execute %', f;
    end if;
  end loop;
  if has_function_privilege('anon', 'public.view_as_session_audit_end()', 'execute')
     or has_function_privilege('authenticated', 'public.view_as_session_audit_end()', 'execute') then
    raise exception 'a client role can execute the end audit trigger function';
  end if;
  if not (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.view_as_sessions'::regclass) then
    raise exception 'view_as_sessions does not force row level security';
  end if;
end
$$;

create extension if not exists dblink;

do $$
declare
  v_conn text := 'dbname=' || current_database() || ' user=' || current_user;
  v_first uuid;
  v_second uuid;
  v_ended_first boolean;
  v_ended_second boolean;
begin
  perform dblink_connect('view_as_first', v_conn);
  perform dblink_connect('view_as_second', v_conn);
  perform dblink_exec('view_as_first', $q$
    insert into auth.users (id, email) values
      ('11111111-1111-4111-8111-111111111c11', 'ci-race-viewer@example.com'),
      ('11111111-1111-4111-8111-111111111c12', 'ci-race-viewed@example.com');
    insert into auth.sessions (id, user_id) values
      ('33333333-3333-4333-8333-333333333c11', '11111111-1111-4111-8111-111111111c11'),
      ('33333333-3333-4333-8333-333333333c12', '11111111-1111-4111-8111-111111111c11');
    insert into instructors (id, auth_user_id, email, approval_status, is_active)
    values ('22222222-2222-4222-8222-222222222c12', '11111111-1111-4111-8111-111111111c12',
            'ci-race-viewed@example.com', 'approved', true)$q$);

  perform dblink_exec('view_as_first', 'begin');
  select id into v_first from dblink('view_as_first', $q$
    select id from start_view_as_session('11111111-1111-4111-8111-111111111c11',
      '33333333-3333-4333-8333-333333333c11', '22222222-2222-4222-8222-222222222c12')$q$) as t (id uuid);
  perform dblink_send_query('view_as_second', $q$
    select id from start_view_as_session('11111111-1111-4111-8111-111111111c11',
      '33333333-3333-4333-8333-333333333c12', '22222222-2222-4222-8222-222222222c12')$q$);
  perform pg_sleep(0.5);
  if dblink_is_busy('view_as_second') = 0 then
    raise exception 'a second start by the same admin did not wait for the first';
  end if;
  perform dblink_exec('view_as_first', 'commit');
  select id into v_second from dblink_get_result('view_as_second') as t (id uuid);
  perform * from dblink_get_result('view_as_second') as t (id uuid);
  if v_first is null or v_second is null or v_first = v_second then
    raise exception 'two starts at once did not both get a session';
  end if;
  if (select n from dblink('view_as_first', $q$
        select count(*) from view_as_sessions
         where actor_user_id = '11111111-1111-4111-8111-111111111c11' and ended_at is null$q$) as t (n bigint)) <> 1 then
    raise exception 'two starts at once left more than one open session';
  end if;
  if (select r from dblink('view_as_first', format($q$
        select string_agg(coalesce(end_reason, 'open'), ',' order by created_at)
          from view_as_sessions where id in (%L, %L)$q$, v_first, v_second)) as t (r text)) <> 'replaced,open' then
    raise exception 'the first of two starts at once was not ended as replaced';
  end if;

  perform dblink_exec('view_as_first', 'begin');
  select ended into v_ended_first from dblink('view_as_first', format($q$
    select end_view_as_session(%L, '11111111-1111-4111-8111-111111111c11', 'exit')$q$, v_second)) as t (ended boolean);
  perform dblink_send_query('view_as_second', format($q$
    select end_view_as_session(%L, '11111111-1111-4111-8111-111111111c11', 'signed_out')$q$, v_second));
  perform pg_sleep(0.5);
  if dblink_is_busy('view_as_second') = 0 then
    raise exception 'a second end of the same session did not wait for the first';
  end if;
  perform dblink_exec('view_as_first', 'commit');
  select ended into v_ended_second from dblink_get_result('view_as_second') as t (ended boolean);
  perform * from dblink_get_result('view_as_second') as t (ended boolean);
  if not v_ended_first or v_ended_second then
    raise exception 'two ends at once did not report exactly one change';
  end if;
  if (select r from dblink('view_as_first', format($q$
        select string_agg(metadata ->> 'reason', ',' order by metadata ->> 'reason') from audit_log
         where action = 'view_as.end'
           and metadata ->> 'view_as_session_id' in (%L, %L)$q$, v_first, v_second)) as t (r text)) <> 'exit,replaced' then
    raise exception 'two starts and two ends at once did not write exactly one end audit row per session';
  end if;

  perform dblink_exec('view_as_first', format($q$
    delete from audit_log where metadata ->> 'view_as_session_id' in (%L, %L);
    delete from instructors where id = '22222222-2222-4222-8222-222222222c12';
    delete from auth.users where id in ('11111111-1111-4111-8111-111111111c11', '11111111-1111-4111-8111-111111111c12')$q$,
    v_first, v_second));
  perform dblink_disconnect('view_as_first');
  perform dblink_disconnect('view_as_second');
end
$$;

rollback;
\echo 'View-as session checks passed.'
