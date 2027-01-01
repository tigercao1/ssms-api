\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111c01', 'ci-lw-a@example.com'),
  ('11111111-1111-4111-8111-111111111c02', 'ci-lw-b@example.com');
insert into instructors (id, auth_user_id, email, approval_status, is_active) values
  ('22222222-2222-4222-8222-222222222c01', '11111111-1111-4111-8111-111111111c01', 'ci-lw-a@example.com', 'approved', true),
  ('22222222-2222-4222-8222-222222222c02', '11111111-1111-4111-8111-111111111c02', 'ci-lw-b@example.com', 'approved', true);
insert into customers (id, shopify_customer_id, first_name, last_name, email) values
  ('77777777-7777-4777-8777-777777777c01', 6101, 'Ada', 'Class', 'ada-lw@example.com'),
  ('77777777-7777-4777-8777-777777777c02', null, 'Pat', 'Parent', 'parent-lw@example.com'),
  ('77777777-7777-4777-8777-777777777c03', 6103, 'Sam', 'Twin', 'sam-lw@example.com'),
  ('77777777-7777-4777-8777-777777777c04', 6104, 'Sam', 'Twin', 'sam2-lw@example.com');
insert into classes (id, instructor_id, starts_at, ends_at, status) values
  ('44444444-4444-4444-8444-444444444c01', '22222222-2222-4222-8222-222222222c01', '2026-12-01 10:00Z', '2026-12-01 12:00Z', 'scheduled');
insert into class_participants (class_id, customer_id) values
  ('44444444-4444-4444-8444-444444444c01', '77777777-7777-4777-8777-777777777c01'),
  ('44444444-4444-4444-8444-444444444c01', '77777777-7777-4777-8777-777777777c03'),
  ('44444444-4444-4444-8444-444444444c01', '77777777-7777-4777-8777-777777777c04');
insert into document_templates (id, kind, audience, title_en, slug)
select '33333333-3333-4333-8333-333333333c01', 'form', 'customer', 'CI club waiver', 'waiver'
 where not exists (select 1 from document_templates where slug = 'waiver');
insert into document_templates (id, kind, audience, title_en, slug) values
  ('33333333-3333-4333-8333-333333333c02', 'form', 'customer', 'CI other form', 'ci-lw-other');

create function pg_temp.waiver() returns uuid language sql as $$
  select id from document_templates where slug = 'waiver';
$$;

insert into document_assignments (id, template_id, subject_type, subject_id, status, form_version, signer_email, signer_name, field_values, completed_at) values
  ('55555555-5555-4555-8555-555555555c01', pg_temp.waiver(), 'customer', '77777777-7777-4777-8777-777777777c02', 'completed', 1, 'Parent-LW@example.com', 'Pat Parent', '{"participant_name": "Kid  One"}', '2026-11-01Z'),
  ('55555555-5555-4555-8555-555555555c02', pg_temp.waiver(), 'customer', '77777777-7777-4777-8777-777777777c02', 'completed', 1, 'parent-lw@example.com', 'Pat Parent', '{"participant_name": "Kid Two"}', '2026-11-02Z'),
  ('55555555-5555-4555-8555-555555555c03', pg_temp.waiver(), 'customer', '77777777-7777-4777-8777-777777777c01', 'completed', 1, 'ada-lw@example.com', 'Ada Class', '{}', '2026-11-03Z'),
  ('55555555-5555-4555-8555-555555555c04', '33333333-3333-4333-8333-333333333c02', 'customer', '77777777-7777-4777-8777-777777777c03', 'completed', 1, 'sam-lw@example.com', 'Sam Twin', '{}', '2026-11-04Z'),
  ('55555555-5555-4555-8555-555555555c05', pg_temp.waiver(), 'customer', '77777777-7777-4777-8777-777777777c02', 'archived', 1, 'parent-lw@example.com', 'Pat Parent', '{"participant_name": "Kid Three"}', '2026-11-05Z'),
  ('55555555-5555-4555-8555-555555555c06', pg_temp.waiver(), 'customer', '77777777-7777-4777-8777-777777777c02', 'completed', 1, 'parent-lw@example.com', 'Pat Parent', '{"participant_name": "Kid One"}', '2027-01-09 04:59Z');

