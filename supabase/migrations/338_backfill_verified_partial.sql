with filled as (
  update certification_uploads u
     set verified_partial = c.is_partial
    from instructor_certifications c
   where u.review_status = 'approved'
     and u.verified_level is not null
     and u.verified_partial is null
     and c.instructor_id = u.instructor_id
     and c.org = u.org
     and c.track = u.track
     and c.level = u.verified_level
  returning u.id, u.instructor_id, u.org, u.track, u.verified_partial
)
insert into audit_log (actor_user_id, actor_role, action, target_type, target_id, metadata)
select null, 'system', 'certification_upload.review', 'certification_upload', id,
       jsonb_build_object(
         'instructorId', instructor_id,
         'org', org,
         'track', track,
         'before', jsonb_build_object('verified_partial', null),
         'after', jsonb_build_object('verified_partial', verified_partial),
         'source', 'verified_partial_backfill'
       )
  from filled;
