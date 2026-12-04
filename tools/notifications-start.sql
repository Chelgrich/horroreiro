-- Install after catalog-page.sql and before deploying the notifications client.
begin;

create or replace function public.get_notification_items(p_event_ids uuid[])
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with delivered as materialized (
    select e.id, e.type, e.actor_id, e.movie_id, e.entity_type, e.entity_id, e.payload,
           e.created_at as event_created_at, d.created_at, d.read_at
    from public.notification_deliveries d
    join public.notification_events e on e.id = d.event_id
    where d.recipient_id = (select auth.uid())
      and d.event_id = any (p_event_ids[1:80])
  ), digest_movies as (
    select case when btrim(digest.id) ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
                then btrim(digest.id)::uuid end as id
    from delivered e
    cross join lateral jsonb_array_elements_text(
      case when e.type = 'new_movies_digest' and jsonb_typeof(e.payload->'movie_ids') = 'array'
           then e.payload->'movie_ids' else '[]'::jsonb end
    ) digest(id)
  ), movie_ids as (
    select id, bool_or(has_poster) as has_poster
    from (
      select movie_id as id, false as has_poster from delivered
      union all
      select id, true from digest_movies
    ) ids
    where id is not null
    group by id
  )
  select jsonb_build_object(
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'event_id', id, 'read_at', read_at, 'created_at', created_at,
        'notification_events', jsonb_build_object('id', id, 'type', type, 'created_at', event_created_at,
          'actor_id', actor_id, 'movie_id', movie_id, 'entity_type', entity_type,
          'entity_id', entity_id, 'payload', payload)
      ) order by coalesce(event_created_at, created_at) desc, id)
      from delivered
    ), '[]'::jsonb),
    'movies', coalesce((
      select jsonb_agg(jsonb_build_object('id', m.id, 'slug', m.slug, 'title', m.title, 'year', m.year)
        || case when ids.has_poster then jsonb_build_object(
          'original_title', m.original_title, 'poster_url', m.poster_url, 'russian_poster_url', public.russian_poster_url(m)
        ) else '{}'::jsonb end)
      from movie_ids ids join public.movies m on m.id = ids.id
    ), '[]'::jsonb),
    'reviews', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'contains_spoilers', r.contains_spoilers,
        'contains_profanity', r.contains_profanity, 'review_text',
        case when not (coalesce(r.contains_spoilers, false) or coalesce(r.contains_profanity, false))
             then left(btrim(regexp_replace(r.review_text, '[[:space:]]+', ' ', 'g')), 320) end))
      from public.movie_reviews r
      where r.id in (select e.entity_id from delivered e where e.type in ('review_liked', 'followed_review'))
    ), '[]'::jsonb),
    'comments', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'contains_spoilers', c.contains_spoilers,
        'contains_profanity', c.contains_profanity, 'is_deleted', c.is_deleted, 'comment_text',
        case when not (coalesce(c.contains_spoilers, false) or coalesce(c.contains_profanity, false) or coalesce(c.is_deleted, false))
             then left(btrim(regexp_replace(c.comment_text, '[[:space:]]+', ' ', 'g')), 320) end))
      from public.movie_comments c
      where c.id in (select e.entity_id from delivered e where e.type in ('comment_liked', 'comment_reply', 'review_comment'))
    ), '[]'::jsonb)
  )
$$;

revoke all on function public.get_notification_items(uuid[]) from public, anon;
grant execute on function public.get_notification_items(uuid[]) to authenticated;

create or replace function public.get_notifications_start()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with recent as materialized (
    select d.event_id, d.read_at, d.created_at, e.type, e.created_at as event_created_at
    from public.notification_deliveries d
    join public.notification_events e on e.id = d.event_id
    where d.recipient_id = (select auth.uid())
    order by d.created_at desc, d.event_id
    limit 80
  ), first_page as (
    select * from recent
    order by coalesce(event_created_at, created_at) desc, event_id
    limit 24
  )
  select jsonb_build_object(
    'index', coalesce((
      select jsonb_agg(jsonb_build_object(
        'event_id', event_id, 'read_at', read_at, 'created_at', created_at,
        'notification_events', jsonb_build_object('type', type, 'created_at', event_created_at)
      ) order by coalesce(event_created_at, created_at) desc, event_id)
      from recent
    ), '[]'::jsonb)
  ) || public.get_notification_items(array(select event_id from first_page))
$$;

revoke all on function public.get_notifications_start() from public, anon;
grant execute on function public.get_notifications_start() to authenticated;
notify pgrst, 'reload schema';
commit;
