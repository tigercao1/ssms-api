alter table instructors
  add column if not exists instructor_type text not null default 'affiliated';

alter table instructors
  drop constraint if exists instructors_instructor_type_check;
alter table instructors
  add constraint instructors_instructor_type_check
  check (instructor_type in ('affiliated', 'non_affiliated'));

create or replace view v_instructors_public as
select
  id,
  display_name_en,
  display_name_zh,
  bio_en,
  bio_zh,
  profile_photo_url
from instructors
where approval_status = 'approved'
  and is_active = true
  and instructor_type = 'affiliated';

revoke all on v_instructors_public from anon, authenticated;

alter policy instructors_public_read on instructors
  using (approval_status = 'approved' and is_active = true
         and instructor_type = 'affiliated');

alter policy itl_read on instructors_teaching_locations
  using (exists (
    select 1 from instructors i
    where i.id = instructor_id
      and ((i.approval_status = 'approved' and i.is_active = true
            and i.instructor_type = 'affiliated')
           or i.auth_user_id = auth.uid()
           or public.jwt_is_admin())
  ));

alter policy il_read on instructors_languages
  using (exists (
    select 1 from instructors i
    where i.id = instructor_id
      and ((i.approval_status = 'approved' and i.is_active = true
            and i.instructor_type = 'affiliated')
           or i.auth_user_id = auth.uid()
           or public.jwt_is_admin())
  ));

alter policy iclo_read on instructors_course_levels_offered
  using (exists (
    select 1 from instructors i
    where i.id = instructor_id
      and ((i.approval_status = 'approved' and i.is_active = true
            and i.instructor_type = 'affiliated')
           or i.auth_user_id = auth.uid()
           or public.jwt_is_admin())
  ));

alter policy itc_read on instructor_certifications
  using (exists (
    select 1 from instructors i
    where i.id = instructor_id
      and ((i.approval_status = 'approved' and i.is_active = true
            and i.instructor_type = 'affiliated')
           or i.auth_user_id = auth.uid()
           or public.jwt_is_admin())
  ));

alter policy its_read on instructor_trainer_status
  using (exists (
    select 1 from instructors i
    where i.id = instructor_id
      and ((i.approval_status = 'approved' and i.is_active = true
            and i.instructor_type = 'affiliated')
           or i.auth_user_id = auth.uid()
           or public.jwt_is_admin())
  ));

alter policy iep_read on instructors_exam_preparations
  using (exists (
    select 1 from instructors i
    where i.id = instructor_id
      and ((i.approval_status = 'approved' and i.is_active = true
            and i.instructor_type = 'affiliated')
           or i.auth_user_id = auth.uid()
           or public.jwt_is_admin())
  ));

create or replace function public.public_list_instructors(
  p_locale        text    default 'en',
  p_page          integer default 1,
  p_page_size     integer default 50,
  p_locations     text[]  default null,
  p_languages     text[]  default null,
  p_disciplines   text[]  default null,
  p_min_csia      integer default null,
  p_min_casi      integer default null,
  p_trainers_only boolean default false,
  p_sort          text    default 'name',
  p_order         text    default null
) returns table (id uuid, total_count bigint)
language sql
stable
as $$
  with base as (
    select
      i.id,
      coalesce(
        case when p_locale = 'zh-CN' then nullif(i.display_name_zh, '') end,
        i.display_name_en
      ) as sort_name,
      (
        select min(c.achieved_on)
        from instructor_certifications c
        where c.instructor_id = i.id
      ) as seniority
    from instructors i
    where i.approval_status = 'approved'
      and i.is_active = true
      and i.instructor_type = 'affiliated'
      and (p_locations is null or exists (
        select 1
        from instructors_teaching_locations j
        join teaching_locations t on t.id = j.teaching_location_id
        where j.instructor_id = i.id
          and t.is_active = true
          and t.key = any (p_locations)
      ))
      and (p_languages is null or exists (
        select 1
        from instructors_languages j
        join languages l on l.id = j.language_id
        where j.instructor_id = i.id
          and l.is_active = true
          and l.key = any (p_languages)
      ))
      and (p_disciplines is null or (
        ('ski' = any (p_disciplines) and exists (
          select 1 from instructor_certifications c
          where c.instructor_id = i.id and c.org = 'csia'
        ))
        or
        ('snowboard' = any (p_disciplines) and exists (
          select 1 from instructor_certifications c
          where c.instructor_id = i.id and c.org = 'casi'
        ))
      ))
      and (p_min_csia is null or exists (
        select 1 from instructor_certifications c
        where c.instructor_id = i.id
          and c.org = 'csia' and c.track = 'regular'
          and c.level >= p_min_csia
      ))
      and (p_min_casi is null or exists (
        select 1 from instructor_certifications c
        where c.instructor_id = i.id
          and c.org = 'casi' and c.track = 'regular'
          and c.level >= p_min_casi
      ))
      and (coalesce(p_trainers_only, false) = false or exists (
        select 1 from instructor_trainer_status ts
        where ts.instructor_id = i.id
          and ts.trainer_level is not null
      ))
  )
  select
    b.id,
    count(*) over () as total_count
  from base b
  order by
    case when p_sort = 'seniority' and lower(coalesce(p_order, 'desc')) <> 'asc'
         then b.seniority end asc nulls last,
    case when p_sort = 'seniority' and lower(coalesce(p_order, 'desc')) = 'asc'
         then b.seniority end desc nulls last,
    case when p_sort <> 'seniority' and lower(coalesce(p_order, 'asc')) = 'desc'
         then b.sort_name end desc,
    case when p_sort <> 'seniority' and lower(coalesce(p_order, 'asc')) <> 'desc'
         then b.sort_name end asc,
    b.id
  limit greatest(coalesce(p_page_size, 50), 1)
  offset (greatest(coalesce(p_page, 1), 1) - 1) * greatest(coalesce(p_page_size, 50), 1);
$$;

revoke all on function public.public_list_instructors(
  text, integer, integer, text[], text[], text[], integer, integer, boolean, text, text
) from anon, authenticated;

comment on function public.public_list_instructors is
  'T7.1/4/5/6 public instructor list: approved+active affiliated only, OR-within/AND-across '
  'filters, name|seniority sort, offset pagination. Returns page ids + total_count.';
