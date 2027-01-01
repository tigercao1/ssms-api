create or replace function public.student_name_key(p_name text)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(lower(regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g')), '');
$$;

revoke all on function public.student_name_key(text)
  from public, anon, authenticated;
grant execute on function public.student_name_key(text)
  to service_role;

create or replace function public.lesson_insurance_students_valid(p_students jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select jsonb_typeof(p_students) = 'array'
     and jsonb_array_length(p_students) between 1 and 50
     and not exists (
       select 1 from jsonb_array_elements(p_students) s
        where jsonb_typeof(s) <> 'object'
           or jsonb_typeof(s -> 'name') is distinct from 'string'
           or char_length(s ->> 'name') not between 1 and 200
           or btrim(s ->> 'name') <> (s ->> 'name')
           or (s ? 'waiverConfirmed' and jsonb_typeof(s -> 'waiverConfirmed') <> 'boolean')
           or (s ? 'id' and (jsonb_typeof(s -> 'id') <> 'string'
                             or (s ->> 'id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
           or (s ? 'customerId' and (jsonb_typeof(s -> 'customerId') <> 'string'
                                     or (s ->> 'customerId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                     or not s ? 'id'))
           or (s ? 'nameKey' and (jsonb_typeof(s -> 'nameKey') <> 'string'
                                  or char_length(s ->> 'nameKey') not between 1 and 500
                                  or not s ? 'customerId'))
     );
$$;

revoke all on function public.lesson_insurance_students_valid(jsonb)
  from public, anon, authenticated;

alter table waiver_signature_instructors
  add column if not exists source text not null default 'link'
    constraint waiver_signature_instructors_source_check
    check (source in ('link', 'email_check'));

alter table waiver_signature_instructors
  drop constraint waiver_signature_instructors_pkey;
alter table waiver_signature_instructors
  add constraint waiver_signature_instructors_pkey
  primary key (assignment_id, instructor_id);

create or replace function public.link_waiver_signature(
  p_assignment_id uuid,
  p_code text,
  p_student_name text
)
returns boolean
language sql
volatile
security invoker
set search_path = public
as $$
  with linked as (
    insert into waiver_signature_instructors (assignment_id, instructor_id, student_name)
    select a.id, w.instructor_id, btrim(p_student_name)
      from instructor_waiver_codes w
      join document_assignments a
        on a.id = p_assignment_id
       and a.subject_type = 'customer'
       and a.status = 'completed'
     where w.code = p_code
       and not exists (
             select 1 from waiver_signature_instructors l
              where l.assignment_id = p_assignment_id)
    on conflict (assignment_id, instructor_id) do nothing
    returning 1
  )
  select exists (select 1 from linked);
$$;

revoke all on function public.link_waiver_signature(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.link_waiver_signature(uuid, text, text)
  to service_role;

create or replace function public.waiver_student_name(p_assignment document_assignments)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(btrim(case when p_assignment.source = 'jotform'
                           then p_assignment.field_values ->> 'participantName'
                           else p_assignment.field_values ->> 'participant_name' end), '');
$$;

revoke all on function public.waiver_student_name(document_assignments)
  from public, anon, authenticated;
grant execute on function public.waiver_student_name(document_assignments)
  to service_role;

create or replace function public.customer_club_waivers(p_customer_ids uuid[])
returns table (customer_id uuid, assignment_id uuid, signed_at timestamptz)
language sql
stable
security invoker
set search_path = public
as $$
  with customer as (
    select c.id,
           lower(btrim(c.email)) as email,
           student_name_key(concat_ws(' ', c.first_name, c.last_name)) as name_key
      from customers c
     where c.id = any (p_customer_ids)
  ),
  known as (
    select c.*
      from customer c
     where c.name_key is not null
       and not exists (
             select 1
               from customers d
              where d.id <> c.id
                and d.shopify_deleted_at is null
                and lower(btrim(d.email)) = c.email
                and student_name_key(concat_ws(' ', d.first_name, d.last_name)) = c.name_key)
  ),
  candidates as (
    select c.id as customer_id, c.name_key, x.id
      from known c
      cross join lateral (
        select a.id
          from document_assignments a
         where a.subject_type = 'customer'
           and a.subject_id = c.id
        union
        select a.id
          from document_assignments a
         where a.status = 'completed'
           and lower(a.signer_email) = c.email
        union
        select a.id
          from customers o
          join document_assignments a
            on a.subject_type = 'customer'
           and a.subject_id = o.id
         where lower(o.email) = c.email
      ) x
  )
  select k.customer_id, a.id, a.completed_at
    from candidates k
    join document_assignments a on a.id = k.id
    join document_templates t on t.id = a.template_id and t.slug = 'waiver'
   where a.status = 'completed'
     and a.subject_type = 'customer'
     and student_name_key(waiver_student_name(a)) = k.name_key;
$$;

revoke all on function public.customer_club_waivers(uuid[])
  from public, anon, authenticated;
grant execute on function public.customer_club_waivers(uuid[])
  to service_role;

create or replace function public.instructor_student_people(
  p_instructor_id uuid,
  p_query text,
  p_name_keys text[],
  p_customer_ids uuid[],
  p_limit int
)
returns table (customer_id uuid, name_key text, name text)
language sql
stable
security invoker
set search_path = public
as $$
  with search as (
    select lower(btrim(coalesce(p_query, ''))) as q,
           coalesce(student_name_key(p_query), '') as q_key
  ),
  class_customers as (
    select p.customer_id as id
      from class_participants p
      join classes k on k.id = p.class_id
     where k.instructor_id = p_instructor_id
       and k.status <> 'cancelled'
  ),
  class_students as (
    select c.id,
           nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), '') as name
      from customers c, search s
     where c.id in (select id from class_customers)
       and case when p_name_keys is null and p_customer_ids is null then strpos(c.search_text, s.q) > 0
                else coalesce(student_name_key(concat_ws(' ', c.first_name, c.last_name)) = any (p_name_keys), false)
                     or coalesce(c.id = any (p_customer_ids), false)
           end
     order by 2 nulls last, c.id
     limit p_limit
  ),
  linked_signatures as (
    select a.id as assignment_id,
           a.subject_id as customer_id,
           student_name_key(l.student_name) as name_key,
           btrim(l.student_name) as name,
           a.completed_at
      from waiver_signature_instructors l
      join document_assignments a on a.id = l.assignment_id
     where l.instructor_id = p_instructor_id
       and a.status = 'completed'
       and a.subject_type = 'customer'
  ),
  linked_students as (
    select g.customer_id,
           g.name_key,
           (array_agg(g.name order by g.completed_at desc))[1] as name
      from linked_signatures g, search s
     where case when p_name_keys is null and p_customer_ids is null then strpos(g.name_key, s.q_key) > 0
                else coalesce(g.name_key = any (p_name_keys), false)
                     or coalesce(g.customer_id = any (p_customer_ids), false)
           end
       and not exists (
             select 1
               from customers c
              where c.id = g.customer_id
                and c.id in (select id from class_customers)
                and student_name_key(concat_ws(' ', c.first_name, c.last_name)) = g.name_key
                and exists (select 1 from customer_club_waivers(array[c.id]) w where w.assignment_id = g.assignment_id))
     group by g.customer_id, g.name_key
     order by 3, 1, 2
     limit p_limit
  )
  select people.customer_id, people.name_key, people.name
    from (
      select s.id as customer_id, null::text as name_key, s.name, 0 as source
        from class_students s
      union all
      select l.customer_id, l.name_key, l.name, 1
        from linked_students l
    ) people
   order by people.name nulls last, people.source, people.customer_id, people.name_key
   limit p_limit;
$$;

revoke all on function public.instructor_student_people(uuid, text, text[], uuid[], int)
  from public, anon, authenticated;
grant execute on function public.instructor_student_people(uuid, text, text[], uuid[], int)
  to service_role;

create or replace function public.club_waiver_signatures(p_people jsonb)
returns table (customer_id uuid, name_key text, signed_at timestamptz)
language sql
stable
security invoker
set search_path = public
as $$
  with people as (
    select distinct (p ->> 'customerId')::uuid as customer_id,
           nullif(p ->> 'nameKey', '') as name_key
      from jsonb_array_elements(coalesce(p_people, '[]'::jsonb)) p
  ),
  waiver as (
    select t.id from document_templates t where t.slug = 'waiver'
  )
  select s.customer_id, null::text, s.signed_at
    from customer_club_waivers(array(select p.customer_id from people p where p.name_key is null)) s
  union all
  select p.customer_id, p.name_key, a.completed_at
    from people p
    join document_assignments a
      on a.subject_type = 'customer'
     and a.subject_id = p.customer_id
     and a.status = 'completed'
   where p.name_key is not null
     and a.template_id in (select id from waiver)
     and student_name_key(waiver_student_name(a)) = p.name_key;
$$;

revoke all on function public.club_waiver_signatures(jsonb)
  from public, anon, authenticated;
grant execute on function public.club_waiver_signatures(jsonb)
  to service_role;

create table if not exists waiver_email_checks (
  id             bigint generated always as identity primary key,
  instructor_id  uuid not null references instructors (id) on delete cascade,
  email_hash     text not null
                   constraint waiver_email_checks_email_hash_check
                   check (email_hash ~ '^[0-9a-f]{64}$'),
  matched        boolean not null,
  checked_at     timestamptz not null default now()
);

create index if not exists waiver_email_checks_instructor_checked_at_idx
  on waiver_email_checks (instructor_id, checked_at);

alter table waiver_email_checks enable row level security;
alter table waiver_email_checks force row level security;
revoke all on waiver_email_checks from public, anon, authenticated;

create or replace function public.instructor_waiver_email_check(
  p_instructor_id uuid,
  p_email text,
  p_name text,
  p_limit int,
  p_window_seconds int
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_key text := student_name_key(p_name);
  v_customer uuid;
  v_name text;
begin
  perform pg_advisory_xact_lock(
    hashtext('waiver_email_checks'),
    hashtext(p_instructor_id::text)
  );

  if (select count(*) from waiver_email_checks
       where instructor_id = p_instructor_id
         and checked_at > now() - make_interval(secs => p_window_seconds)) >= p_limit then
    return jsonb_build_object('outcome', 'limited');
  end if;

  with matches as (
    select a.id, a.subject_id, a.completed_at, waiver_student_name(a) as name
      from document_assignments a
      join document_templates t on t.id = a.template_id and t.slug = 'waiver'
     where a.status = 'completed'
       and a.subject_type = 'customer'
       and lower(a.signer_email) = v_email
       and v_email <> ''
       and v_key is not null
  ),
  named as (
    select m.* from matches m where student_name_key(m.name) = v_key
  ),
  linked as (
    insert into waiver_signature_instructors (assignment_id, instructor_id, student_name, source)
    select n.id, p_instructor_id, n.name, 'email_check' from named n
    on conflict (assignment_id, instructor_id) do nothing
    returning 1
  )
  select n.subject_id, n.name into v_customer, v_name
    from named n
   order by n.completed_at desc, n.id
   limit 1;

  insert into waiver_email_checks (instructor_id, email_hash, matched)
  values (p_instructor_id, encode(sha256(convert_to(v_email, 'UTF8')), 'hex'), v_customer is not null);

  if v_customer is null then
    return jsonb_build_object('outcome', 'no_match');
  end if;
  return jsonb_build_object(
    'outcome', 'matched',
    'customer_id', v_customer,
    'name_key', v_key,
    'name', v_name
  );
end;
$$;

revoke all on function public.instructor_waiver_email_check(uuid, text, text, int, int)
  from public, anon, authenticated;
grant execute on function public.instructor_waiver_email_check(uuid, text, text, int, int)
  to service_role;

create or replace function public.lesson_insurance_set_student_person(
  p_instructor_id uuid,
  p_record_id uuid,
  p_student_id uuid,
  p_customer_id uuid,
  p_name_key text
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $$
declare
  v_record lesson_insurance_records;
begin
  select * into v_record from lesson_insurance_records
   where id = p_record_id and instructor_id = p_instructor_id
   for update;
  if not found or v_record.kind <> 'lesson' then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_record.payment_status = 'voided' then
    return jsonb_build_object('outcome', 'voided');
  end if;
  if not exists (
    select 1 from jsonb_array_elements(v_record.students) s
     where s ->> 'id' = p_student_id::text
  ) then
    return jsonb_build_object('outcome', 'no_student');
  end if;

  update lesson_insurance_records r
     set students = (
           select jsonb_agg(
                    case when e.s ->> 'id' = p_student_id::text
                         then (e.s - 'customerId' - 'nameKey')
                              || jsonb_build_object('customerId', p_customer_id)
                              || case when p_name_key is null then '{}'::jsonb
                                      else jsonb_build_object('nameKey', p_name_key) end
                         else e.s end
                    order by e.ord)
             from jsonb_array_elements(r.students) with ordinality as e(s, ord))
   where r.id = p_record_id;

  return jsonb_build_object('outcome', 'updated', 'id', p_record_id);
end;
$$;

revoke all on function public.lesson_insurance_set_student_person(uuid, uuid, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.lesson_insurance_set_student_person(uuid, uuid, uuid, uuid, text)
  to service_role;
