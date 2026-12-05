-- "Being built near you" in job alert emails (job-alerts-weekly).
-- The right-hand column lists up to 3 big projects within 100 miles that are finishing,
-- just broke ground, or past halfway. It shows once per monthly EIA edition: this column
-- remembers the edition a person last saw it for (e.g. 'October 2026'), so daily
-- subscribers don't get the same farms every day.
alter table public.candidates add column if not exists last_projects_edition text;
