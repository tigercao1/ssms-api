\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email)
values ('11111111-1111-4111-8111-111111111330', 'ci-statement-issues@example.com');
insert into instructors (id, auth_user_id, email, display_name_en)
values ('22222222-2222-4222-8222-222222222330', '11111111-1111-4111-8111-111111111330',
        'ci-statement-issues@example.com', 'CI Statement Issues');
insert into payroll_periods (id, starts_on, ends_on)
values ('66666666-6666-4666-8666-666666666330', '2025-12-15', '2025-12-28');

do $$
declare
  i constant uuid := '22222222-2222-4222-8222-222222222330';
  p constant uuid := '66666666-6666-4666-8666-666666666330';
  sha_a constant text := repeat('a', 64);
  sha_b constant text := repeat('b', 64);
  r earnings_statement_issues;
  n int;
begin
  select * into r from public.issue_earnings_statement(
    i, p, '2026-01-16 12:00-05', '2026-01-20', 'SSE-A', 'k/SSE-A.pdf', sha_a);
  if r.statement_no is distinct from 'SSE-A' or r.issued_on <> '2026-01-20'
     or r.object_key <> 'k/SSE-A.pdf' or r.sha256 <> sha_a then
    raise exception 'the first download did not fix the issue: %', r;
  end if;

  select * into r from public.issue_earnings_statement(
    i, p, '2026-01-16 12:00-05', '2026-03-02', 'SSE-A2', 'k/SSE-A2.pdf', sha_b);
  if r.statement_no is distinct from 'SSE-A' or r.issued_on <> '2026-01-20'
     or r.object_key <> 'k/SSE-A.pdf' or r.sha256 <> sha_a then
    raise exception 'a later download changed the issue: %', r;
  end if;

  select * into r from public.issue_earnings_statement(
    i, p, '2026-02-06 12:00-05', '2026-02-10', 'SSE-B', 'k/SSE-B.pdf', sha_b);
  if r.statement_no is distinct from 'SSE-B' or r.issued_on <> '2026-02-10'
     or r.period_finalized_at <> '2026-02-06 12:00-05'
     or r.object_key <> 'k/SSE-B.pdf' or r.sha256 <> sha_b then
    raise exception 'a download after a new finalization did not replace the issue: %', r;
  end if;

  select count(*) into n from public.issue_earnings_statement(
    i, p, '2026-01-16 12:00-05', '2026-02-11', 'SSE-A3', 'k/SSE-A3.pdf', sha_a);
  if n <> 0 then
    raise exception 'a download from an older finalization got an issue row back';
  end if;
  select * into r from earnings_statement_issues where instructor_id = i and period_id = p;
  if r.statement_no <> 'SSE-B' or r.object_key <> 'k/SSE-B.pdf' then
    raise exception 'a download from an older finalization replaced the issue: %', r;
  end if;

  if (select count(*) from earnings_statement_issues where instructor_id = i) <> 1 then
    raise exception 'a period has more than one issue row';
  end if;

  begin
    perform public.issue_earnings_statement(
      i, p, '2026-03-01 12:00-05', '2026-03-02', 'SSE-C', 'k/SSE-C.pdf', 'not-a-sha');
    raise exception 'an issue without a sha256 digest was recorded';
  exception when check_violation then
    null;
  end;
end
$$;

do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated'] loop
    if has_table_privilege(role_name, 'earnings_statement_issues', 'select')
       or has_table_privilege(role_name, 'earnings_statement_issues', 'insert') then
      raise exception '% can read or write earnings_statement_issues', role_name;
    end if;
    if has_function_privilege(role_name,
         'public.issue_earnings_statement(uuid, uuid, timestamptz, date, text, text, text)', 'execute') then
      raise exception '% can execute issue_earnings_statement', role_name;
    end if;
  end loop;
  if not has_function_privilege('service_role',
       'public.issue_earnings_statement(uuid, uuid, timestamptz, date, text, text, text)', 'execute') then
    raise exception 'service_role cannot execute issue_earnings_statement';
  end if;
  if not (select relrowsecurity and relforcerowsecurity from pg_class
           where oid = 'public.earnings_statement_issues'::regclass) then
    raise exception 'earnings_statement_issues does not force row level security';
  end if;
end
$$;

rollback;

\echo 'Earnings statement issue checks passed.'
