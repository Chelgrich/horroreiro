begin;
set local lock_timeout = '5s';

do $$
begin
  if not exists (select from public.profiles where role = 'admin') or exists (
    select from public.profiles p where p.role = 'admin' and not exists (
      select from auth.mfa_factors f where f.user_id = p.id
        and f.factor_type = 'totp' and f.status = 'verified'
    )
  ) then
    raise exception 'Every administrator must verify a TOTP factor before enabling the admin MFA requirement';
  end if;
end
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal') = 'aal2', false) and exists (
    select 1
    from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin'
      and exists (select from auth.mfa_factors f where f.user_id = p.id
        and f.factor_type = 'totp' and f.status = 'verified')
  );
$$;

do $$
declare
  admin_id uuid := (select id from public.profiles where role = 'admin' limit 1);
  original_claims text := current_setting('request.jwt.claims', true);
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin_id, 'aal', 'aal1')::text, true);
  assert not public.is_admin(), 'Password-only admin session must be denied';
  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin_id, 'aal', 'aal2')::text, true);
  assert public.is_admin(), 'Verified administrator must retain access';
  perform set_config('request.jwt.claims', coalesce(original_claims, ''), true);
end
$$;

commit;
