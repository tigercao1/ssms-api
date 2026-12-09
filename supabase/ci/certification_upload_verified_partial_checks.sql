\set ON_ERROR_STOP on
\o /dev/null
begin;

insert into auth.users (id, email)
select ('11111111-1111-4111-8111-' || lpad(n::text, 12, '0'))::uuid,
       'ci-partial-' || n || '@example.com'
from generate_series(501, 506) as n;
insert into instructors (id, auth_user_id, email)
select ('22222222-2222-4222-8222-' || lpad(n::text, 12, '0'))::uuid,
       ('11111111-1111-4111-8111-' || lpad(n::text, 12, '0'))::uuid,
       'ci-partial-' || n || '@example.com'
from generate_series(501, 506) as n;

insert into instructor_certifications (instructor_id, org, track, level, is_partial) values
  ('22222222-2222-4222-8222-000000000501', 'csia', 'regular', 3, true),
  ('22222222-2222-4222-8222-000000000502', 'csia', 'regular', 3, false),
  ('22222222-2222-4222-8222-000000000504', 'csia', 'regular', 4, false),
  ('22222222-2222-4222-8222-000000000505', 'csia', 'regular', 3, true),
  ('22222222-2222-4222-8222-000000000506', 'csia', 'regular', 3, true);

insert into certification_uploads
  (instructor_id, org, track, file_key, sha256, content_type, size_bytes,
   review_status, valid_until, verified_level, verified_partial)
select ('22222222-2222-4222-8222-' || lpad(n::text, 12, '0'))::uuid,
       'csia', 'regular', 'k', repeat('a', 64), 'application/pdf', 1,
       case when n = 506 then 'pending' else 'approved' end,
       '2027-10-31', 3, case when n = 505 then false end
from generate_series(501, 506) as n;

\ir ../migrations/327_certification_upload_verified_partial.sql
\ir ../migrations/327_certification_upload_verified_partial.sql

do $$
declare
  expected text[][] := array[
    ['22222222-2222-4222-8222-000000000501', 'true'],
    ['22222222-2222-4222-8222-000000000502', 'false'],
    ['22222222-2222-4222-8222-000000000503', 'null'],
    ['22222222-2222-4222-8222-000000000504', 'null'],
    ['22222222-2222-4222-8222-000000000505', 'false'],
    ['22222222-2222-4222-8222-000000000506', 'null']
  ];
  got text;
begin
  for i in 1 .. array_length(expected, 1) loop
    select coalesce(verified_partial::text, 'null') into got
      from certification_uploads
     where instructor_id = expected[i][1]::uuid;
    if got <> expected[i][2] then
      raise exception 'instructor %: expected verified_partial %, got %',
        expected[i][1], expected[i][2], got;
    end if;
  end loop;
end
$$;

rollback;
\echo 'Certification upload verified partial checks passed.'
