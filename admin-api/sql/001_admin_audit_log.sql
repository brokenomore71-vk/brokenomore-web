-- Audit log for the admin dashboard (ANALYTICS_LOG_PIPELINE.md, Step 9 part 2).
-- Run once in the Supabase project that admin-api uses (SUPABASE_URL = prod): Dashboard -> SQL Editor -> Run.
-- Safe to re-run.
--
-- Every time an admin opens a user in the User Activity Explorer (or lists the most active users),
-- admin-api writes one row here before it returns any data. Only admin-api (service role) can read or
-- write it: RLS is on with no policies, and the app's anon / authenticated roles have no grants.
-- Rows are append-only: UPDATE and DELETE are refused by a trigger. To remove rows on purpose
-- (e.g. a retention policy), a database owner drops the trigger first.

create table if not exists public.admin_audit_log (
  id             bigint generated always as identity primary key,
  at             timestamptz not null default now(),
  admin_id       uuid        not null,
  admin_email    text,
  action         text        not null,  -- 'analytics_user_view' | 'analytics_user_list'
  target_user_id uuid,                  -- the user whose activity was viewed (null for list views)
  env            text,                  -- 'prod' | 'staging' (analytics dataset that was read)
  details        jsonb       not null default '{}'::jsonb
);

create index if not exists admin_audit_log_at_idx on public.admin_audit_log (at desc);
create index if not exists admin_audit_log_target_idx on public.admin_audit_log (target_user_id, at desc);

alter table public.admin_audit_log enable row level security;
revoke all on public.admin_audit_log from anon, authenticated;

create or replace function public.admin_audit_log_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception 'admin_audit_log is append-only';
end;
$$;

drop trigger if exists admin_audit_log_append_only on public.admin_audit_log;
create trigger admin_audit_log_append_only
  before update or delete on public.admin_audit_log
  for each row execute function public.admin_audit_log_append_only();
