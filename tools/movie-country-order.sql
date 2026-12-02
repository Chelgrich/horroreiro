-- Apply once before deploying the client that orders embedded country rows.
begin;
set local lock_timeout = '5s';

alter table public.movie_countries add column position integer;

-- Historical input order was never recorded. Preserve the alphabetical detail view.
with ranked as (
  select mc.movie_id, mc.country_id,
         (row_number() over (partition by mc.movie_id order by c.name, mc.country_id) - 1)::integer as position
  from public.movie_countries mc
  join public.countries c on c.id = mc.country_id
)
update public.movie_countries mc
set position = ranked.position
from ranked
where mc.movie_id = ranked.movie_id and mc.country_id = ranked.country_id;

-- Keep both deployed functions' permissions, guards, and unrelated behavior.
do $migration$
declare
  save_def text := pg_get_functiondef('public.horroreiro_save_movie(uuid,jsonb,jsonb,boolean)'::regprocedure);
  read_def text := pg_get_functiondef('public.get_movie_page_payload(uuid,text,boolean)'::regprocedure);
  old_insert text := $old$insert into public.movie_countries(movie_id,country_id)
      select distinct p_movie_id,c.id from jsonb_array_elements_text(p_relations->'countries') j(value) join public.countries c on c.name=btrim(j.value);$old$;
  new_insert text := $new$insert into public.movie_countries(movie_id,country_id,position)
      select p_movie_id, c.id, min(j.ordinality)::integer - 1
      from jsonb_array_elements_text(p_relations->'countries') with ordinality j(value,ordinality)
      join public.countries c on c.name = btrim(j.value)
      group by c.id;$new$;
  old_order text := 'order by countries.name';
  new_order text := 'order by movie_countries.position nulls last, movie_countries.country_id';
begin
  old_insert := replace(old_insert, chr(13), '');
  if strpos(save_def, old_insert) = 0 or strpos(read_def, old_order) = 0 then
    raise exception 'Movie country migration requires the expected function definitions';
  end if;

  execute replace(save_def, old_insert, new_insert);
  execute replace(read_def, old_order, new_order);
end;
$migration$;

notify pgrst, 'reload schema';
commit;