do $$
begin
  if student_name_key('  Kid   ONE ') <> 'kid one' or student_name_key('   ') is not null
     or student_name_key(null) is not null then
    raise exception 'student_name_key does not ignore case and extra spaces';
  end if;

  if not lesson_insurance_students_valid('[{"name": "A"}]')
     or not lesson_insurance_students_valid('[{"name": "A", "waiverConfirmed": false}]')
     or not lesson_insurance_students_valid('[{"name": "A", "waiverConfirmed": true}]')
     or not lesson_insurance_students_valid('[{"name": "A", "id": "0f0e0d0c-0b0a-4909-8807-060504030201"}]')
     or not lesson_insurance_students_valid('[{"name": "A", "id": "0f0e0d0c-0b0a-4909-8807-060504030201", "customerId": "77777777-7777-4777-8777-777777777c02", "nameKey": "kid one"}]') then
    raise exception 'a valid student list was refused';
  end if;
  if lesson_insurance_students_valid('[{"name": "A", "waiverConfirmed": "yes"}]')
     or lesson_insurance_students_valid('[{"name": "A", "id": "nope"}]')
     or lesson_insurance_students_valid('[{"name": "A", "customerId": "77777777-7777-4777-8777-777777777c02"}]')
     or lesson_insurance_students_valid('[{"name": "A", "id": "0f0e0d0c-0b0a-4909-8807-060504030201", "nameKey": "a"}]')
     or lesson_insurance_students_valid('[{"name": "A", "id": "0f0e0d0c-0b0a-4909-8807-060504030201", "customerId": 5}]') then
    raise exception 'an invalid student list was accepted';
  end if;
end
$$;

do $$
declare
  v_a text := instructor_waiver_code('22222222-2222-4222-8222-222222222c01');
  v_b text := instructor_waiver_code('22222222-2222-4222-8222-222222222c02');
  v_rows text[];
begin
  if not link_waiver_signature('55555555-5555-4555-8555-555555555c01', v_a, 'Kid  One')
     or not link_waiver_signature('55555555-5555-4555-8555-555555555c02', v_a, 'Kid Two') then
    raise exception 'a signature was not linked';
  end if;
  if link_waiver_signature('55555555-5555-4555-8555-555555555c01', v_b, 'Kid One') then
    raise exception 'the personal link linked one signature to two instructors';
  end if;

  select array_agg(coalesce(name_key, '-') || '|' || name order by name, name_key)
    into v_rows
    from instructor_student_people('22222222-2222-4222-8222-222222222c01', '', null, null, 100);
  if v_rows <> array['-|Ada Class', 'kid one|Kid  One', 'kid two|Kid Two', '-|Sam Twin', '-|Sam Twin'] then
    raise exception 'instructor A people were %', v_rows;
  end if;
  if (select count(distinct customer_id) from instructor_student_people('22222222-2222-4222-8222-222222222c01', 'kid', null, null, 100)
       where name_key is not null) <> 1
     or (select count(*) from instructor_student_people('22222222-2222-4222-8222-222222222c01', 'kid', null, null, 100)) <> 2 then
    raise exception 'two children under one email did not stay two people';
  end if;
  if (select count(*) from instructor_student_people('22222222-2222-4222-8222-222222222c01', ' KID   one', null, null, 100)) <> 1 then
    raise exception 'the search did not ignore case and extra spaces';
  end if;
  if (select count(*) from instructor_student_people('22222222-2222-4222-8222-222222222c01', null, array['sam twin'], null, 100)) <> 2
     or (select count(*) from instructor_student_people('22222222-2222-4222-8222-222222222c01', null, array['kid one', 'ada class'], null, 100)) <> 2
     or exists (select 1 from instructor_student_people('22222222-2222-4222-8222-222222222c01', null, array['kid'], null, 100)) then
    raise exception 'the exact name match returned the wrong people';
  end if;
  if (select array_agg(coalesce(name_key, '-') || '|' || name order by name, name_key)
        from instructor_student_people('22222222-2222-4222-8222-222222222c01', null, array['ada class'],
                                       array['77777777-7777-4777-8777-777777777c02']::uuid[], 100))
     <> array['-|Ada Class', 'kid one|Kid  One', 'kid two|Kid Two'] then
    raise exception 'the lookup by name or person returned the wrong people';
  end if;
  if exists (select 1 from instructor_student_people('22222222-2222-4222-8222-222222222c01', null, null,
                                                     array['77777777-7777-4777-8777-777777777c09']::uuid[], 100)) then
    raise exception 'a person outside the list was found by id';
  end if;
  if exists (select 1 from instructor_student_people('22222222-2222-4222-8222-222222222c02', '', null, null, 100)) then
    raise exception 'instructor B saw instructor A students';
  end if;
  if exists (select 1 from instructor_student_people('22222222-2222-4222-8222-222222222c01', 'parent-lw@', null, null, 100)) then
    raise exception 'a linked student was found by the parent email';
  end if;
