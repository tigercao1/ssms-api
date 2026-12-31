create table if not exists instructor_waiver_codes (
  instructor_id  uuid primary key references instructors (id) on delete cascade,
  code           text not null unique check (code ~ '^[a-km-np-z2-9]{12}$'),
  created_at     timestamptz not null default now()
);

alter table instructor_waiver_codes enable row level security;
alter table instructor_waiver_codes force row level security;
revoke all on instructor_waiver_codes from public, anon, authenticated;

create table if not exists waiver_signature_instructors (
  assignment_id  uuid primary key references document_assignments (id) on delete cascade,
  instructor_id  uuid not null references instructors (id) on delete cascade,
  student_name   text not null check (char_length(btrim(student_name)) between 1 and 500),
  created_at     timestamptz not null default now()
);

create index if not exists waiver_signature_instructors_instructor_idx
  on waiver_signature_instructors (instructor_id);

alter table waiver_signature_instructors enable row level security;
alter table waiver_signature_instructors force row level security;
revoke all on waiver_signature_instructors from public, anon, authenticated;

create or replace function public.instructor_waiver_code(p_instructor_id uuid)
returns text
language plpgsql
volatile
security invoker
set search_path = public
as $$
declare
  v_alphabet constant text := 'abcdefghijkmnpqrstuvwxyz23456789';
  v_bytes bytea;
  v_code text;
begin
  loop
    select w.code into v_code
      from instructor_waiver_codes w
     where w.instructor_id = p_instructor_id;
    if found then
      return v_code;
    end if;
    v_bytes := uuid_send(gen_random_uuid());
    select string_agg(
             substr(v_alphabet, get_byte(v_bytes, case when i < 6 then i else i + 3 end) % 32 + 1, 1),
             '' order by i)
      into v_code
      from generate_series(0, 11) as i;
    begin
      insert into instructor_waiver_codes (instructor_id, code)
      values (p_instructor_id, v_code)
      on conflict (instructor_id) do nothing;
    exception when unique_violation then
      null;
    end;
  end loop;
end;
$$;

revoke all on function public.instructor_waiver_code(uuid)
  from public, anon, authenticated;
grant execute on function public.instructor_waiver_code(uuid)
  to service_role;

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
    on conflict (assignment_id) do nothing
    returning 1
  )
  select exists (select 1 from linked);
$$;

revoke all on function public.link_waiver_signature(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.link_waiver_signature(uuid, text, text)
  to service_role;

create or replace function public.instructor_student_signatures(
  p_instructor_id uuid,
  p_query text,
  p_limit int
)
returns table (name text, signed_at timestamptz)
language sql
stable
security invoker
set search_path = public
as $$
  with search as (
    select lower(btrim(coalesce(p_query, ''))) as q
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
       and strpos(c.search_text, s.q) > 0
     order by 2 nulls last, c.id
     limit p_limit
  ),
  linked_signatures as (
    select btrim(l.student_name) as name,
           lower(btrim(l.student_name)) as name_key,
           coalesce(lower(btrim(a.signer_email)), a.subject_id::text) as signer_key,
           a.completed_at
      from waiver_signature_instructors l
      join document_assignments a on a.id = l.assignment_id
     where l.instructor_id = p_instructor_id
       and a.status = 'completed'
       and not exists (
             select 1
               from customers c
              where c.id = a.subject_id
                and c.id in (select id from class_customers)
                and lower(btrim(concat_ws(' ', c.first_name, c.last_name))) = lower(btrim(l.student_name)))
  ),
  linked_students as (
    select (array_agg(g.name order by g.completed_at desc))[1] as name,
           g.signer_key || ' ' || g.name_key as key,
           max(g.completed_at) as signed_at
      from linked_signatures g, search s
     where strpos(g.name_key, s.q) > 0
     group by g.signer_key, g.name_key
     order by 1, 2
     limit p_limit
  )
  select students.name, students.signed_at
    from (
      select s.name, w.signed_at, 0 as source, s.id::text as tie
        from class_students s
        join customer_latest_signatures(array(select id from class_students)) w
          on w.customer_id = s.id
      union all
      select l.name, l.signed_at, 1, l.key
        from linked_students l
    ) students
   order by students.name nulls last, students.source, students.tie
   limit p_limit;
$$;

revoke all on function public.instructor_student_signatures(uuid, text, int)
  from public, anon, authenticated;
grant execute on function public.instructor_student_signatures(uuid, text, int)
  to service_role;
