\set ON_ERROR_STOP on
\o /dev/null
begin;

insert into auth.users (id, email)
select ('11111111-1111-4111-8111-' || lpad(n::text, 12, '0'))::uuid,
       'ci-partial-' || n || '@example.com'
from generate_series(501, 510) as n;
insert into instructors (id, auth_user_id, email)
select ('22222222-2222-4222-8222-' || lpad(n::text, 12, '0'))::uuid,
       ('11111111-1111-4111-8111-' || lpad(n::text, 12, '0'))::uuid,
       'ci-partial-' || n || '@example.com'
from generate_series(501, 510) as n;

insert into instructor_certifications
  (instructor_id, org, track, level, is_partial, partial_components,
   inserted_at, updated_at) values
  ('22222222-2222-4222-8222-000000000501', 'csia', 'regular', 3, true, '{ski}', '2026-01-01', '2026-01-01'),
  ('22222222-2222-4222-8222-000000000502', 'csia', 'regular', 3, false, '{}', '2026-01-01', '2026-01-01'),
  ('22222222-2222-4222-8222-000000000504', 'csia', 'regular', 4, false, '{}', '2026-01-01', '2026-01-01'),
  ('22222222-2222-4222-8222-000000000505', 'csia', 'regular', 3, true, '{ski}', '2026-01-01', '2026-01-01'),
  ('22222222-2222-4222-8222-000000000506', 'csia', 'regular', 3, true, '{ski}', '2026-01-01', '2026-01-01'),
  ('22222222-2222-4222-8222-000000000507', 'csia', 'regular', 3, true, '{ski}', '2026-01-01', '2026-01-01'),
  ('22222222-2222-4222-8222-000000000508', 'csia', 'regular', 3, true, '{ski}', '2026-01-01', '2026-01-01'),
  ('22222222-2222-4222-8222-000000000510', 'csia', 'regular', 3, true, '{ski}', '2026-01-01', '2026-01-01');
insert into instructor_certifications
  (instructor_id, org, track, level, is_partial, partial_components) values
  ('22222222-2222-4222-8222-000000000509', 'csia', 'regular', 3, true, '{ski}');

insert into certification_uploads
  (instructor_id, org, track, file_key, sha256, content_type, size_bytes,
   review_status, reviewed_at, valid_until, verified_level, verified_partial)
select ('22222222-2222-4222-8222-' || lpad(n::text, 12, '0'))::uuid,
       'csia', 'regular', 'k', repeat('a', 64), 'application/pdf', 1,
       case when n = 506 then 'pending' else 'approved' end,
       case when n not in (506, 510) then timestamptz '2026-02-01' end,
       '2027-10-31', 3, case when n = 505 then false end
from generate_series(501, 510) as n;

update instructor_certifications
   set is_partial = false, partial_components = '{}'
 where instructor_id = '22222222-2222-4222-8222-000000000507';
update instructor_certifications
   set achieved_on = '2025-04-01'
 where instructor_id = '22222222-2222-4222-8222-000000000508';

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
    ['22222222-2222-4222-8222-000000000506', 'null'],
    ['22222222-2222-4222-8222-000000000507', 'null'],
    ['22222222-2222-4222-8222-000000000508', 'null'],
    ['22222222-2222-4222-8222-000000000509', 'null'],
    ['22222222-2222-4222-8222-000000000510', 'null']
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
