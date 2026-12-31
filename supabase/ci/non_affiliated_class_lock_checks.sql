\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111c11', 'ci-lock-a@example.com'),
  ('11111111-1111-4111-8111-111111111c12', 'ci-lock-n@example.com');
insert into instructors (id, auth_user_id, email, approval_status, is_active, instructor_type) values
  ('22222222-2222-4222-8222-222222222c11', '11111111-1111-4111-8111-111111111c11', 'ci-lock-a@example.com', 'approved', true, 'affiliated'),
  ('22222222-2222-4222-8222-222222222c12', '11111111-1111-4111-8111-111111111c12', 'ci-lock-n@example.com', 'approved', true, 'non_affiliated');
insert into lesson_types (id, name_en, duration_min)
values ('44444444-4444-4444-8444-444444444c11', 'CI Lock 1h', 60);
insert into classes (id, instructor_id, starts_at, ends_at, status) values
  ('55555555-5555-4555-8555-555555555c11', '22222222-2222-4222-8222-222222222c12',
   now() - interval '3 days', now() - interval '3 days' + interval '1 hour', 'scheduled'),
  ('55555555-5555-4555-8555-555555555c12', '22222222-2222-4222-8222-222222222c11',
   now() + interval '3 days', now() + interval '3 days' + interval '1 hour', 'scheduled'),
  ('55555555-5555-4555-8555-555555555c13', '22222222-2222-4222-8222-222222222c12',
   now() + interval '4 days', now() + interval '4 days' + interval '1 hour', 'cancelled');

do $$
declare
  n uuid := '22222222-2222-4222-8222-222222222c12';
  a uuid := '22222222-2222-4222-8222-222222222c11';
  past uuid := '55555555-5555-4555-8555-555555555c11';
  upcoming uuid := '55555555-5555-4555-8555-555555555c12';
  cancelled uuid := '55555555-5555-4555-8555-555555555c13';
  result jsonb;
begin
  begin
    perform book_classes(null, jsonb_build_array(jsonb_build_object(
      'id', '55555555-5555-4555-8555-555555555c19', 'instructor_id', n,
      'starts_at', now() + interval '5 days', 'ends_at', now() + interval '5 days 1 hour')));
    raise exception 'book_classes booked an upcoming class for a non-affiliated instructor';
  exception when sqlstate 'SBNA1' then null;
  end;

  perform book_classes(null, jsonb_build_array(jsonb_build_object(
    'id', '55555555-5555-4555-8555-555555555c18', 'instructor_id', n, 'status', 'completed',
    'starts_at', now() - interval '6 days', 'ends_at', now() - interval '6 days' + interval '1 hour')));

  perform set_class_status(past, 'completed');
  perform rebook_class(past, jsonb_build_object(
    'instructor_id', n, 'starts_at', now() - interval '2 days',
    'ends_at', now() - interval '2 days' + interval '1 hour', 'notes', 'settled'), null);
  if (select notes from classes where id = past) <> 'settled' then
    raise exception 'a past class of a non-affiliated instructor could not be edited';
  end if;

  update classes set status = 'scheduled' where id = past;
  begin
    perform rebook_class(past, jsonb_build_object(
      'instructor_id', n, 'starts_at', now() + interval '2 days',
      'ends_at', now() + interval '2 days' + interval '1 hour'), null);
    raise exception 'a past class of a non-affiliated instructor was moved into the future';
  exception when sqlstate 'SBNA1' then null;
  end;

  perform set_class_status(past, 'completed');
  perform rebook_class(past, jsonb_build_object(
    'instructor_id', n, 'starts_at', now() + interval '2 days',
    'ends_at', now() + interval '2 days' + interval '1 hour'), null);
  begin
    perform set_class_status(past, 'scheduled');
    raise exception 'a completed class of a non-affiliated instructor was moved into the future and set back to scheduled';
  exception when sqlstate 'SBNA1' then null;
  end;
  if (select status from classes where id = past) <> 'completed' then
    raise exception 'a refused status change still changed the class';
  end if;
  perform rebook_class(past, jsonb_build_object(
    'instructor_id', n, 'starts_at', now() - interval '2 days',
    'ends_at', now() - interval '2 days' + interval '1 hour'), null);

  begin
    perform rebook_class(upcoming, jsonb_build_object(
      'instructor_id', n, 'starts_at', now() + interval '3 days',
      'ends_at', now() + interval '3 days' + interval '1 hour'), null);
    raise exception 'an upcoming class was reassigned to a non-affiliated instructor';
  exception when sqlstate 'SBNA1' then null;
  end;

  begin
    perform set_class_status(cancelled, 'scheduled');
    raise exception 'an upcoming class of a non-affiliated instructor was restored';
  exception when sqlstate 'SBNA1' then null;
  end;

  result := set_instructor_type(a, 'non_affiliated');
  if result <> '{"outcome": "upcoming_classes", "from": "affiliated", "count": 1}'::jsonb then
    raise exception 'set_instructor_type with an upcoming class returned %', result;
  end if;
  if (select instructor_type from instructors where id = a) <> 'affiliated' then
    raise exception 'set_instructor_type changed the type despite an upcoming class';
  end if;

  begin
    update instructors set instructor_type = 'non_affiliated' where id = a;
    raise exception 'a direct update made an instructor with an upcoming class non-affiliated';
  exception when sqlstate 'SBNA2' then null;
  end;

  perform set_class_status(upcoming, 'cancelled');
  result := set_instructor_type(a, 'non_affiliated');
  if result <> '{"outcome": "updated", "from": "affiliated"}'::jsonb then
    raise exception 'set_instructor_type without upcoming classes returned %', result;
  end if;
  result := set_instructor_type(a, 'non_affiliated');
  if result <> '{"outcome": "unchanged", "from": "non_affiliated"}'::jsonb then
    raise exception 'set_instructor_type to the current type returned %', result;
  end if;
  result := set_instructor_type(a, 'affiliated');
  if result <> '{"outcome": "updated", "from": "non_affiliated"}'::jsonb then
    raise exception 'set_instructor_type back to affiliated returned %', result;
  end if;
  result := set_instructor_type('22222222-2222-4222-8222-2222222220ff', 'affiliated');
  if result <> '{"outcome": "not_found"}'::jsonb then
    raise exception 'set_instructor_type for an unknown instructor returned %', result;
  end if;
