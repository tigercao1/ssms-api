\set ON_ERROR_STOP on
\o /dev/null
begin;

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111501', 'ci-type-affiliated@example.com'),
  ('11111111-1111-4111-8111-111111111502', 'ci-type-non-affiliated@example.com');
insert into instructors (id, auth_user_id, email, approval_status, is_active) values
  ('22222222-2222-4222-8222-222222222501', '11111111-1111-4111-8111-111111111501',
   'ci-type-affiliated@example.com', 'approved', true);
insert into instructors (id, auth_user_id, email, approval_status, is_active, instructor_type) values
  ('22222222-2222-4222-8222-222222222502', '11111111-1111-4111-8111-111111111502',
   'ci-type-non-affiliated@example.com', 'approved', true, 'non_affiliated');
insert into instructor_certifications (instructor_id, org, track, level) values
  ('22222222-2222-4222-8222-222222222501', 'csia', 'regular', 2),
  ('22222222-2222-4222-8222-222222222502', 'csia', 'regular', 2);

do $$
declare
  got text;
  listed uuid[];
begin
  select instructor_type into got from instructors
   where id = '22222222-2222-4222-8222-222222222501';
  if got <> 'affiliated' then
    raise exception 'default instructor_type: expected affiliated, got %', got;
  end if;

  begin
    update instructors set instructor_type = 'other'
     where id = '22222222-2222-4222-8222-222222222501';
    raise exception 'instructor_type accepted an unknown value';
  exception when check_violation then
    null;
  end;

  select array_agg(id) into listed from public.public_list_instructors(p_page_size => 1000);
  if not '22222222-2222-4222-8222-222222222501'::uuid = any (listed)
     or '22222222-2222-4222-8222-222222222502'::uuid = any (listed) then
    raise exception 'public_list_instructors: expected only the affiliated instructor, got %', listed;
  end if;

  select array_agg(id) into listed from v_instructors_public;
  if not '22222222-2222-4222-8222-222222222501'::uuid = any (listed)
     or '22222222-2222-4222-8222-222222222502'::uuid = any (listed) then
    raise exception 'v_instructors_public: expected only the affiliated instructor, got %', listed;
  end if;
end
$$;

delete from instructor_sync_queue;
update instructors set instructor_type = 'non_affiliated'
 where id = '22222222-2222-4222-8222-222222222501';
do $$
begin
  if not exists (select 1 from instructor_sync_queue
                  where instructor_id = '22222222-2222-4222-8222-222222222501') then
    raise exception 'changing instructor_type did not queue the Shopify sync';
  end if;
end
$$;
update instructors set instructor_type = 'affiliated'
 where id = '22222222-2222-4222-8222-222222222501';

grant select on instructors, instructor_certifications to anon;
set local role anon;
do $$
declare
  visible uuid[];
  certified uuid[];
begin
  select array_agg(id) into visible from instructors
   where id in ('22222222-2222-4222-8222-222222222501', '22222222-2222-4222-8222-222222222502');
  select array_agg(instructor_id) into certified from instructor_certifications
   where instructor_id in ('22222222-2222-4222-8222-222222222501', '22222222-2222-4222-8222-222222222502');
  if visible is distinct from array['22222222-2222-4222-8222-222222222501'::uuid]
     or certified is distinct from array['22222222-2222-4222-8222-222222222501'::uuid] then
    raise exception 'anon RLS: expected only the affiliated instructor, got % and %', visible, certified;
  end if;
end
$$;
reset role;

rollback;
\echo 'Instructor type checks passed.'
