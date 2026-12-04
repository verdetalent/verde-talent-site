-- Pro Projects page.
--
--   intel_dataset gains a 'projects' part: every planned solar, wind, storage and geothermal
--   project with owner, online date, slips and construction stage, built nightly by
--   export_project_map_to_verde_talent.py and pushed by push_intel_to_supabase.py. It sits
--   behind the existing "subscribers read" policy like the rest of the dataset; the public
--   project map only ever shows totals and the 3 biggest projects per state.
--
-- Run after 001-019. Safe to re-run.

alter table public.intel_dataset drop constraint if exists intel_dataset_part_check;
alter table public.intel_dataset add constraint intel_dataset_part_check
  check (part in ('core', 'states', 'metros', 'monthly', 'projects'));
