create table if not exists earnings_statement_issues (
  instructor_id       uuid not null references instructors (id) on delete cascade,
  period_id           uuid not null references payroll_periods (id) on delete cascade,
  statement_no        text not null,
  issued_on           date not null,
  period_finalized_at timestamptz not null,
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
  p_statement_no text
)
returns earnings_statement_issues
language plpgsql
set search_path = public
as $$
declare
  v_issue earnings_statement_issues;
begin
  insert into earnings_statement_issues as s
    (instructor_id, period_id, statement_no, issued_on, period_finalized_at)
  values
    (p_instructor_id, p_period_id, p_statement_no, p_issued_on, p_period_finalized_at)
  on conflict (instructor_id, period_id) do update
     set statement_no = excluded.statement_no,
         issued_on = excluded.issued_on,
         period_finalized_at = excluded.period_finalized_at,
         created_at = now()
   where s.period_finalized_at < excluded.period_finalized_at;

  select * into v_issue
    from earnings_statement_issues s
   where s.instructor_id = p_instructor_id
     and s.period_id = p_period_id;
  return v_issue;
end;
$$;

revoke all on function public.issue_earnings_statement(uuid, uuid, timestamptz, date, text)
  from public, anon, authenticated;
grant execute on function public.issue_earnings_statement(uuid, uuid, timestamptz, date, text)
  to service_role;
