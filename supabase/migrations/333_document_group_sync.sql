create or replace function public.sync_instructor_group_documents(p_instructor_id uuid)
returns table (change text, assignment_id uuid, template_id uuid, season text)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_type text;
  v_assignable boolean;
begin
  select i.instructor_type, i.approval_status = 'approved' and i.is_active
    into v_type, v_assignable
  from instructors i
  where i.id = p_instructor_id
  for update;

  if not found then
    return;
  end if;

  return query
  with archived as (
    update document_assignments a
       set status = 'archived'
      from document_templates t
     where t.id = a.template_id
       and a.subject_type = 'instructor'
       and a.subject_id = p_instructor_id
       and a.status not in ('completed', 'archived')
       and a.completed_at is null
       and t.assign_to = 'all'
       and t.assign_group not in ('everyone', v_type)
    returning a.id, a.template_id, a.season
  )
  select 'archived'::text, archived.id, archived.template_id, archived.season
  from archived;

  if v_assignable then
    return query
    with created as (
      insert into document_assignments (template_id, subject_type, subject_id, season)
      select t.id, 'instructor', p_instructor_id, t.season
      from document_templates t
      where t.status = 'live'
        and t.assign_to = 'all'
        and t.audience = 'instructor'
        and t.source_key is not null
        and t.season is not null
        and t.assign_group in ('everyone', v_type)
      order by t.sort_order, t.title_en
      on conflict do nothing
      returning document_assignments.id,
                document_assignments.template_id,
                document_assignments.season
    )
    select 'created'::text, created.id, created.template_id, created.season
    from created;
  end if;
end;
$$;

revoke all on function public.sync_instructor_group_documents(uuid)
  from public, anon, authenticated;
grant execute on function public.sync_instructor_group_documents(uuid)
  to service_role;

comment on function public.sync_instructor_group_documents(uuid) is
  'Under a row lock on the instructor: archives their open assignments of documents '
  'published to a group that no longer includes their type, then, when approved and '
  'active, assigns every live group document that includes it. Completed assignments and '
  'documents published to selected people are never touched.';

create or replace function public.archive_document_outside_group(p_template_id uuid)
returns table (assignment_id uuid, subject_id uuid, season text, previous_status text)
language plpgsql
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_assign_to text;
  v_group text;
begin
  select t.assign_to, t.assign_group
    into v_assign_to, v_group
  from document_templates t
  where t.id = p_template_id
  for update;

  if not found or v_assign_to is distinct from 'all' or v_group = 'everyone' then
    return;
  end if;

  return query
  with targets as (
    select a.id, a.status
    from document_assignments a
    join instructors i on i.id = a.subject_id
    where a.template_id = p_template_id
      and a.subject_type = 'instructor'
      and a.status not in ('completed', 'archived')
      and a.completed_at is null
      and i.instructor_type <> v_group
    for update of a
  ), archived as (
    update document_assignments a
       set status = 'archived'
      from targets
     where a.id = targets.id
    returning a.id, a.subject_id, a.season, targets.status as previous_status
  )
  select archived.id, archived.subject_id, archived.season, archived.previous_status
  from archived;
end;
$$;

revoke all on function public.archive_document_outside_group(uuid)
  from public, anon, authenticated;
grant execute on function public.archive_document_outside_group(uuid)
  to service_role;

comment on function public.archive_document_outside_group(uuid) is
  'Archives the open assignments of a document published to a group held by '
  'instructors outside that group. Completed assignments stay.';
