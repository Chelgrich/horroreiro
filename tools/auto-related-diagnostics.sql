-- Apply before deploying the diagnostics handler that calls this RPC.
begin;

create function public.get_auto_related_diagnostics()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with related_counts as (
    select movie_id, count(*) as related_count
    from public.movie_related
    group by movie_id
  ), movie_counts as materialized (
    select m.id, m.slug, m.title, m.original_title, m.year, coalesce(r.related_count, 0) as related_count
    from public.movies m
    left join related_counts r on r.movie_id = m.id
  ), state_counts as (
    select count(*) filter (where recommendations_last_synced_at is not null
                             or recommendations_last_success_at is not null) as synced,
           count(recommendations_last_success_at) as successful,
           count(*) filter (where recommendations_last_error <> '') as failed
    from public.movie_recommendation_sync_state
  ), weak_pairs as materialized (
    select movie_id, related_movie_id, score, position, confidence,
           case confidence when 'fallback' then 0 when 'low' then 1 when 'normal' then 2
                           when 'strong' then 3 when 'manual' then 4 else 99 end as confidence_order
    from public.movie_related
    order by confidence_order, score, position, movie_id, related_movie_id
    limit 24
  ), pairs_to_review as (
    select movie_id, related_movie_id from weak_pairs
    union
    select movie_id, related_movie_id from public.movie_recommendation_overrides where action = 'hide'
  ), evidence_directions as materialized (
    select source_movie_id, target_movie_id, count(*) as providers
    from public.movie_recommendation_evidence
    group by source_movie_id, target_movie_id
  ), selected_evidence as (
    select e.source_movie_id, e.target_movie_id, e.provider, e.provider_rank
    from public.movie_recommendation_evidence e
    join (
      select movie_id as source, related_movie_id as target from pairs_to_review
      union
      select related_movie_id, movie_id from pairs_to_review
    ) p on e.source_movie_id = p.source and e.target_movie_id = p.target
  ), review_movie_ids as (
    select id from movie_counts where related_count < 4
    union
    select movie_id from public.movie_recommendation_sync_state where recommendations_last_error <> ''
  ), review_sync_states as (
    select s.movie_id, s.recommendations_last_synced_at, s.recommendations_last_success_at,
           s.recommendations_last_error, s.tmdb_last_error, s.tmdb_last_status_code,
           s.tmdb_external_count, s.tmdb_matched_count, s.tmdb_last_success_at,
           s.trakt_last_error, s.trakt_last_status_code, s.trakt_external_count,
           s.trakt_matched_count, s.trakt_last_success_at
    from public.movie_recommendation_sync_state s join review_movie_ids r on r.id = s.movie_id
  )
  select jsonb_build_object(
    'movieRows', coalesce((
      select jsonb_agg(to_jsonb(m) order by title, id)
      from movie_counts m
      where id in (
        select id from review_movie_ids
        union select movie_id from pairs_to_review
        union select related_movie_id from pairs_to_review
      )
    ), '[]'::jsonb),
    'syncStateRows', coalesce((select jsonb_agg(s) from review_sync_states s), '[]'::jsonb),
    'overrideRows', coalesce((
      select jsonb_agg(jsonb_build_object('movie_id', movie_id, 'related_movie_id', related_movie_id, 'action', action)
                       order by movie_id, related_movie_id)
      from public.movie_recommendation_overrides
    ), '[]'::jsonb),
    'weakPairs', coalesce((
      select jsonb_agg(to_jsonb(p) - 'confidence_order' order by confidence_order, score, position, movie_id, related_movie_id)
      from weak_pairs p
    ), '[]'::jsonb),
    'evidenceRowsForReview', coalesce((select jsonb_agg(e) from selected_evidence e), '[]'::jsonb),
    'summary', jsonb_build_object(
      'movies', (select count(*) from movie_counts),
      'relatedRows', (select count(*) from public.movie_related),
      'moviesSynced', state_counts.synced,
      'moviesSyncedSuccessfully', state_counts.successful,
      'failedSyncStates', state_counts.failed,
      'evidenceRows', (select coalesce(sum(providers), 0) from evidence_directions),
      'bothProvidersDirectedPairs', (select count(*) from evidence_directions where providers >= 2),
      'reciprocalPairs', (
        select count(*) from evidence_directions d
        join evidence_directions r on d.source_movie_id = r.target_movie_id and d.target_movie_id = r.source_movie_id
        where d.source_movie_id < d.target_movie_id
      ),
      'recommendationOverrides', (select count(*) from public.movie_recommendation_overrides),
      'recommendationOverridesByAction', coalesce((
        select jsonb_object_agg(action, amount)
        from (select action, count(*) as amount from public.movie_recommendation_overrides group by action) a
      ), '{}'::jsonb),
      'relatedConfidenceCounts', coalesce((
        select jsonb_object_agg(confidence, amount)
        from (select confidence, count(*) as amount from public.movie_related group by confidence) c
      ), '{}'::jsonb),
      'relatedDistribution', (
        select jsonb_build_object(
          'zero', count(*) filter (where related_count = 0),
          'oneToThree', count(*) filter (where related_count between 1 and 3),
          'fourPlus', count(*) filter (where related_count >= 4)
        )
        from movie_counts
      )
    )
  )
  from state_counts
$$;

revoke all on function public.get_auto_related_diagnostics() from public, anon, authenticated;
grant execute on function public.get_auto_related_diagnostics() to service_role;
notify pgrst, 'reload schema';
commit;
