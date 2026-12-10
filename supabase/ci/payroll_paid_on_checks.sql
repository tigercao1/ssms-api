\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email)
values ('11111111-1111-4111-8111-111111111327', 'ci-paid-on@example.com');
insert into instructors (id, auth_user_id, email, display_name_en)
values ('22222222-2222-4222-8222-222222222327', '11111111-1111-4111-8111-111111111327', 'ci-paid-on@example.com', 'CI Paid On');
insert into payroll_periods (id, starts_on, ends_on)
values ('66666666-6666-4666-8666-666666666327', '2026-11-30', '2026-12-13'),
       ('66666666-6666-4666-8666-666666666328', '2026-12-14', '2026-12-27');

do $$
declare
  p constant uuid := '66666666-6666-4666-8666-666666666327';
  q constant uuid := '66666666-6666-4666-8666-666666666328';
  i constant uuid := '22222222-2222-4222-8222-222222222327';
begin
  if (select paid_on from payroll_periods where id = p) is not null then
    raise exception 'an open period has a payment date';
  end if;
  begin
    update payroll_periods set paid_on = '2026-12-14' where id = p;
    raise exception 'an open period accepted a payment date';
  exception when check_violation then null;
  end;

  insert into payroll_lines (period_id, instructor_id, kind, description, amount)
  values (p, i, 'adjustment', 'Bonus', 25);
  perform public.payroll_finalize(p, '[]'::jsonb, null, '2026-12-18');
  if (select paid_on from payroll_periods where id = p) <> date '2026-12-18' then
    raise exception 'finalize did not store the given payment date';
  end if;
  begin
    update payroll_periods set paid_on = null where id = p;
    raise exception 'a finalized period lost its payment date';
  exception when check_violation then null;
  end;
  update payroll_periods set paid_on = '2026-12-19' where id = p;

  perform public.payroll_reopen(p);
  if (select paid_on from payroll_periods where id = p) is not null then
    raise exception 'reopen did not clear the payment date';
  end if;

  perform public.payroll_finalize(p, '[]'::jsonb, null);
  if (select paid_on from payroll_periods where id = p)
     <> (now() at time zone 'America/Toronto')::date then
    raise exception 'the three-argument finalize did not default the payment date to today in Toronto';
  end if;

  perform public.payroll_finalize(q, '[]'::jsonb, null, null);
  if (select paid_on from payroll_periods where id = q)
     <> (now() at time zone 'America/Toronto')::date then
    raise exception 'finalize without a payment date did not default to today in Toronto';
  end if;
end
$$;

do $$
declare
  f constant text := 'public.payroll_finalize(uuid, jsonb, uuid, date)';
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if has_function_privilege(r, f, 'execute') then
      raise exception '% can execute %', r, f;
    end if;
  end loop;
  if exists (
    select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     where p.oid = f::regprocedure and a.grantee = 0
  ) then
    raise exception 'PUBLIC can execute %', f;
  end if;
  if not has_function_privilege('service_role', f, 'execute') then
    raise exception 'service_role cannot execute %', f;
  end if;
end
$$;

rollback;
\echo 'Payroll payment date checks passed.'