end
$$;

insert into class_imports (id, filename) values
  ('66666666-6666-4666-8666-666666666c11', 'ci-lock.csv');
insert into class_import_rows (import_id, row_no, external_id, raw, instructor_id, lesson_type_id, starts_at, ends_at, status_to_set) values
  ('66666666-6666-4666-8666-666666666c11', 1, 'ci-lock-1', '{}', '22222222-2222-4222-8222-222222222c12',
   '44444444-4444-4444-8444-444444444c11', now() + interval '8 days', now() + interval '8 days 1 hour', 'scheduled'),
  ('66666666-6666-4666-8666-666666666c11', 2, 'ci-lock-2', '{}', '22222222-2222-4222-8222-222222222c12',
   '44444444-4444-4444-8444-444444444c11', now() - interval '8 days', now() - interval '8 days' + interval '1 hour', 'scheduled'),
  ('66666666-6666-4666-8666-666666666c11', 3, 'ci-lock-3', '{}', '22222222-2222-4222-8222-222222222c12',
   '44444444-4444-4444-8444-444444444c11', now() + interval '9 days', now() + interval '9 days 1 hour', 'cancelled'),
  ('66666666-6666-4666-8666-666666666c11', 4, 'ci-lock-4', '{}', '22222222-2222-4222-8222-222222222c11',
   '44444444-4444-4444-8444-444444444c11', now() + interval '8 days', now() + interval '8 days 1 hour', 'scheduled');

do $$
declare
  counts jsonb := commit_class_import('66666666-6666-4666-8666-666666666c11', null);
begin
  if counts ->> 'created' <> '3' or counts ->> 'skipped' <> '1' then
    raise exception 'commit_class_import counts: %', counts;
  end if;
  if exists (select 1 from classes where import_external_id = 'ci-lock-1') then
    raise exception 'commit_class_import created an upcoming class for a non-affiliated instructor';
  end if;
  if (select status from classes where import_external_id = 'ci-lock-2') <> 'completed'
     or (select status from classes where import_external_id = 'ci-lock-3') <> 'cancelled'
     or (select status from classes where import_external_id = 'ci-lock-4') <> 'scheduled' then
    raise exception 'commit_class_import skipped more than the upcoming class of the non-affiliated instructor';
  end if;
