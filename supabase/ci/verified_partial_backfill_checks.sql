\set ON_ERROR_STOP on
\o /dev/null
begin;

insert into auth.users (id, email)
select ('11111111-1111-4111-8111-' || lpad(n::text, 12, '0'))::uuid,
       'ci-backfill-' || n || '@example.com'
from generate_series(601, 610) as n;
insert into instructors (id, auth_user_id, email)
select ('22222222-2222-4222-8222-' || lpad(n::text, 12, '0'))::uuid,
       ('11111111-1111-4111-8111-' || lpad(n::text, 12, '0'))::uuid,
       'ci-backfill-' || n || '@example.com'
from generate_series(601, 610) as n;

insert into instructor_certifications
  (instructor_id, org, track, level, is_partial, partial_components) values
  ('22222222-2222-4222-8222-000000000601', 'csia', 'regular', 3, false, '{}'),
  ('22222222-2222-4222-8222-000000000602', 'csia', 'regular', 3, true, '{ski}'),
  ('22222222-2222-4222-8222-000000000603', 'csia', 'regular', 4, false, '{}'),
  ('22222222-2222-4222-8222-000000000605', 'csia', 'regular', 3, false, '{}'),
  ('22222222-2222-4222-8222-000000000606', 'csia', 'regular', 3, false, '{}'),
  ('22222222-2222-4222-8222-000000000607', 'csia', 'regular', 3, false, '{}'),
  ('22222222-2222-4222-8222-000000000608', 'casi', 'regular', 2, true, '{riding}'),
  ('22222222-2222-4222-8222-000000000609', 'csia', 'regular', 3, true, '{ski}'),
  ('22222222-2222-4222-8222-000000000610', 'csia', 'regular', 3, true, '{teach}');

insert into certification_uploads
  (id, instructor_id, org, track, file_key, sha256, content_type, size_bytes,
   review_status, review_note, reviewed_by, reviewed_at, valid_until,
   verified_level, verified_partial, inserted_at)
select ('33333333-3333-4333-8333-' || lpad(u.n::text, 12, '0'))::uuid,
       ('22222222-2222-4222-8222-' || lpad(u.instructor::text, 12, '0'))::uuid,
       u.org, 'regular', 'k', repeat('a', 64), 'application/pdf', 1,
       u.status, 'note ' || u.n,
       ('11111111-1111-4111-8111-' || lpad(u.instructor::text, 12, '0'))::uuid,
       timestamptz '2026-02-01', u.valid_until, u.level, u.partial,
       timestamptz '2026-01-15' + u.n * interval '1 minute'
from (values
  (601, 601, 'csia', 'approved', date '2027-10-31', 3, null::boolean),
  (602, 602, 'csia', 'approved', date '2027-10-31', 3, null),
  (603, 603, 'csia', 'approved', date '2027-10-31', 3, null),
  (604, 604, 'csia', 'approved', date '2027-10-31', 3, null),
  (605, 605, 'csia', 'approved', date '2027-10-31', null, null),
  (606, 606, 'csia', 'pending', date '2027-10-31', 3, null),
  (607, 607, 'csia', 'rejected', date '2027-10-31', 3, null),
  (608, 608, 'casi', 'approved', date '2025-10-31', 2, null),
  (609, 609, 'csia', 'approved', date '2027-10-31', 3, false),
  (610, 610, 'csia', 'approved', date '2026-10-31', 3, null),
  (611, 610, 'csia', 'approved', date '2027-10-31', 3, null)
) as u (n, instructor, org, status, valid_until, level, partial);

create temp table before_backfill on commit drop as
select id, review_status, review_note, reviewed_by, reviewed_at, valid_until,
       verified_level, expiry_reminder_sent_at
  from certification_uploads;
delete from instructor_sync_queue;

\ir ../migrations/338_backfill_verified_partial.sql
\ir ../migrations/338_backfill_verified_partial.sql

do $$
declare
  expected text[][] := array[
    ['601', 'false', '1'],
    ['602', 'true', '1'],
    ['603', 'null', '0'],
    ['604', 'null', '0'],
    ['605', 'null', '0'],
    ['606', 'null', '0'],
    ['607', 'null', '0'],
    ['608', 'true', '1'],
    ['609', 'false', '0'],
    ['610', 'true', '1'],
    ['611', 'true', '1']
  ];
  upload_id uuid;
  got text;
  got_audits int;
  got_metadata jsonb;
begin
  for i in 1 .. array_length(expected, 1) loop
    upload_id := ('33333333-3333-4333-8333-' || lpad(expected[i][1], 12, '0'))::uuid;
    select coalesce(verified_partial::text, 'null') into got
      from certification_uploads
     where id = upload_id;
    select count(*), max(metadata::text)::jsonb into got_audits, got_metadata
      from audit_log
     where target_id = upload_id
       and target_type = 'certification_upload'
       and action = 'certification_upload.review'
       and actor_user_id is null
       and actor_role = 'system'
       and metadata ->> 'source' = 'verified_partial_backfill';
    if got <> expected[i][2] or got_audits <> expected[i][3]::int then
      raise exception 'upload %: expected verified_partial % with % audit row(s), got % with %',
        expected[i][1], expected[i][2], expected[i][3], got, got_audits;
    end if;
    if got_audits = 1
       and got_metadata -> 'after' ->> 'verified_partial' is distinct from got then
      raise exception 'upload %: audit metadata % does not record %',
        expected[i][1], got_metadata, got;
    end if;
  end loop;

  if exists (
    select 1
      from certification_uploads u
      join before_backfill b using (id)
     where (u.review_status, u.review_note, u.reviewed_by, u.reviewed_at,
            u.valid_until, u.verified_level, u.expiry_reminder_sent_at)
           is distinct from
           (b.review_status, b.review_note, b.reviewed_by, b.reviewed_at,
            b.valid_until, b.verified_level, b.expiry_reminder_sent_at)
  ) then
    raise exception 'backfill changed a review field other than verified_partial';
  end if;

  if exists (select 1 from instructor_sync_queue) then
    raise exception 'backfill enqueued an instructor sync';
  end if;
end
$$;

select update_instructor_profile(
  '22222222-2222-4222-8222-000000000602',
  '{"certifications": [{"org": "csia", "track": "regular", "level": 3,
    "is_partial": true, "partial_components": ["ski"]}]}'
);

do $$
begin
  if not exists (
    select 1
      from certification_uploads u
      join instructor_certifications c using (instructor_id, org, track)
     where u.id = '33333333-3333-4333-8333-000000000602'
       and u.verified_partial
       and c.inserted_at > u.reviewed_at
  ) then
    raise exception 'saving the profile lost the backfilled verified_partial';
  end if;
end
$$;

rollback;
\echo 'Verified partial backfill checks passed.'
