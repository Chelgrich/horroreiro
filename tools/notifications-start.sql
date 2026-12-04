-- Install before deploying the notifications pagination client.
begin;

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
    ), '[]'::jsonb),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'event_id', p.event_id, 'read_at', p.read_at, 'created_at', p.created_at,
        'notification_events', jsonb_build_object('id', e.id, 'type', e.type, 'created_at', e.created_at,
          'actor_id', e.actor_id, 'movie_id', e.movie_id, 'entity_type', e.entity_type,
          'entity_id', e.entity_id, 'payload', e.payload)
      ) order by coalesce(p.event_created_at, p.created_at) desc, p.event_id)
      from first_page p join public.notification_events e on e.id = p.event_id
    ), '[]'::jsonb)
  )
$$;

revoke all on function public.get_notifications_start() from public, anon;
grant execute on function public.get_notifications_start() to authenticated;
notify pgrst, 'reload schema';
commit;
