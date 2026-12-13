-- Switch stories on /switch/oil-and-gas.html and /switch/military.html.
-- "Share your story" on those pages opens the found-a-job form with two extras:
--   * story_background - which page sent them ('military' or 'oil_gas'), so an approved story
--     appears on the right page.
--   * previous_role    - optional "What did you do before?", shown as "Before -> Now" on the card.
-- Nothing changes about approval: a story appears only after the admin approves it on
-- /job-reports.html, only if it has a quote and sharing wasn't "keep it private".
-- Re-running this file is safe.
alter table public.candidate_job_reports
  add column if not exists story_background text check (story_background in ('military', 'oil_gas'));
alter table public.candidate_job_reports
  add column if not exists previous_role text check (length(previous_role) <= 200);

-- Candidates may fill these in when they send their own report (column grants add to 013's).
grant insert (story_background, previous_role) on public.candidate_job_reports to authenticated;
