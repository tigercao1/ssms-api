\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111b01', 'ci-link-a@example.com'),
  ('11111111-1111-4111-8111-111111111b02', 'ci-link-b@example.com');
insert into instructors (id, auth_user_id, email, approval_status, is_active) values
  ('22222222-2222-4222-8222-222222222b01', '11111111-1111-4111-8111-111111111b01', 'ci-link-a@example.com', 'approved', true),
  ('22222222-2222-4222-8222-222222222b02', '11111111-1111-4111-8111-111111111b02', 'ci-link-b@example.com', 'approved', true);
insert into customers (id, shopify_customer_id, first_name, last_name, email) values
  ('77777777-7777-4777-8777-777777777b01', 5101, 'Ada', 'Class', 'ada@example.com'),
  ('77777777-7777-4777-8777-777777777b02', null, 'Pat', 'Parent', 'parent@example.com'),
  ('77777777-7777-4777-8777-777777777b03', 5103, 'Zed', 'Class', 'zed@example.com');
insert into classes (id, instructor_id, starts_at, ends_at, status) values
  ('44444444-4444-4444-8444-444444444b01', '22222222-2222-4222-8222-222222222b01', '2026-12-01 10:00Z', '2026-12-01 12:00Z', 'scheduled');
insert into class_participants (class_id, customer_id) values
  ('44444444-4444-4444-8444-444444444b01', '77777777-7777-4777-8777-777777777b01'),
  ('44444444-4444-4444-8444-444444444b01', '77777777-7777-4777-8777-777777777b03');
insert into document_templates (id, kind, audience, title_en, slug) values
  ('33333333-3333-4333-8333-333333333b01', 'form', 'customer', 'CI link waiver', 'ci-link-waiver');
insert into document_assignments (id, template_id, subject_type, subject_id, status, form_version, signer_email, signer_name, completed_at) values
  ('55555555-5555-4555-8555-555555555b01', '33333333-3333-4333-8333-333333333b01', 'customer', '77777777-7777-4777-8777-777777777b02', 'completed', 1, 'parent@example.com', 'Kid One', '2026-11-01Z'),
  ('55555555-5555-4555-8555-555555555b02', '33333333-3333-4333-8333-333333333b01', 'customer', '77777777-7777-4777-8777-777777777b02', 'completed', 1, 'parent@example.com', 'Kid Two', '2026-11-02Z'),
  ('55555555-5555-4555-8555-555555555b03', '33333333-3333-4333-8333-333333333b01', 'customer', '77777777-7777-4777-8777-777777777b02', 'completed', 1, 'parent@example.com', 'Kid One', '2026-11-05Z'),
  ('55555555-5555-4555-8555-555555555b04', '33333333-3333-4333-8333-333333333b01', 'customer', '77777777-7777-4777-8777-777777777b01', 'completed', 1, 'ada@example.com', 'Ada Class', '2026-11-03Z'),
  ('55555555-5555-4555-8555-555555555b05', '33333333-3333-4333-8333-333333333b01', 'customer', '77777777-7777-4777-8777-777777777b02', 'completed', 1, 'parent@example.com', 'Old Kid', '2026-05-01Z'),
  ('55555555-5555-4555-8555-555555555b06', '33333333-3333-4333-8333-333333333b01', 'customer', '77777777-7777-4777-8777-777777777b02', 'completed', 1, 'parent@example.com', 'Kid Three', '2026-11-06Z'),
  ('55555555-5555-4555-8555-555555555b07', '33333333-3333-4333-8333-333333333b01', 'customer', '77777777-7777-4777-8777-777777777b02', 'completed', 1, 'parent@example.com', 'Kid Four', '2026-11-07Z');
insert into document_assignments (id, template_id, subject_type, subject_id, status, form_version, signer_email) values
  ('55555555-5555-4555-8555-555555555b08', '33333333-3333-4333-8333-333333333b01', 'customer', '77777777-7777-4777-8777-777777777b02', 'assigned', 1, 'parent@example.com');

do $$
declare
  v_a text := instructor_waiver_code('22222222-2222-4222-8222-222222222b01');
  v_b text := instructor_waiver_code('22222222-2222-4222-8222-222222222b02');
