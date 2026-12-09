alter table certification_uploads
  add column if not exists verified_partial boolean;

update certification_uploads u
   set verified_partial = exists (
         select 1
           from instructor_certifications c
          where c.instructor_id = u.instructor_id
            and c.org = u.org
            and c.track = u.track
            and c.level = u.verified_level
            and c.is_partial
       )
 where u.review_status = 'approved'
   and u.verified_level is not null
   and u.verified_partial is null;
