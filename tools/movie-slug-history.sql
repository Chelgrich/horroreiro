-- Apply before deploying the redirect routes and updating existing movie URLs.
begin;
set local lock_timeout = '5s';

create table public.movie_slug_history (
  slug text primary key check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  movie_id uuid not null references public.movies(id) on delete cascade
);
create index movie_slug_history_movie_id_idx on public.movie_slug_history (movie_id);
alter table public.movie_slug_history enable row level security;
revoke all on public.movie_slug_history from public, anon, authenticated;
grant select on public.movie_slug_history to anon, authenticated;
create policy movie_slug_history_public_read on public.movie_slug_history
  for select to anon, authenticated using (true);

-- Keep the seed and trigger installation atomic with respect to movie writes.
lock table public.movies in share row exclusive mode;
insert into public.movie_slug_history (slug, movie_id)
select slug, id from public.movies where slug is not null;

create function public.horroreiro_reserve_movie_slug()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.slug is not null and (tg_op = 'INSERT' or new.slug is distinct from old.slug) then
    insert into public.movie_slug_history (slug, movie_id) values (new.slug, new.id)
    on conflict (slug) do nothing;
    if not found and not exists (select 1 from public.movie_slug_history where slug = new.slug and movie_id = new.id) then
      raise exception 'Movie slug already reserved' using errcode = '23505';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.horroreiro_reserve_movie_slug() from public, anon, authenticated;

create trigger horroreiro_reserve_movie_slug
after insert or update of slug on public.movies
for each row execute function public.horroreiro_reserve_movie_slug();

notify pgrst, 'reload schema';
commit;
