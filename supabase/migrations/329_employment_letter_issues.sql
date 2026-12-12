create table if not exists employment_letter_issues (
  instructor_id uuid not null references instructors (id) on delete cascade,
  season_key    text not null check (char_length(season_key) between 1 and 32),
  issued_on     date not null,
  reference     text not null,
  created_at    timestamptz not null default now(),
  primary key (instructor_id, season_key, issued_on)
);

alter table employment_letter_issues enable row level security;
alter table employment_letter_issues force row level security;
revoke all on employment_letter_issues from public, anon, authenticated;

create or replace function public.issue_employment_letter(
  p_instructor_id uuid,
  p_season_key text,
  p_issued_on date,
  p_reference text,
  p_limit int
)
returns table (allowed boolean, remaining int)
language plpgsql
set search_path = public
as $$
declare
  v_used int;
begin
  perform pg_advisory_xact_lock(
    hashtext('employment_letter_issues'), hashtext(p_instructor_id::text));

  if exists (
    select 1 from employment_letter_issues i
     where i.instructor_id = p_instructor_id
       and i.season_key = p_season_key
       and i.issued_on = p_issued_on
  ) then
    allowed := true;
  else
    select count(*)::int into v_used
      from employment_letter_issues i
     where i.instructor_id = p_instructor_id
       and i.season_key = p_season_key;
    allowed := v_used < p_limit;
    if allowed then
      insert into employment_letter_issues
        (instructor_id, season_key, issued_on, reference)
      values (p_instructor_id, p_season_key, p_issued_on, p_reference);
    end if;
  end if;

  select greatest(p_limit - count(*)::int, 0) into remaining
    from employment_letter_issues i
   where i.instructor_id = p_instructor_id
     and i.season_key = p_season_key;

  return next;
end;
$$;

revoke all on function public.issue_employment_letter(uuid, text, date, text, int)
  from public, anon, authenticated;
grant execute on function public.issue_employment_letter(uuid, text, date, text, int)
  to service_role;
