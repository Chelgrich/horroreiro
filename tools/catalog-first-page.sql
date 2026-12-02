-- Apply before deploying the client that calls this RPC.
begin;

create function public.get_catalog_first_page()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with first_page as (
    select id, slug, title, original_title, year, runtime_minutes, director,
           formats, tags_perceived, search_aliases, poster_url,
           release_year, release_month, sort_order
    from public.movies
    order by release_year desc nulls last, release_month desc nulls last,
             sort_order desc nulls last, title, id
    limit 40
  )
  select jsonb_build_object('movie_index', revisions.movie_index, 'ratings', revisions.ratings, 'reviews', revisions.reviews)
    || jsonb_build_object('movies', coalesce((
    select jsonb_agg(to_jsonb(m) || jsonb_build_object(
      'movie_genres', coalesce((
        select jsonb_agg(jsonb_build_object('genres', jsonb_build_object('name', g.name))
                        order by mg.position)
        from public.movie_genres mg join public.genres g on g.id = mg.genre_id
        where mg.movie_id = m.id
      ), '[]'::jsonb),
      'movie_countries', coalesce((
        select jsonb_agg(jsonb_build_object('countries', jsonb_build_object('name', c.name))
                        order by mc.position nulls last, mc.country_id)
        from public.movie_countries mc join public.countries c on c.id = mc.country_id
        where mc.movie_id = m.id
      ), '[]'::jsonb)
    ) order by m.release_year desc nulls last, m.release_month desc nulls last,
               m.sort_order desc nulls last, m.title, m.id)
    from first_page m
  ), '[]'::jsonb))
  from public.catalog_revisions revisions
$$;

revoke all on function public.get_catalog_first_page() from public, anon, authenticated;
grant execute on function public.get_catalog_first_page() to anon, authenticated;
notify pgrst, 'reload schema';
commit;
