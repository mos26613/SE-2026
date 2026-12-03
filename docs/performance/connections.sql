-- Database connections during a load test (User Story 1.2.4, AB#221).
-- Run in the Supabase SQL editor while backend/loadtests/peak_load.py is running.

-- 1. Connections by application and state. PostgREST shows up as "postgrest", the pooler as "Supavisor".
select coalesce(nullif(application_name, ''), '(none)') as application,
       state,
       count(*) as connections
from pg_stat_activity
where datname = current_database()
group by 1, 2
order by 3 desc;

-- 2. How close we are to the limit. used must stay well below max_connections.
select count(*) as used,
       current_setting('max_connections')::int as max_connections,
       round(100.0 * count(*) / current_setting('max_connections')::int, 1) as percent_used
from pg_stat_activity;

-- 3. Queries waiting for a lock (should be empty or very short-lived).
select pid, wait_event_type, wait_event, now() - query_start as waiting_for, left(query, 80) as query
from pg_stat_activity
where wait_event_type = 'Lock';
