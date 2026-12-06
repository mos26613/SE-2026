-- US 4.3.1 (AB#27): free-text task search, GET /api/tasks/search?q=...
--
-- How a search works:
--   * The backend (app/search.py) splits the student's text into words: letters and digits only,
--     lower case, niqqud removed, at most 8 words. Every other character is dropped there.
--   * search_tasks(p_terms) keeps a task when EVERY word appears somewhere in its title, its
--     description or its course name, also in the middle of a word. That is the "partial match"
--     of the story: "בחינה" finds "הבחינה", "alg" finds "Algorithms".
--   * The results are ranked with full-text search: ts_rank over search_vector, where the title
--     weighs more than the description, plus 1 when every word is in the title. Ties go to the
--     sooner deadline.
--
-- Hebrew: Postgres has no Hebrew dictionary, so search_vector uses the 'simple' configuration
-- (lower case, no stemming, no stop words). Hebrew prefix letters (ה, ו, ב, ל, מ, ש, כ) stick to the
-- word, so a word-prefix search alone would miss "הבחינה" for "בחינה"; the ILIKE substring match
-- (pg_trgm) is what finds it.
--
-- Indexes: one student has at most a few hundred tasks, so Postgres usually reads them through
-- idx_tasks_user_due (user_id first) and checks each row. The GIN indexes below are for when that
-- number grows: the trigram index answers ILIKE '%word%' on the same expression the function uses.
--
-- Security: the function runs as the caller (security invoker), so the RLS policy on tasks
-- ("Users can manage their own tasks") applies, and it also filters on auth.uid() itself.
-- Only signed-in users may call it. It reads and changes nothing else.
--
-- Run this BEFORE deploying the backend of US 4.3.1: without it GET /api/tasks/search answers 502
-- (the rest of the API is not affected). Safe to run twice.

create extension if not exists pg_trgm with schema extensions;

alter table public.tasks
  add column if not exists search_vector tsvector
    generated always as (
      setweight(to_tsvector('simple', coalesce(title, '')), 'A')
      || setweight(to_tsvector('simple', coalesce(description, '')), 'B')
    ) stored;

comment on column public.tasks.search_vector is
  'Title (weight A) and description (weight B) for ranking free-text search results (US 4.3.1). Kept up to date by Postgres.';

create index if not exists idx_tasks_search_vector on public.tasks using gin (search_vector);

create index if not exists idx_tasks_search_trgm on public.tasks
  using gin ((coalesce(title, '') || ' ' || coalesce(description, '')) extensions.gin_trgm_ops);

create index if not exists idx_courses_name_trgm on public.courses
  using gin (name extensions.gin_trgm_ops);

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

comment on function public.search_tasks(text[], boolean, integer) is
  'Free-text task search for the signed-in student (US 4.3.1): tasks whose title, description or course name contain every word, best match first.';

revoke all on function public.search_tasks(text[], boolean, integer) from public, anon;
grant execute on function public.search_tasks(text[], boolean, integer) to authenticated;
