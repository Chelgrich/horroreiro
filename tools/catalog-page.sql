-- Apply before deploying the client that calls this RPC.
begin;

create or replace function public.russian_poster_url(public.movies)
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select btrim(p.image_url)
  from public.movie_poster_images p
  where p.movie_id = ($1).id and btrim(p.image_url) <> ''
  order by coalesce(p.position, 0), btrim(p.image_url) collate "C"
  limit 1
$$;

revoke all on function public.russian_poster_url(public.movies) from public;
grant execute on function public.russian_poster_url(public.movies) to anon, authenticated;

create or replace function public.get_catalog_page_snapshot(
  p_page integer, p_movie_index uuid default null, p_ratings uuid default null
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object('movie_index', r.movie_index, 'ratings', r.ratings, 'reviews', r.reviews)
    || case when r.movie_index = p_movie_index and r.ratings = p_ratings
      then '{"unchanged":true}'::jsonb
      else (
  with total as (
    select count(*) as count from public.movies
  ), page_info as (
    select count, greatest(1, least(coalesce(p_page, 1), (count + 39) / 40)) as page
    from total
  ), page_movies as (
    select id, slug, title, original_title, year, runtime_minutes, director,
           formats, tags_perceived, search_aliases, poster_url,
           release_year, release_month, sort_order,
           kinopoisk_url, imdb_url, letterboxd_url, rottentomatoes_url,
           case when r.movie_index is distinct from p_movie_index then public.russian_poster_url(movie) end as russian_poster_url
    from public.movies movie
    order by release_year desc nulls last, release_month desc nulls last,
             sort_order desc nulls last, title, id
    offset (select (page - 1) * 40 from page_info) limit 40
  )
  select jsonb_build_object('page', p.page, 'total', p.count, 'rating_stats', coalesce((
    select jsonb_agg(jsonb_build_object('movie_id', s.movie_id, 'average_rating', s.average_rating,
      'votes_count', s.votes_count, 'rating_sum', s.rating_sum) order by s.movie_id)
    from public.movie_rating_stats s join page_movies m on m.id = s.movie_id
  ), '[]'::jsonb))
  || case when r.movie_index is distinct from p_movie_index then jsonb_build_object('movies', coalesce((
    select jsonb_agg(to_jsonb(m) || jsonb_build_object(
      'movie_genres', coalesce((
        select jsonb_agg(jsonb_build_object('genres', jsonb_build_object('name', g.name)) order by mg.position)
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
    from page_movies m
  ), '[]'::jsonb)) else '{}'::jsonb end
  from page_info p
  ) end
  from public.catalog_revisions r
$$;

revoke all on function public.get_catalog_page_snapshot(integer, uuid, uuid) from public;
grant execute on function public.get_catalog_page_snapshot(integer, uuid, uuid) to anon, authenticated;

-- Keep the RPC used by previous builds available during release and rollback.
create or replace function public.get_catalog_page(p_page integer)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select public.get_catalog_page_snapshot(p_page) - 'rating_stats'
$$;

revoke all on function public.get_catalog_page(integer) from public;
grant execute on function public.get_catalog_page(integer) to anon, authenticated;
notify pgrst, 'reload schema';
commit;
