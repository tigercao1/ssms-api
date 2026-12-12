create table if not exists earnings_statement_issues (
  instructor_id       uuid not null references instructors (id) on delete cascade,
  period_id           uuid not null references payroll_periods (id) on delete cascade,
  statement_no        text not null,
  issued_on           date not null,
  period_finalized_at timestamptz not null,
  object_key          text not null,
  sha256              text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  created_at          timestamptz not null default now(),
  primary key (instructor_id, period_id)
);

alter table earnings_statement_issues enable row level security;
alter table earnings_statement_issues force row level security;
revoke all on earnings_statement_issues from public, anon, authenticated;

create or replace function public.issue_earnings_statement(
  p_instructor_id uuid,
  p_period_id uuid,
  p_period_finalized_at timestamptz,
  p_issued_on date,
  p_statement_no text,
  p_object_key text,
  p_sha256 text
)
returns setof earnings_statement_issues
language plpgsql
set search_path = public
as $$
begin
  insert into earnings_statement_issues as s
    (instructor_id, period_id, statement_no, issued_on, period_finalized_at, object_key, sha256)
  values
    (p_instructor_id, p_period_id, p_statement_no, p_issued_on, p_period_finalized_at,
     p_object_key, p_sha256)
  on conflict (instructor_id, period_id) do update
     set statement_no = excluded.statement_no,
         issued_on = excluded.issued_on,
         period_finalized_at = excluded.period_finalized_at,
         object_key = excluded.object_key,
         sha256 = excluded.sha256,
         created_at = now()
   where s.period_finalized_at < excluded.period_finalized_at;

  return query
    select * from earnings_statement_issues s
     where s.instructor_id = p_instructor_id
       and s.period_id = p_period_id
       and s.period_finalized_at = p_period_finalized_at;
end;
$$;

revoke all on function public.issue_earnings_statement(uuid, uuid, timestamptz, date, text, text, text)
  from public, anon, authenticated;
grant execute on function public.issue_earnings_statement(uuid, uuid, timestamptz, date, text, text, text)
  to service_role;
