create or replace function public.classes_require_affiliated_instructor()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_type text;
begin
  select i.instructor_type into v_type
    from instructors i
   where i.id = new.instructor_id
     for share;
  if v_type = 'non_affiliated' then
    raise exception 'instructor % is non-affiliated and cannot take an upcoming class', new.instructor_id
      using errcode = 'SBNA1';
  end if;
  return new;
end;
$$;

revoke all on function public.classes_require_affiliated_instructor()
  from public, anon, authenticated;

drop trigger if exists classes_require_affiliated_instructor_insert on classes;
create trigger classes_require_affiliated_instructor_insert
  before insert on classes
  for each row
  when (new.status = 'scheduled' and new.ends_at > now())
  execute function public.classes_require_affiliated_instructor();

drop trigger if exists classes_require_affiliated_instructor_update on classes;
create trigger classes_require_affiliated_instructor_update
  before update of instructor_id, status, ends_at on classes
  for each row
  when (new.status = 'scheduled'
        and new.ends_at > now()
        and (old.instructor_id is distinct from new.instructor_id
             or old.status is distinct from 'scheduled'
             or old.ends_at <= now()))
  execute function public.classes_require_affiliated_instructor();

create or replace function public.instructors_refuse_non_affiliated_with_classes()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_count int;
begin
  select count(*) into v_count
    from classes c
   where c.instructor_id = new.id
     and c.status = 'scheduled'
     and c.ends_at > now();
  if v_count > 0 then
    raise exception 'instructor % has % upcoming classes', new.id, v_count
      using errcode = 'SBNA2';
  end if;
  return new;
end;
$$;

revoke all on function public.instructors_refuse_non_affiliated_with_classes()
  from public, anon, authenticated;

drop trigger if exists instructors_refuse_non_affiliated_with_classes on instructors;
create trigger instructors_refuse_non_affiliated_with_classes
  before update of instructor_type on instructors
  for each row
  when (new.instructor_type = 'non_affiliated'
        and old.instructor_type is distinct from 'non_affiliated')
  execute function public.instructors_refuse_non_affiliated_with_classes();

create or replace function public.set_instructor_type(
  p_instructor_id uuid,
  p_instructor_type text
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_from text;
  v_count int;
begin
  select i.instructor_type into v_from
    from instructors i
   where i.id = p_instructor_id
     for no key update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_from = p_instructor_type then
    return jsonb_build_object('outcome', 'unchanged', 'from', v_from);
  end if;

  if p_instructor_type = 'non_affiliated' then
    select count(*) into v_count
      from classes c
     where c.instructor_id = p_instructor_id
       and c.status = 'scheduled'
       and c.ends_at > now();
    if v_count > 0 then
      return jsonb_build_object('outcome', 'upcoming_classes', 'from', v_from, 'count', v_count);
    end if;
  end if;

  update instructors
     set instructor_type = p_instructor_type
   where id = p_instructor_id;
  return jsonb_build_object('outcome', 'updated', 'from', v_from);
end;
$$;

revoke all on function public.set_instructor_type(uuid, text)
  from public, anon, authenticated;
grant execute on function public.set_instructor_type(uuid, text)
  to service_role;

create or replace function public.commit_class_import(
  p_import_id uuid,
  p_actor uuid
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_status        text;
  v_total         int;
  v_ready         int;
  v_created       int;
  v_participants  int;
  v_linked        int;
  v_counts        jsonb;
  v_blocking      constant text[] := array[
    'instructor_not_found', 'instructor_ambiguous', 'lesson_type_unmapped',
    'invalid_row', 'duplicate_row'
  ];
begin
  select status into v_status
  from class_imports
  where id = p_import_id
  for update;

  if not found then
    raise exception 'class import % not found', p_import_id
      using errcode = 'P0002';
  end if;
  if v_status <> 'draft' then
    raise exception 'class import % is %', p_import_id, v_status
      using errcode = '55000';
  end if;

  select count(*) into v_total
  from class_import_rows
  where import_id = p_import_id;

  create temporary table class_import_ready on commit drop as
  select distinct on (r.external_id) r.*
  from class_import_rows r
  where r.import_id = p_import_id
    and r.instructor_id is not null
    and r.lesson_type_id is not null
    and r.starts_at is not null
    and r.ends_at > r.starts_at
    and r.status_to_set is not null
    and not (r.problems && v_blocking)
  order by r.external_id, r.row_no;

  perform 1
  from instructors i
  where i.id in (
    select r.instructor_id
    from class_import_ready r
    where r.status_to_set = 'scheduled'
      and r.ends_at > now()
  )
  order by i.id
  for share;

  delete from class_import_ready r
  using instructors i
  where i.id = r.instructor_id
    and i.instructor_type = 'non_affiliated'
    and r.status_to_set = 'scheduled'
    and r.ends_at > now();

  select count(*) into v_ready from class_import_ready;

  with inserted as (
    insert into classes (
      instructor_id, lesson_type_id, starts_at, ends_at, status, source,
      notes, created_by, import_external_id
    )
    select r.instructor_id, r.lesson_type_id, r.starts_at, r.ends_at,
           case when r.status_to_set = 'scheduled' and r.ends_at <= now()
                then 'completed' else r.status_to_set end,
           'app_import',
           nullif(btrim(r.raw ->> 'internalNotes'), ''),
           p_actor,
           r.external_id
    from class_import_ready r
    on conflict (import_external_id) where import_external_id is not null
      do nothing
    returning id, import_external_id
  ), participants as (
    insert into class_participants (class_id, customer_id)
    select i.id, r.customer_id
    from inserted i
    join class_import_ready r on r.external_id = i.import_external_id
    where r.customer_id is not null
    on conflict do nothing
    returning 1
  )
  select (select count(*) from inserted), (select count(*) from participants)
  into v_created, v_participants;

  update class_import_rows r
  set class_id = c.id
  from classes c, class_import_ready ready
  where r.import_id = p_import_id
    and r.row_no = ready.row_no
    and c.import_external_id = ready.external_id;
  get diagnostics v_linked = row_count;

  drop table class_import_ready;

  v_counts := jsonb_build_object(
    'total', v_total,
    'ready', v_ready,
    'created', v_created,
    'alreadyImported', v_linked - v_created,
    'participants', v_participants,
    'skipped', v_total - v_linked
  );

  update class_imports
  set status = 'committed',
      committed_by = p_actor,
      committed_at = now(),
      counts = counts || jsonb_build_object('commit', v_counts)
  where id = p_import_id;

  return v_counts;
end
$$;

revoke all on function public.commit_class_import(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.commit_class_import(uuid, uuid)
  to service_role;
