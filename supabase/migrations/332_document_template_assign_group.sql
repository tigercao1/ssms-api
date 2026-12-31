alter table document_templates
  add column if not exists assign_group text not null default 'affiliated';

alter table document_templates
  drop constraint if exists document_templates_assign_group_check;
alter table document_templates
  add constraint document_templates_assign_group_check
  check (assign_group in ('everyone', 'affiliated', 'non_affiliated'));

create or replace function public.document_template_stats(p_template_ids uuid[])
returns table (
  template_id uuid,
  assigned_count int,
  completed_count int,
  has_completed boolean,
  approved_assigned_count int,
  approved_completed_count int
)
language sql
stable
set search_path = public
as $$
  select
    t.id,
    (count(a.id) filter (where a.season = t.season))::int,
    (count(a.id) filter (where a.season = t.season and a.status = 'completed'))::int,
    exists (
      select 1 from document_assignments c
      where c.template_id = t.id
        and (c.status = 'completed' or c.completed_at is not null)
    ),
    (count(a.id) filter (where a.season = t.season and i.id is not null))::int,
    (count(a.id) filter (
      where a.season = t.season and a.status = 'completed' and i.id is not null
    ))::int
  from document_templates t
  left join document_assignments a
    on a.template_id = t.id and a.status <> 'archived'
  left join instructors i
    on a.subject_type = 'instructor'
    and i.id = a.subject_id
    and i.approval_status = 'approved'
    and i.is_active
    and (t.assign_to is distinct from 'all'
         or t.assign_group = 'everyone'
         or i.instructor_type = t.assign_group)
  where t.id = any(p_template_ids)
  group by t.id;
$$;

revoke all on function public.document_template_stats(uuid[])
  from public, anon, authenticated;
grant execute on function public.document_template_stats(uuid[])
  to service_role;
