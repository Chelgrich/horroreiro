-- Install before deploying the client that uses the combined discussion read.
begin;

create or replace function public.get_movie_discussion(p_movie_id uuid, p_section text default 'all')
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with reviews as materialized (
    select id, movie_id, user_id, review_text, contains_spoilers, contains_profanity, created_at, updated_at
    from public.movie_reviews
    where movie_id = p_movie_id and p_section in ('all', 'reviews')
    order by updated_at desc, id
    limit 1000
  ), comments as materialized (
    select id, movie_id, user_id, parent_comment_id, reply_to_comment_id, root_review_id, depth,
           comment_text, contains_spoilers, contains_profanity, is_deleted, deleted_at, created_at, updated_at
    from public.movie_comments
    where movie_id = p_movie_id and p_section in ('all', 'comments')
    order by created_at, id
    limit 1000
  ), author_ids as (
    select user_id from reviews
    union
    select user_id from comments
  )
  select jsonb_build_object(
    'reviews', coalesce((
      select jsonb_agg(to_jsonb(r) || to_jsonb(likes) order by r.updated_at desc, r.id)
      from reviews r
      cross join lateral (
        select count(*) as likes_count, coalesce(bool_or(user_id = (select auth.uid())), false) as is_liked_by_current_user
        from public.movie_review_likes where review_id = r.id
      ) likes
    ), '[]'::jsonb),
    'comments', coalesce((
      select jsonb_agg(to_jsonb(c) || to_jsonb(likes) order by c.created_at, c.id)
      from comments c
      cross join lateral (
        select count(*) as likes_count, coalesce(bool_or(user_id = (select auth.uid())), false) as is_liked_by_current_user
        from public.movie_comment_likes where comment_id = c.id
      ) likes
    ), '[]'::jsonb),
    'profiles', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'display_name', p.display_name,
        'default_display_name', p.default_display_name, 'avatar_url', p.avatar_url) order by p.id)
      from author_ids a join public.profiles p on p.id = a.user_id
    ), '[]'::jsonb),
    'ratings', coalesce((
      select jsonb_agg(jsonb_build_object('movie_id', r.movie_id, 'user_id', r.user_id, 'rating', r.rating) order by r.user_id)
      from public.movie_ratings r
      where r.movie_id = p_movie_id and r.user_id in (select user_id from reviews)
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.get_movie_discussion(uuid, text) from public;
grant execute on function public.get_movie_discussion(uuid, text) to anon, authenticated;
notify pgrst, 'reload schema';

commit;