begin
  if v_a !~ '^[a-km-np-z2-9]{12}$' or v_b !~ '^[a-km-np-z2-9]{12}$' then
    raise exception 'a waiver code has the wrong format: %, %', v_a, v_b;
  end if;
  if v_a = v_b then
    raise exception 'two instructors got the same waiver code';
  end if;
  if instructor_waiver_code('22222222-2222-4222-8222-222222222b01') <> v_a then
    raise exception 'asking again changed the waiver code';
  end if;
  if position(replace('22222222-2222-4222-8222-222222222b01', '-', '') in v_a) > 0 then
    raise exception 'the waiver code contains the instructor id';
  end if;
  begin
    perform instructor_waiver_code('22222222-2222-4222-8222-2222222220ff');
    raise exception 'a code was created for an unknown instructor';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into instructor_waiver_codes (instructor_id, code)
    values ('22222222-2222-4222-8222-222222222b02', 'abcdefghijkm');
    raise exception 'an instructor got a second waiver code';
  exception when unique_violation then null;
  end;
  begin
    update instructor_waiver_codes set code = v_a
     where instructor_id = '22222222-2222-4222-8222-222222222b02';
    raise exception 'two instructors could share a waiver code';
  exception when unique_violation then null;
  end;

  if not link_waiver_signature('55555555-5555-4555-8555-555555555b01', v_a, ' kid one ')
     or not link_waiver_signature('55555555-5555-4555-8555-555555555b02', v_a, 'Kid Two')
     or not link_waiver_signature('55555555-5555-4555-8555-555555555b03', v_a, 'Kid One')
     or not link_waiver_signature('55555555-5555-4555-8555-555555555b04', v_a, 'Ada Class')
     or not link_waiver_signature('55555555-5555-4555-8555-555555555b05', v_a, 'Old Kid')
     or not link_waiver_signature('55555555-5555-4555-8555-555555555b06', v_b, 'Kid Three')
     or not link_waiver_signature('55555555-5555-4555-8555-555555555b07', v_a, 'Kid Four') then
    raise exception 'a signature with a valid code was not linked';
  end if;
  if link_waiver_signature('55555555-5555-4555-8555-555555555b07', v_b, 'Kid Four') then
    raise exception 'a signature was linked twice';
  end if;
  if link_waiver_signature('55555555-5555-4555-8555-555555555b06', 'zzzzzzzzzzzz', 'Kid Three')
     or link_waiver_signature('55555555-5555-4555-8555-555555555b06', null, 'Kid Three') then
    raise exception 'an unknown code reported a link';
  end if;
  if link_waiver_signature('55555555-5555-4555-8555-555555555b08', v_a, 'Pending Kid') then
    raise exception 'an unsigned assignment was linked';
  end if;
  if link_waiver_signature('55555555-5555-4555-8555-5555555550ff', v_a, 'Nobody') then
    raise exception 'a missing assignment was linked';
  end if;
  if (select string_agg(assignment_id::text || '=' || instructor_id::text || '=' || student_name, ',' order by assignment_id)
        from waiver_signature_instructors
       where assignment_id in ('55555555-5555-4555-8555-555555555b01', '55555555-5555-4555-8555-555555555b07'))
     <> '55555555-5555-4555-8555-555555555b01=22222222-2222-4222-8222-222222222b01=kid one,'
        '55555555-5555-4555-8555-555555555b07=22222222-2222-4222-8222-222222222b01=Kid Four' then
    raise exception 'the links were stored wrong';
  end if;
end
$$;

do $$
declare
  v_rows text[];
begin
  select array_agg(name || ':' || coalesce((signed_at at time zone 'UTC')::date::text, '-'))
    into v_rows
    from instructor_student_signatures('22222222-2222-4222-8222-222222222b01', '', 100);
  if v_rows <> array['Ada Class:2026-11-03', 'Kid Four:2026-11-07', 'Kid One:2026-11-05',
                     'Kid Two:2026-11-02', 'Old Kid:2026-05-01', 'Zed Class:-'] then
    raise exception 'instructor A students were %', v_rows;
  end if;

  select array_agg(name)
    into v_rows
    from instructor_student_signatures('22222222-2222-4222-8222-222222222b02', null, 100);
  if v_rows <> array['Kid Three'] then
    raise exception 'instructor B saw %', v_rows;
  end if;

  select array_agg(name)
    into v_rows
    from instructor_student_signatures('22222222-2222-4222-8222-222222222b01', ' KID ', 100);
  if v_rows <> array['Kid Four', 'Kid One', 'Kid Two', 'Old Kid'] then
    raise exception 'the name search over linked students returned %', v_rows;
  end if;

  select array_agg(name)
    into v_rows
    from instructor_student_signatures('22222222-2222-4222-8222-222222222b01', 'class', 100);
  if v_rows <> array['Ada Class', 'Zed Class'] then
    raise exception 'the name search over class students returned %', v_rows;
  end if;

  if exists (select 1 from instructor_student_signatures('22222222-2222-4222-8222-222222222b01', 'parent@', 100)) then
    raise exception 'a linked student was found by the parent email';
  end if;

  select array_agg(name)
    into v_rows
    from instructor_student_signatures('22222222-2222-4222-8222-222222222b01', '', 3);
  if v_rows <> array['Ada Class', 'Kid Four', 'Kid One'] then
    raise exception 'the limit across both sources returned %', v_rows;
  end if;

  select array_agg(name)
    into v_rows
    from instructor_student_signatures('22222222-2222-4222-8222-222222222b01', '', 1);
  if v_rows <> array['Ada Class'] then
    raise exception 'a limit of one returned %', v_rows;
  end if;