end
$$;

do $$
declare
  v_rows text[];
begin
  select array_agg(coalesce(name_key, '-') || '@' || to_char(signed_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') order by name_key, signed_at)
    into v_rows
    from club_waiver_signatures(jsonb_build_array(
      jsonb_build_object('customerId', '77777777-7777-4777-8777-777777777c02', 'nameKey', 'kid one'),
      jsonb_build_object('customerId', '77777777-7777-4777-8777-777777777c02', 'nameKey', 'kid three'),
      jsonb_build_object('customerId', '77777777-7777-4777-8777-777777777c01'),
      jsonb_build_object('customerId', '77777777-7777-4777-8777-777777777c03')));
  if v_rows <> array['kid one@2026-11-01 00:00', 'kid one@2027-01-09 04:59', '-@2026-11-03 00:00'] then
    raise exception 'club waiver signatures were %', v_rows;
  end if;
end
$$;

do $$
declare
  r jsonb;
  r2 jsonb;
  r3 jsonb;
begin
  r := instructor_waiver_email_check('22222222-2222-4222-8222-222222222c02', ' PARENT-lw@example.com ', 'kid   two', 4, 3600);
  if r ->> 'outcome' <> 'matched' or r ->> 'customer_id' <> '77777777-7777-4777-8777-777777777c02'
     or r ->> 'name_key' <> 'kid two' or r ->> 'name' <> 'Kid Two' then
    raise exception 'email plus name did not match: %', r;
  end if;
  if not exists (select 1 from waiver_signature_instructors
                  where assignment_id = '55555555-5555-4555-8555-555555555c02'
                    and instructor_id = '22222222-2222-4222-8222-222222222c02'
                    and source = 'email_check')
     or not exists (select 1 from waiver_signature_instructors
                     where assignment_id = '55555555-5555-4555-8555-555555555c02'
                       and instructor_id = '22222222-2222-4222-8222-222222222c01'
                       and source = 'link') then
    raise exception 'a matched email check did not add the student to the second instructor';
  end if;

  r := instructor_waiver_email_check('22222222-2222-4222-8222-222222222c02', 'parent-lw@example.com', 'Kid Nine', 4, 3600);
  r2 := instructor_waiver_email_check('22222222-2222-4222-8222-222222222c02', 'nobody-lw@example.com', 'Kid Two', 4, 3600);
  r3 := instructor_waiver_email_check('22222222-2222-4222-8222-222222222c02', 'parent-lw@example.com', 'Kid Three', 4, 3600);
  if r <> '{"outcome": "no_match"}'::jsonb or r2 <> r or r3 <> r then
    raise exception 'wrong name, unknown email and an archived waiver answered differently: % % %', r, r2, r3;
  end if;
  if (select count(*) from waiver_signature_instructors where instructor_id = '22222222-2222-4222-8222-222222222c02') <> 1 then
    raise exception 'a failed email check added a student';
  end if;

  r := instructor_waiver_email_check('22222222-2222-4222-8222-222222222c02', 'sam-lw@example.com', 'Sam Twin', 4, 3600);
  if r ->> 'outcome' <> 'limited' then
    raise exception 'the fifth check in a window of four was not limited: %', r;
  end if;
  if (select count(*) from waiver_email_checks where instructor_id = '22222222-2222-4222-8222-222222222c02') <> 4
     or (select count(*) from waiver_email_checks where instructor_id = '22222222-2222-4222-8222-222222222c02' and matched) <> 1
     or exists (select 1 from waiver_email_checks where email_hash like '%@%') then
    raise exception 'the email checks were logged wrong';
  end if;
  if (select email_hash from waiver_email_checks
       where instructor_id = '22222222-2222-4222-8222-222222222c02' order by id limit 1)
     <> encode(sha256(convert_to('parent-lw@example.com', 'UTF8')), 'hex') then
    raise exception 'the logged email hash is not of the normalized email';
  end if;
  r := instructor_waiver_email_check('22222222-2222-4222-8222-222222222c01', 'ada-lw@example.com', 'Ada Class', 4, 3600);
  if r ->> 'outcome' <> 'matched' then
    raise exception 'the limit of one instructor blocked another: %', r;
  end if;
  update waiver_email_checks set checked_at = now() - interval '2 hours'
   where instructor_id = '22222222-2222-4222-8222-222222222c02';
  r := instructor_waiver_email_check('22222222-2222-4222-8222-222222222c02', 'x-lw@example.com', 'X', 4, 3600);
  if r ->> 'outcome' <> 'no_match' then
    raise exception 'the limit did not reset after the window: %', r;
  end if;
  r := instructor_waiver_email_check('22222222-2222-4222-8222-222222222c02', 'sam-lw@example.com', 'Sam Twin', 4, 3600);
  if r ->> 'outcome' <> 'no_match' then
    raise exception 'a form other than the club waiver matched: %', r;
  end if;
end
$$;

do $$
declare
  r jsonb;
  v_request uuid;
  v_record lesson_insurance_records;
  v_after lesson_insurance_records;
  v_student text;
begin
  r := lesson_insurance_submit_request(
    '22222222-2222-4222-8222-222222222c01', null,
    jsonb_build_array(jsonb_build_object(
      'lessonDate', '2027-01-09', 'durationHours', 2,
      'students', jsonb_build_array(
        jsonb_build_object('id', '0f0e0d0c-0b0a-4909-8807-0605040302c1', 'name', 'Kid One'),
        jsonb_build_object('id', '0f0e0d0c-0b0a-4909-8807-0605040302c2', 'name', 'Kid One'),
        jsonb_build_object('name', 'Walk In', 'waiverConfirmed', true)))),
    gen_random_uuid(), null);
  if r ->> 'outcome' <> 'created' then
    raise exception 'a request with unsigned students was not created: %', r;
  end if;
  v_request := (r ->> 'id')::uuid;
  select * into v_record from lesson_insurance_records where request_id = v_request;
  if v_record.amount_cents <> 6000 or v_record.student_count <> 3 then
    raise exception 'the price changed: %', v_record;
  end if;
  perform lesson_insurance_request_transition(v_request, 'mark_paid', null, '2027-01-02', null, null);

  r := lesson_insurance_set_student_person(
    '22222222-2222-4222-8222-222222222c01', v_record.id, '0f0e0d0c-0b0a-4909-8807-0605040302c2',
    '77777777-7777-4777-8777-777777777c02', 'kid one');
  if r ->> 'outcome' <> 'updated' then
    raise exception 'picking a student on a paid lesson failed: %', r;
  end if;
  select * into v_after from lesson_insurance_records where id = v_record.id;
  if v_after.students -> 0 <> v_record.students -> 0
     or v_after.students -> 1 <> '{"id": "0f0e0d0c-0b0a-4909-8807-0605040302c2", "name": "Kid One", "customerId": "77777777-7777-4777-8777-777777777c02", "nameKey": "kid one"}'::jsonb
     or v_after.students -> 2 <> v_record.students -> 2
     or v_after.amount_cents <> v_record.amount_cents or v_after.lesson_date <> v_record.lesson_date
     or v_after.duration_hours <> v_record.duration_hours or v_after.student_count <> v_record.student_count
     or v_after.payment_status <> 'paid' then
    raise exception 'picking changed more than who the student is: % -> %', v_record, v_after;
  end if;

  r := lesson_insurance_set_student_person(
    '22222222-2222-4222-8222-222222222c01', v_record.id, '0f0e0d0c-0b0a-4909-8807-0605040302c2',
    '77777777-7777-4777-8777-777777777c01', null);
  v_student := (select students -> 1 from lesson_insurance_records where id = v_record.id)::text;
  if r ->> 'outcome' <> 'updated' or v_student like '%nameKey%' then
    raise exception 'picking again kept the old person: % %', r, v_student;
  end if;

  r := lesson_insurance_set_student_person(
    '22222222-2222-4222-8222-222222222c02', v_record.id, '0f0e0d0c-0b0a-4909-8807-0605040302c1',
    '77777777-7777-4777-8777-777777777c02', 'kid one');
  if r ->> 'outcome' <> 'not_found' then
    raise exception 'another instructor could pick on this lesson: %', r;
  end if;
  r := lesson_insurance_set_student_person(
    '22222222-2222-4222-8222-222222222c01', v_record.id, '0f0e0d0c-0b0a-4909-8807-0605040302ff',
    '77777777-7777-4777-8777-777777777c02', 'kid one');
  if r ->> 'outcome' <> 'no_student' then
    raise exception 'an unknown student was picked: %', r;
  end if;

  perform lesson_insurance_request_transition(v_request, 'void', null, null, null, 'CI');
  r := lesson_insurance_set_student_person(
    '22222222-2222-4222-8222-222222222c01', v_record.id, '0f0e0d0c-0b0a-4909-8807-0605040302c1',
    '77777777-7777-4777-8777-777777777c02', 'kid one');
  if r ->> 'outcome' <> 'voided' then
    raise exception 'a student on a voided lesson was picked: %', r;
  end if;
end
$$;

set local role anon;
do $$
begin
  perform 1 from waiver_email_checks;
  raise exception 'anon could read waiver_email_checks';
exception when insufficient_privilege then null;
end
$$;
do $$
begin
  perform instructor_waiver_email_check('22222222-2222-4222-8222-222222222c01', 'a@example.com', 'A', 5, 60);
  raise exception 'anon could call instructor_waiver_email_check';
exception when insufficient_privilege then null;
end
$$;
do $$
begin
  perform 1 from instructor_student_people('22222222-2222-4222-8222-222222222c01', '', null, null, 10);
  raise exception 'anon could call instructor_student_people';
exception when insufficient_privilege then null;
end
$$;
do $$
begin
  perform 1 from club_waiver_signatures('[]');
  raise exception 'anon could call club_waiver_signatures';
exception when insufficient_privilege then null;
end
$$;
do $$
begin
  perform lesson_insurance_set_student_person(null, null, null, null, null);
  raise exception 'anon could call lesson_insurance_set_student_person';
exception when insufficient_privilege then null;
end
$$;
reset role;

set local role authenticated;
do $$
begin
  perform 1 from waiver_email_checks;
  raise exception 'authenticated could read waiver_email_checks';
exception when insufficient_privilege then null;
end
$$;
reset role;

rollback;