end
$$;

rollback;

create extension if not exists dblink;

do $$
declare
  v_conn text := 'dbname=' || current_database() || ' user=' || current_user;
  v_result jsonb;
  v_error text;
begin
  perform dblink_connect('lock_setup', v_conn);
  perform dblink_connect('lock_first', v_conn);
  perform dblink_connect('lock_second', v_conn);
  perform dblink_exec('lock_setup', $q$
    insert into auth.users (id, email) values
      ('11111111-1111-4111-8111-111111111c21', 'ci-lock-race-1@example.com'),
      ('11111111-1111-4111-8111-111111111c22', 'ci-lock-race-2@example.com'),
      ('11111111-1111-4111-8111-111111111c23', 'ci-lock-race-3@example.com'),
      ('11111111-1111-4111-8111-111111111c24', 'ci-lock-race-4@example.com'),
      ('11111111-1111-4111-8111-111111111c25', 'ci-lock-race-5@example.com');
    insert into instructors (id, auth_user_id, email, approval_status, is_active, instructor_type) values
      ('22222222-2222-4222-8222-222222222c21', '11111111-1111-4111-8111-111111111c21', 'ci-lock-race-1@example.com', 'approved', true, 'affiliated'),
      ('22222222-2222-4222-8222-222222222c22', '11111111-1111-4111-8111-111111111c22', 'ci-lock-race-2@example.com', 'approved', true, 'affiliated'),
      ('22222222-2222-4222-8222-222222222c23', '11111111-1111-4111-8111-111111111c23', 'ci-lock-race-3@example.com', 'approved', true, 'affiliated'),
      ('22222222-2222-4222-8222-222222222c24', '11111111-1111-4111-8111-111111111c24', 'ci-lock-race-4@example.com', 'approved', true, 'affiliated'),
      ('22222222-2222-4222-8222-222222222c25', '11111111-1111-4111-8111-111111111c25', 'ci-lock-race-5@example.com', 'approved', true, 'non_affiliated');
    insert into classes (id, instructor_id, starts_at, ends_at, status) values
      ('55555555-5555-4555-8555-555555555c25', '22222222-2222-4222-8222-222222222c25',
       now() - interval '2 days', now() - interval '2 days' + interval '1 hour', 'scheduled')$q$);

  perform dblink_exec('lock_first', 'begin');
  perform * from dblink('lock_first', $q$select book_classes(null, jsonb_build_array(jsonb_build_object(
    'id', '55555555-5555-4555-8555-555555555c21', 'instructor_id', '22222222-2222-4222-8222-222222222c21',
    'starts_at', now() + interval '3 days', 'ends_at', now() + interval '3 days 1 hour')))::text$q$) as t (r text);
  perform dblink_send_query('lock_second',
    $q$select set_instructor_type('22222222-2222-4222-8222-222222222c21', 'non_affiliated')::text$q$);
  perform pg_sleep(0.5);
  if dblink_is_busy('lock_second') = 0 then
    raise exception 'a type change did not wait for a booking in progress';
  end if;
  perform dblink_exec('lock_first', 'commit');
  select r::jsonb into v_result from dblink_get_result('lock_second') as t (r text);
  perform * from dblink_get_result('lock_second') as t (r text);
  if v_result <> '{"outcome": "upcoming_classes", "from": "affiliated", "count": 1}'::jsonb then
    raise exception 'a type change racing a booking returned %', v_result;
  end if;

  perform dblink_exec('lock_first', 'begin');
  perform * from dblink('lock_first',
    $q$select set_instructor_type('22222222-2222-4222-8222-222222222c22', 'non_affiliated')::text$q$) as t (r text);
  perform dblink_send_query('lock_second', $q$select book_classes(null, jsonb_build_array(jsonb_build_object(
    'id', '55555555-5555-4555-8555-555555555c22', 'instructor_id', '22222222-2222-4222-8222-222222222c22',
    'starts_at', now() + interval '3 days', 'ends_at', now() + interval '3 days 1 hour')))::text$q$);
  perform pg_sleep(0.5);
  if dblink_is_busy('lock_second') = 0 then
    raise exception 'a booking did not wait for a type change in progress';
  end if;
  perform dblink_exec('lock_first', 'commit');
  perform * from dblink_get_result('lock_second', false) as t (r text);
  v_error := dblink_error_message('lock_second');
  perform * from dblink_get_result('lock_second', false) as t (r text);
  if v_error not like '%non-affiliated and cannot take an upcoming class%' then
    raise exception 'a booking racing a type change ended with: %', v_error;
  end if;

  perform dblink_exec('lock_first', 'begin');
  perform dblink_exec('lock_first', $q$insert into classes (id, instructor_id, starts_at, ends_at, status) values
    ('55555555-5555-4555-8555-555555555c23', '22222222-2222-4222-8222-222222222c23',
     now() + interval '3 days', now() + interval '3 days 1 hour', 'scheduled')$q$);
  perform dblink_send_query('lock_second',
    $q$update instructors set instructor_type = 'non_affiliated' where id = '22222222-2222-4222-8222-222222222c23'$q$);
  perform pg_sleep(0.5);
  if dblink_is_busy('lock_second') = 0 then
    raise exception 'a direct type update did not wait for a class insert in progress';
  end if;
  perform dblink_exec('lock_first', 'commit');
  perform * from dblink_get_result('lock_second', false) as t (r text);
  v_error := dblink_error_message('lock_second');
  perform * from dblink_get_result('lock_second', false) as t (r text);
  if v_error not like '%has 1 upcoming classes%' then
    raise exception 'a direct type update racing a class insert ended with: %', v_error;
  end if;

  perform dblink_exec('lock_first', 'begin');
  perform dblink_exec('lock_first', $q$insert into classes (id, instructor_id, starts_at, ends_at, status) values
    ('55555555-5555-4555-8555-555555555c24', '22222222-2222-4222-8222-222222222c24',
     now() + interval '3 days', now() + interval '3 days 1 hour', 'scheduled')$q$);
  perform dblink_send_query('lock_second', $q$insert into classes (id, instructor_id, starts_at, ends_at, status) values
    ('55555555-5555-4555-8555-555555555c26', '22222222-2222-4222-8222-222222222c24',
     now() + interval '4 days', now() + interval '4 days 1 hour', 'scheduled')$q$);
  perform pg_sleep(0.5);
  if dblink_is_busy('lock_second') = 1 then
    raise exception 'two classes of one affiliated instructor could not be written in parallel';
  end if;
  perform * from dblink_get_result('lock_second') as t (r text);
  perform dblink_exec('lock_first', 'commit');

  perform dblink_exec('lock_first', 'begin');
  perform dblink_exec('lock_first',
    $q$update instructors set first_name = 'Busy' where id = '22222222-2222-4222-8222-222222222c25'$q$);
  perform dblink_send_query('lock_second', $q$select set_class_status('55555555-5555-4555-8555-555555555c25', 'completed')::text$q$);
  perform pg_sleep(0.5);
  if dblink_is_busy('lock_second') = 1 then
    raise exception 'settling a past class waited on the instructor row';
  end if;
  perform * from dblink_get_result('lock_second') as t (r text);
  perform dblink_exec('lock_first', 'commit');

  if (select n from dblink('lock_setup', $q$
        select count(*) from classes c join instructors i on i.id = c.instructor_id
         where i.id::text like '22222222-2222-4222-8222-222222222c2_'
           and i.instructor_type = 'non_affiliated'
           and c.status = 'scheduled' and c.ends_at > now()$q$) as t (n bigint)) <> 0 then
    raise exception 'a non-affiliated instructor holds an upcoming class after the races';
  end if;

  perform dblink_exec('lock_setup', $q$
    delete from classes where instructor_id::text like '22222222-2222-4222-8222-222222222c2_';
    delete from instructors where id::text like '22222222-2222-4222-8222-222222222c2_';
    delete from auth.users where id::text like '11111111-1111-4111-8111-111111111c2_'$q$);
  perform dblink_disconnect('lock_setup');
  perform dblink_disconnect('lock_first');
  perform dblink_disconnect('lock_second');