end
$$;

do $$
begin
  delete from instructors where id = '22222222-2222-4222-8222-222222222b02';
  if exists (select 1 from instructor_waiver_codes where instructor_id = '22222222-2222-4222-8222-222222222b02')
     or exists (select 1 from waiver_signature_instructors where instructor_id = '22222222-2222-4222-8222-222222222b02') then
    raise exception 'a deleted instructor left a code or links behind';
  end if;
  if not exists (select 1 from document_assignments where id = '55555555-5555-4555-8555-555555555b06') then
    raise exception 'deleting an instructor deleted a customer signature';
  end if;
end
$$;

create extension if not exists dblink;

do $$
declare
  v_conn text := 'dbname=' || current_database() || ' user=' || current_user;
  v_first text;
  v_second text;
begin
  perform dblink_connect('code_first', v_conn);
  perform dblink_connect('code_second', v_conn);
  perform dblink_exec('code_first', $q$
    insert into auth.users (id, email) values ('11111111-1111-4111-8111-111111111b09', 'ci-link-race@example.com');
    insert into instructors (id, auth_user_id, email, approval_status, is_active)
    values ('22222222-2222-4222-8222-222222222b09', '11111111-1111-4111-8111-111111111b09',
            'ci-link-race@example.com', 'approved', true)$q$);

  perform dblink_exec('code_first', 'begin');
  select code into v_first from dblink('code_first',
    $q$select instructor_waiver_code('22222222-2222-4222-8222-222222222b09')$q$) as t (code text);
  perform dblink_send_query('code_second',
    $q$select instructor_waiver_code('22222222-2222-4222-8222-222222222b09')$q$);
  perform pg_sleep(0.5);
  if dblink_is_busy('code_second') = 0 then
    raise exception 'a second first request for a waiver code did not wait for the first';
  end if;
  perform dblink_exec('code_first', 'commit');
  select code into v_second from dblink_get_result('code_second') as t (code text);
  perform * from dblink_get_result('code_second') as t (code text);
  if v_second is distinct from v_first then
    raise exception 'concurrent first requests got different codes: % and %', v_first, v_second;
  end if;
  if (select n from dblink('code_first',
        $q$select count(*) from instructor_waiver_codes where instructor_id = '22222222-2222-4222-8222-222222222b09'$q$)
        as t (n bigint)) <> 1 then
    raise exception 'concurrent first requests stored more than one code';
  end if;

  perform dblink_exec('code_first', $q$
    delete from instructors where id = '22222222-2222-4222-8222-222222222b09';
    delete from auth.users where id = '11111111-1111-4111-8111-111111111b09'$q$);
  perform dblink_disconnect('code_first');
  perform dblink_disconnect('code_second');
end
$$;

set local role anon;
do $$
begin
  perform 1 from instructor_waiver_codes;
  raise exception 'anon could read instructor_waiver_codes';
exception when insufficient_privilege then null;
end
$$;
do $$
begin
  perform 1 from waiver_signature_instructors;
  raise exception 'anon could read waiver_signature_instructors';
exception when insufficient_privilege then null;
end
$$;
do $$
begin
  perform link_waiver_signature('55555555-5555-4555-8555-555555555b01', 'abcdefghijkm', 'X');
  raise exception 'anon could call link_waiver_signature';
exception when insufficient_privilege then null;
end
$$;
do $$
begin
  perform instructor_waiver_code('22222222-2222-4222-8222-222222222b01');
  raise exception 'anon could call instructor_waiver_code';
exception when insufficient_privilege then null;
end
$$;
reset role;

set local role authenticated;
do $$
begin
  perform 1 from instructor_waiver_codes;
  raise exception 'authenticated could read instructor_waiver_codes';
exception when insufficient_privilege then null;
end
$$;
reset role;

rollback;
