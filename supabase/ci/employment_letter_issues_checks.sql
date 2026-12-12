\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email)
values ('11111111-1111-4111-8111-111111111329', 'ci-letter-issues@example.com');
insert into instructors (id, auth_user_id, email, display_name_en)
values ('22222222-2222-4222-8222-222222222329', '11111111-1111-4111-8111-111111111329',
        'ci-letter-issues@example.com', 'CI Letter Issues');

do $$
declare
  i constant uuid := '22222222-2222-4222-8222-222222222329';
  r record;
begin
  select * into r from public.issue_employment_letter(i, '2026/27', '2026-11-02', 'SSL-A', 2);
  if not r.allowed or r.remaining <> 1 then
    raise exception 'the first date was not issued: %', r;
  end if;

  select * into r from public.issue_employment_letter(i, '2026/27', '2026-11-02', 'SSL-A2', 2);
  if not r.allowed or r.remaining <> 1 then
    raise exception 'a same-day re-download used another letter: %', r;
  end if;
  if (select reference from employment_letter_issues
       where instructor_id = i and issued_on = '2026-11-02') <> 'SSL-A' then
    raise exception 'a same-day re-download replaced the stored reference';
  end if;

  select * into r from public.issue_employment_letter(i, '2026/27', '2026-12-11', 'SSL-B', 2);
  if not r.allowed or r.remaining <> 0 then
    raise exception 'the second date was not issued: %', r;
  end if;

  select * into r from public.issue_employment_letter(i, '2026/27', '2027-01-05', 'SSL-C', 2);
  if r.allowed or r.remaining <> 0 then
    raise exception 'a third date in the season was issued: %', r;
  end if;
  if exists (select 1 from employment_letter_issues
              where instructor_id = i and issued_on = '2027-01-05') then
    raise exception 'a refused issue was recorded';
  end if;

  select * into r from public.issue_employment_letter(i, '2026/27', '2026-12-11', 'SSL-B', 2);
  if not r.allowed or r.remaining <> 0 then
    raise exception 'a date already issued was refused once the season was used up: %', r;
  end if;

  select * into r from public.issue_employment_letter(i, '2027/28', '2027-11-02', 'SSL-D', 2);
  if not r.allowed or r.remaining <> 1 then
    raise exception 'a new season did not reset the count: %', r;
  end if;

  select * into r from public.issue_employment_letter(i, 'no-season', '2027-01-05', 'SSL-E', 2);
  if not r.allowed or r.remaining <> 1 then
    raise exception 'the no-season key did not count on its own: %', r;
  end if;
end
$$;

do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated'] loop
    if has_table_privilege(role_name, 'employment_letter_issues', 'select')
       or has_table_privilege(role_name, 'employment_letter_issues', 'insert') then
      raise exception '% can read or write employment_letter_issues', role_name;
    end if;
    if has_function_privilege(role_name,
         'public.issue_employment_letter(uuid, text, date, text, int)', 'execute') then
      raise exception '% can execute issue_employment_letter', role_name;
    end if;
  end loop;
  if not has_function_privilege('service_role',
       'public.issue_employment_letter(uuid, text, date, text, int)', 'execute') then
    raise exception 'service_role cannot execute issue_employment_letter';
  end if;
  if not (select relrowsecurity and relforcerowsecurity from pg_class
           where oid = 'public.employment_letter_issues'::regclass) then
    raise exception 'employment_letter_issues does not force row level security';
  end if;
end
$$;

rollback;

create extension if not exists dblink;

insert into auth.users (id, email)
values ('11111111-1111-4111-8111-11111111132a', 'ci-letter-race@example.com');
insert into instructors (id, auth_user_id, email, display_name_en)
values ('22222222-2222-4222-8222-22222222232a', '11111111-1111-4111-8111-11111111132a',
        'ci-letter-race@example.com', 'CI Letter Race');
insert into employment_letter_issues (instructor_id, season_key, issued_on, reference)
values ('22222222-2222-4222-8222-22222222232a', '2026/27', '2026-11-02', 'SSL-RACE-A');

do $$
declare
  i constant uuid := '22222222-2222-4222-8222-22222222232a';
  conn text := 'dbname=' || current_database()
    || ' user=' || current_user
    || ' port=' || current_setting('port')
    || ' host=' || split_part(current_setting('unix_socket_directories'), ',', 1);
  call_one text := format(
    'select allowed::text from public.issue_employment_letter(%L, ''2026/27'', ''2026-12-11'', ''SSL-RACE-B'', 2)', i);
  call_two text := format(
    'select allowed::text from public.issue_employment_letter(%L, ''2026/27'', ''2026-12-12'', ''SSL-RACE-C'', 2)', i);
  first boolean;
  second boolean;
begin
  perform dblink_connect('letter_one', conn);
  perform dblink_connect('letter_two', conn);
  perform dblink_exec('letter_one', 'begin');
  select r::boolean into first from dblink('letter_one', call_one) as t(r text);
  perform dblink_send_query('letter_two', call_two);
  perform pg_sleep(0.5);
  if dblink_is_busy('letter_two') <> 1 then
    raise exception 'the second letter did not wait for the first';
  end if;
  perform dblink_exec('letter_one', 'commit');
  select r::boolean into second from dblink_get_result('letter_two') as t(r text);
  perform * from dblink_get_result('letter_two') as t(r text);
  perform dblink_disconnect('letter_one');
  perform dblink_disconnect('letter_two');

  if not first or second then
    raise exception 'two concurrent letters for the last slot should allow exactly the first: % %', first, second;
  end if;
  if (select count(*) from employment_letter_issues where instructor_id = i) <> 2 then
    raise exception 'two concurrent letters exceeded the season limit';
  end if;
end
$$;

delete from employment_letter_issues where instructor_id = '22222222-2222-4222-8222-22222222232a';
delete from instructors where id = '22222222-2222-4222-8222-22222222232a';
delete from auth.users where id = '11111111-1111-4111-8111-11111111132a';

\echo 'Employment letter issue checks passed.'
