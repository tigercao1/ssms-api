\set ON_ERROR_STOP on
\o /dev/null
begin;

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111601', 'ci-group-ours@example.com'),
  ('11111111-1111-4111-8111-111111111602', 'ci-group-theirs@example.com');
insert into instructors (id, auth_user_id, email, approval_status, is_active, instructor_type) values
  ('22222222-2222-4222-8222-222222222601', '11111111-1111-4111-8111-111111111601',
   'ci-group-ours@example.com', 'approved', true, 'affiliated'),
  ('22222222-2222-4222-8222-222222222602', '11111111-1111-4111-8111-111111111602',
   'ci-group-theirs@example.com', 'approved', true, 'non_affiliated');
insert into document_templates (id, kind, audience, title_en, status, assign_to, season)
values ('33333333-3333-4333-8333-333333333601', 'read', 'instructor', 'CI default group',
        'live', 'all', '2026/27');
insert into document_templates (id, kind, audience, title_en, status, assign_to, assign_group, season)
values
  ('33333333-3333-4333-8333-333333333602', 'read', 'instructor', 'CI everyone',
   'live', 'all', 'everyone', '2026/27'),
  ('33333333-3333-4333-8333-333333333603', 'read', 'instructor', 'CI non-affiliated',
   'live', 'all', 'non_affiliated', '2026/27'),
  ('33333333-3333-4333-8333-333333333604', 'read', 'instructor', 'CI selected',
   'live', 'selected', 'non_affiliated', '2026/27');
insert into document_assignments (template_id, subject_type, subject_id, season, status)
select t.id, 'instructor', i.id, '2026/27', 'completed'
  from (values ('33333333-3333-4333-8333-333333333601'::uuid),
               ('33333333-3333-4333-8333-333333333602'::uuid),
               ('33333333-3333-4333-8333-333333333603'::uuid),
               ('33333333-3333-4333-8333-333333333604'::uuid)) as t (id)
 cross join (values ('22222222-2222-4222-8222-222222222601'::uuid),
                    ('22222222-2222-4222-8222-222222222602'::uuid)) as i (id);

do $$
declare
  got text;
  expected text[][] := array[
    ['33333333-3333-4333-8333-333333333601', '2', '1', '1'],
    ['33333333-3333-4333-8333-333333333602', '2', '2', '2'],
    ['33333333-3333-4333-8333-333333333603', '2', '1', '1'],
    ['33333333-3333-4333-8333-333333333604', '2', '2', '2']
  ];
  r record;
begin
  select assign_group into got from document_templates
   where id = '33333333-3333-4333-8333-333333333601';
  if got <> 'affiliated' then
    raise exception 'default assign_group: expected affiliated, got %', got;
  end if;

  begin
    update document_templates set assign_group = 'all'
     where id = '33333333-3333-4333-8333-333333333601';
    raise exception 'assign_group accepted an unknown value';
  exception when check_violation then
    null;
  end;

  for i in 1 .. array_length(expected, 1) loop
    select * into strict r
      from public.document_template_stats(array[expected[i][1]::uuid]);
    if r.assigned_count <> expected[i][2]::int
       or r.approved_assigned_count <> expected[i][3]::int
       or r.approved_completed_count <> expected[i][4]::int then
      raise exception 'template %: expected % assigned, % and % in its group, got %',
        expected[i][1], expected[i][2], expected[i][3], expected[i][4], r;
    end if;
  end loop;
end
$$;

do $$
begin
  if has_function_privilege('anon', 'public.document_template_stats(uuid[])', 'execute')
     or has_function_privilege('authenticated', 'public.document_template_stats(uuid[])', 'execute') then
    raise exception 'document_template_stats is executable by anon or authenticated';
  end if;
end
$$;

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111611', 'ci-group-switch@example.com'),
  ('11111111-1111-4111-8111-111111111612', 'ci-group-pending@example.com'),
  ('11111111-1111-4111-8111-111111111613', 'ci-group-inactive@example.com');
insert into instructors (id, auth_user_id, email, approval_status, is_active, instructor_type) values
  ('22222222-2222-4222-8222-222222222611', '11111111-1111-4111-8111-111111111611',
   'ci-group-switch@example.com', 'approved', true, 'affiliated'),
  ('22222222-2222-4222-8222-222222222612', '11111111-1111-4111-8111-111111111612',
   'ci-group-pending@example.com', 'pending', true, 'non_affiliated'),
  ('22222222-2222-4222-8222-222222222613', '11111111-1111-4111-8111-111111111613',
   'ci-group-inactive@example.com', 'approved', false, 'non_affiliated');
insert into document_templates (id, kind, audience, title_en, status, assign_to, assign_group, season, source_key)
values
  ('33333333-3333-4333-8333-333333333611', 'read', 'instructor', 'CI sync ours open',
   'live', 'all', 'affiliated', '2026/27', 'k'),
  ('33333333-3333-4333-8333-333333333612', 'read', 'instructor', 'CI sync ours done',
   'live', 'all', 'affiliated', '2026/27', 'k'),
  ('33333333-3333-4333-8333-333333333613', 'read', 'instructor', 'CI sync picked',
   'live', 'selected', 'affiliated', '2026/27', 'k'),
  ('33333333-3333-4333-8333-333333333614', 'read', 'instructor', 'CI sync theirs',
   'live', 'all', 'non_affiliated', '2026/27', 'k'),
  ('33333333-3333-4333-8333-333333333615', 'read', 'instructor', 'CI sync everyone',
   'live', 'all', 'everyone', '2026/27', 'k');
