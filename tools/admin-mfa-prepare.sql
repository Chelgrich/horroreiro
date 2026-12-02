begin;
set local lock_timeout = '5s';

-- Keep the existing policy commands, roles, ownership branches and constraints.
do $$
declare
  p record;
  admin_lookup constant text := $pattern$\(EXISTS \( SELECT 1[[:space:]]+FROM profiles[[:space:]]+WHERE \(\(profiles.id = (\( SELECT auth.uid\(\) AS uid\)|auth.uid\(\))\) AND \(profiles.role = 'admin'::text\)\)\)\)$pattern$;
  new_using text;
  new_check text;
  notification_def text := pg_get_functiondef('public.create_notification_test_suite()'::regprocedure);
  notification_guard constant text := $pattern$if not exists \([[:space:]]+select 1[[:space:]]+from public.profiles[[:space:]]+where profiles.id = v_recipient_id[[:space:]]+and profiles.role = 'admin'[[:space:]]*\) then$pattern$;
begin
  for p in
    select * from pg_policies
    where schemaname in ('public', 'storage')
      and concat_ws(' ', qual, with_check) ~ 'profiles.role = ''admin''::text'
  loop
    new_using := regexp_replace(p.qual, admin_lookup, '(SELECT public.is_admin())', 'g');
    new_check := regexp_replace(p.with_check, admin_lookup, '(SELECT public.is_admin())', 'g');
    if concat_ws(' ', new_using, new_check) ~ 'profiles.role = ''admin''::text' then
      raise exception 'Unrecognized admin predicate in %.% policy %', p.schemaname, p.tablename, p.policyname;
    end if;
    execute format('alter policy %I on %I.%I%s%s', p.policyname, p.schemaname, p.tablename,
      case when new_using is not null then format(' using (%s)', new_using) else '' end,
      case when new_check is not null then format(' with check (%s)', new_check) else '' end);
  end loop;

  if notification_def ~ notification_guard then
    execute regexp_replace(notification_def, notification_guard, 'if not public.is_admin() then');
  elsif notification_def !~ 'if not public\.is_admin\(\) then' then
    raise exception 'Unrecognized notification test RPC guard';
  end if;
end
$$;

alter policy "Authenticated users can upload posters" on storage.objects
  with check (bucket_id = 'posters' and (select public.is_admin()));
alter policy "Authenticated users can update posters" on storage.objects
  using (bucket_id = 'posters' and (select public.is_admin()))
  with check (bucket_id = 'posters' and (select public.is_admin()));
alter policy "Authenticated users can delete posters" on storage.objects
  using (bucket_id = 'posters' and (select public.is_admin()));

commit;
