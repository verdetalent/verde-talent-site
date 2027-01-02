-- Failed bank payments. Jobs and credit packs go live the moment checkout finishes, card or bank
-- (Adam, 2027-01-02). A bank payment can still fail days later; this records it so the employer
-- gets 2 days to pay again before the job comes down.
--
--   * payment_failures                          - one row per failed checkout (service role only)
--   * job_postings.payment_failed_at            - set while a job's payment is failed; cleared when repaid
--   * job_postings.credit_purchase_id           - which pack a credit-paid job came from
--   * employer_credit_purchases.payment_failed_at - set while a pack's payment is failed (credits paused)
--
-- Nothing scheduled is needed: the 2-day limit is the job's own expires_at, which the site already obeys.
-- Re-running this file is safe.

create table if not exists public.payment_failures (
  id                  uuid primary key default gen_random_uuid(),
  token               uuid not null default gen_random_uuid(),
  created_at          timestamptz not null default now(),
  stripe_session_id   text not null unique,
  kind                text not null check (kind in ('posting', 'featured', 'pack')),
  job_posting_id      uuid references public.job_postings(id) on delete set null,
  purchase_id         uuid references public.employer_credit_purchases(id) on delete set null,
  amount_cents        integer not null check (amount_cents > 0),
  label               text not null,
  employer_email      text,
  grace_until         timestamptz not null,
  snapshot            jsonb not null default '[]'::jsonb,
  notified_at         timestamptz,
  retry_session_id    text,
  resolved_at         timestamptz,
  resolved_session_id text
);
alter table public.payment_failures enable row level security;
revoke all on public.payment_failures from anon, authenticated;
grant all on public.payment_failures to service_role;

alter table public.job_postings add column if not exists payment_failed_at timestamptz;
alter table public.job_postings add column if not exists credit_purchase_id uuid
  references public.employer_credit_purchases(id) on delete set null;
alter table public.employer_credit_purchases add column if not exists payment_failed_at timestamptz;

-- Should come back as one row: payment_failures | 3 | true
select 'payment_failures' as table_ready,
       (select count(*) from information_schema.columns where table_schema = 'public'
         and ((table_name = 'job_postings' and column_name in ('payment_failed_at', 'credit_purchase_id'))
           or (table_name = 'employer_credit_purchases' and column_name = 'payment_failed_at'))) as new_columns,
       not has_table_privilege('anon', 'public.payment_failures', 'select') as private;