insert into document_assignments (template_id, subject_type, subject_id, season, status, completed_at) values
  ('33333333-3333-4333-8333-333333333611', 'instructor', '22222222-2222-4222-8222-222222222611', '2026/27', 'viewed', null),
  ('33333333-3333-4333-8333-333333333612', 'instructor', '22222222-2222-4222-8222-222222222611', '2026/27', 'completed', now()),
  ('33333333-3333-4333-8333-333333333613', 'instructor', '22222222-2222-4222-8222-222222222611', '2026/27', 'assigned', null),
  ('33333333-3333-4333-8333-333333333615', 'instructor', '22222222-2222-4222-8222-222222222611', '2026/27', 'assigned', null),
  ('33333333-3333-4333-8333-333333333611', 'instructor', '22222222-2222-4222-8222-222222222612', '2026/27', 'assigned', null),
  ('33333333-3333-4333-8333-333333333611', 'instructor', '22222222-2222-4222-8222-222222222613', '2026/27', 'assigned', null);

update instructors set instructor_type = 'non_affiliated'
 where id = '22222222-2222-4222-8222-222222222611';

do $$
declare
  got text;
begin
  select string_agg(s.change || ':' || t.title_en, ',' order by s.change, t.title_en) into got
    from public.sync_instructor_group_documents('22222222-2222-4222-8222-222222222611') s
    join document_templates t on t.id = s.template_id
   where t.title_en like 'CI sync %';
  if got is distinct from 'archived:CI sync ours open,created:CI sync theirs' then
    raise exception 'type switch sync: got %', got;
  end if;

  select string_agg(t.title_en || '=' || a.status, ',' order by t.title_en, a.status) into got
    from document_assignments a join document_templates t on t.id = a.template_id
   where a.subject_id = '22222222-2222-4222-8222-222222222611'
     and t.title_en like 'CI sync %';
  if got is distinct from
     'CI sync everyone=assigned,CI sync ours done=completed,CI sync ours open=archived,CI sync picked=assigned,CI sync theirs=assigned' then
    raise exception 'type switch kept the wrong assignments: %', got;
  end if;

  select string_agg(s.change, ',') into got
    from public.sync_instructor_group_documents('22222222-2222-4222-8222-222222222611') s
    join document_templates t on t.id = s.template_id
   where t.title_en like 'CI sync %';
  if got is not null then
    raise exception 'a repeated sync changed something: %', got;
  end if;

  select string_agg(s.change || ':' || t.title_en, ',' order by s.change, t.title_en) into got
    from public.sync_instructor_group_documents('22222222-2222-4222-8222-222222222612') s
    join document_templates t on t.id = s.template_id
   where t.title_en like 'CI sync %';
  if got is distinct from 'archived:CI sync ours open' then
    raise exception 'pending sync must only archive: %', got;
  end if;

  select string_agg(s.change || ':' || t.title_en, ',' order by s.change, t.title_en) into got
    from public.sync_instructor_group_documents('22222222-2222-4222-8222-222222222613') s
    join document_templates t on t.id = s.template_id
   where t.title_en like 'CI sync %';
  if got is distinct from 'archived:CI sync ours open' then
    raise exception 'deactivated sync must only archive: %', got;
  end if;

  update instructors set is_active = true
   where id = '22222222-2222-4222-8222-222222222613';
  select string_agg(s.change || ':' || t.title_en, ',' order by s.change, t.title_en) into got
    from public.sync_instructor_group_documents('22222222-2222-4222-8222-222222222613') s
    join document_templates t on t.id = s.template_id
   where t.title_en like 'CI sync %';
  if got is distinct from 'created:CI sync everyone,created:CI sync theirs' then
    raise exception 'reactivated sync must assign the group documents: %', got;
  end if;

  if exists (select 1 from public.sync_instructor_group_documents(
               '00000000-0000-4000-8000-000000000000')) then
    raise exception 'sync of an unknown instructor returned rows';
  end if;
end
$$;

insert into document_assignments (template_id, subject_type, subject_id, season, status, completed_at) values
  ('33333333-3333-4333-8333-333333333614', 'instructor', '22222222-2222-4222-8222-222222222601', '2026/27', 'assigned', null),
  ('33333333-3333-4333-8333-333333333613', 'instructor', '22222222-2222-4222-8222-222222222602', '2026/27', 'assigned', null);

do $$
declare
  got text;
begin
  select string_agg(subject_id::text || '/' || previous_status, ',') into got
    from public.archive_document_outside_group('33333333-3333-4333-8333-333333333614');
  if got is distinct from '22222222-2222-4222-8222-222222222601/assigned' then
    raise exception 'archive outside non_affiliated group: got %', got;
  end if;
  if exists (select 1 from public.archive_document_outside_group('33333333-3333-4333-8333-333333333613'))
     or exists (select 1 from public.archive_document_outside_group('33333333-3333-4333-8333-333333333615')) then
    raise exception 'selected or everyone documents must not be archived by group';
  end if;
end
$$;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.sync_instructor_group_documents(uuid)',
    'public.archive_document_outside_group(uuid)'
  ] loop
    if has_function_privilege('anon', fn, 'execute')
       or has_function_privilege('authenticated', fn, 'execute') then
      raise exception '% is executable by anon or authenticated', fn;
    end if;
    if not has_function_privilege('service_role', fn, 'execute') then
      raise exception '% is not executable by service_role', fn;
    end if;
  end loop;
end
$$;

rollback;
\echo 'Document group checks passed.'