end
$$;

do $$
declare
  v_conn text := 'dbname=' || current_database() || ' user=' || current_user;
  v_error text;
begin
  perform dblink_connect('sync_setup', v_conn);
  perform dblink_connect('sync_first', v_conn);
  perform dblink_connect('sync_second', v_conn);
  perform dblink_exec('sync_setup', $q$
    insert into auth.users (id, email) values
      ('11111111-1111-4111-8111-111111111c31', 'ci-lock-sync@example.com');
    insert into instructors (id, auth_user_id, email, approval_status, is_active, instructor_type) values
      ('22222222-2222-4222-8222-222222222c31', '11111111-1111-4111-8111-111111111c31', 'ci-lock-sync@example.com', 'approved', true, 'affiliated')$q$);

  perform dblink_exec('sync_first', 'begin');
  perform * from dblink('sync_first', $q$select book_classes(null, jsonb_build_array(jsonb_build_object(
    'id', '55555555-5555-4555-8555-555555555c31', 'instructor_id', '22222222-2222-4222-8222-222222222c31',
    'starts_at', now() + interval '3 days', 'ends_at', now() + interval '3 days 1 hour')))::text$q$) as t (r text);
  perform dblink_send_query('sync_second',
    $q$select count(*)::text from sync_instructor_group_documents('22222222-2222-4222-8222-222222222c31')$q$);
  perform pg_sleep(0.3);
  perform * from dblink('sync_first', $q$select book_classes(null, jsonb_build_array(jsonb_build_object(
    'id', '55555555-5555-4555-8555-555555555c32', 'instructor_id', '22222222-2222-4222-8222-222222222c31',
    'starts_at', now() + interval '4 days', 'ends_at', now() + interval '4 days 1 hour')))::text$q$) as t (r text);
  perform dblink_exec('sync_first', 'commit');
  perform * from dblink_get_result('sync_second', false) as t (r text);
  v_error := dblink_error_message('sync_second');
  perform * from dblink_get_result('sync_second', false) as t (r text);
  if v_error <> 'OK' then
    raise exception 'a document sync waiting on a booking ended with: %', v_error;
  end if;

  perform dblink_exec('sync_first', 'begin');
  perform * from dblink('sync_first',
    $q$select count(*)::text from sync_instructor_group_documents('22222222-2222-4222-8222-222222222c31')$q$) as t (r text);
  perform dblink_send_query('sync_second', $q$select book_classes(null, jsonb_build_array(jsonb_build_object(
    'id', '55555555-5555-4555-8555-555555555c33', 'instructor_id', '22222222-2222-4222-8222-222222222c31',
    'starts_at', now() + interval '5 days', 'ends_at', now() + interval '5 days 1 hour')))::text$q$);
  perform pg_sleep(0.3);
  perform * from dblink('sync_first',
    $q$select set_instructor_type('22222222-2222-4222-8222-222222222c31', 'non_affiliated')::text$q$) as t (r text);
  perform dblink_exec('sync_first', 'commit');
  perform * from dblink_get_result('sync_second', false) as t (r text);
  v_error := dblink_error_message('sync_second');
  perform * from dblink_get_result('sync_second', false) as t (r text);
  if v_error <> 'OK' then
    raise exception 'a booking waiting on a document sync ended with: %', v_error;
  end if;
  if (select n from dblink('sync_setup', $q$select count(*) from classes
        where instructor_id = '22222222-2222-4222-8222-222222222c31' and status = 'scheduled'$q$) as t (n bigint)) <> 3 then
    raise exception 'bookings racing a document sync were lost';
  end if;

  perform dblink_exec('sync_setup', $q$
    delete from classes where instructor_id = '22222222-2222-4222-8222-222222222c31';
    delete from document_assignments where subject_id = '22222222-2222-4222-8222-222222222c31';
    delete from instructors where id = '22222222-2222-4222-8222-222222222c31';
    delete from auth.users where id = '11111111-1111-4111-8111-111111111c31'$q$);
  perform dblink_disconnect('sync_setup');
  perform dblink_disconnect('sync_first');
  perform dblink_disconnect('sync_second');
end
$$;
