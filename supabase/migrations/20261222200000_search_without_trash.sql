-- Bug AB#656: the search found nothing when many matching tasks had been deleted.
--
-- search_tasks() (20261206120000_task_search.sql) returned the best 50 matches, tasks in the trash and
-- tasks deleted from it (US 4.1.6) included, and only then did the app leave those out. With 50 of them on
-- top, nothing was left to show. Now the function leaves them out itself, before the limit. Nothing else changes.
--
-- Needs 20261222090000_task_trash.sql (tasks.hidden). It can run before or after the backend is deployed.
-- Safe to run twice.

create or replace function public.search_tasks(
  p_terms text[],
  p_include_filtered boolean default false,
  p_limit integer default 50
)
returns table (moodle_id text, rank real)
language sql
stable
security invoker
set search_path = public, extensions, pg_catalog
as $$
  with words as (
    -- The backend already sends clean words; this is a second line of defence for direct calls.
    -- Quotes and backslashes are removed, so a word cannot break out of its quotes in the tsquery
    -- and cannot escape anything in the ILIKE pattern.
    select array_agg(w) as list
    from (
      select lower(left(btrim(regexp_replace(x, '[''\\]', '', 'g')), 100)) as w
      from unnest((coalesce(p_terms, '{}'::text[]))[1:8]) as x
    ) cleaned
    where w <> ''
  ),
  q as (
    select
      list,
      -- 'word':* is a prefix match.
      to_tsquery('simple', array_to_string(array(
        select '''' || w || ''':*' from unnest(list) as w
      ), ' & ')) as tsq,
      -- The same words as ILIKE patterns, with % and _ escaped so they match literally.
      array(
        select '%' || replace(replace(w, '%', '\%'), '_', '\_') || '%'
        from unnest(list) as w
      ) as patterns
    from words
    where list is not null
  )
  select
    t.moodle_id,
    (
      ts_rank(t.search_vector, q.tsq)
      + case when coalesce(t.title, '') ilike all (q.patterns) then 1 else 0 end
    )::real as rank
  from public.tasks t
  cross join q
  left join public.courses c
    on c.user_id = t.user_id and c.moodle_course_id = t.moodle_course_id
  where t.user_id = auth.uid()
    and (p_include_filtered or t.is_relevant)
    and not t.hidden
    and t.status is distinct from 'dismissed'
    and not exists (
      select 1
      from unnest(q.patterns) as p
      where not (
        (coalesce(t.title, '') || ' ' || coalesce(t.description, '')) ilike p
        or coalesce(c.name, '') ilike p
      )
    )
  order by rank desc, t.due_date asc nulls last
  limit least(greatest(coalesce(p_limit, 50), 1), 100);
$$;
