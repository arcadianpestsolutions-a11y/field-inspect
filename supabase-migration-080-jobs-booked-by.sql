-- 080: who booked a job, kept by the server (v237 review R2-1, 17 Dec 2026).
--
-- WHY. "What's new" (whats-new.js, v237, Tal's list item 1.10) tells the
-- owner "Job booked: Pat Bill, Tue 9am (by Alex)" and tells a technician
-- about a job someone else booked for them. It worked out who booked a job
-- from jobs.created_by, but the app sends created_by with EVERY save of a
-- job (sync.js localJobToRemote), so it is whoever saved the job last, not
-- who booked it. A job Tal booked and Alex then started read as "booked by
-- Alex"; a job Alex booked and Tal then moved was never shown at all.
--
-- WHAT THIS ADDS. One column, written only by the server:
--   public.jobs.booked_by uuid: the login that made the row. Set when the
--     row is first written (auth.uid(); empty for the server's own writes,
--     which have no login) and never changed after that, whatever a later
--     save sends.
-- created_by is left exactly as it is: a subcontractor's "theirs to
-- correct" (sub_save_job, 048) and everything else that reads it behave as
-- before. Jobs made before this is applied have no booked_by; the app
-- treats them as "not known" and announces nothing for them.
--
-- A SUBCONTRACTOR SEES NOTHING NEW. sub_my_jobs (069) hands a subcontractor
-- every column of their own jobs with some blanked. It is made again here,
-- word for word as 069 left it, with booked_by blanked too.
--
-- GRANTS. A new column of an existing table takes the table's grants: the
-- business's own logins read it with the job, under the job's own row rules
-- (one business never sees another's). The trigger below means a value sent
-- by the app is never kept. Nothing is revoked from public.jobs: the table's
-- grants are the app's and are left exactly as they are. The Edge Functions
-- name their job columns and none of them reads this one.
--
-- Nothing is sent to anyone. No existing row changes. Additive only, safe
-- to run twice.

alter table public.jobs add column if not exists booked_by uuid;

comment on column public.jobs.booked_by is
  'v237 (080): the login that first wrote this job (auth.uid() at insert; empty for server writes). Set and kept by '
  'jobs_keep_booked_by; never changed by a later save. Read by the app''s What''s new (whats-new.js) to say who booked a job.';

-- ------------------------------------------ set once, by the server ---
create or replace function public.jobs_keep_booked_by()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
begin
  if tg_op = 'INSERT' then
    new.booked_by := auth.uid();
  else
    new.booked_by := old.booked_by;
  end if;
  return new;
end
$fn$;

revoke all on function public.jobs_keep_booked_by() from public, anon, authenticated, service_role;

drop trigger if exists jobs_keep_booked_by_new on public.jobs;
create trigger jobs_keep_booked_by_new
  before insert on public.jobs
  for each row execute function public.jobs_keep_booked_by();

drop trigger if exists jobs_keep_booked_by on public.jobs;
create trigger jobs_keep_booked_by
  before update of booked_by on public.jobs
  for each row execute function public.jobs_keep_booked_by();

-- ------------------------ a subcontractor never sees who booked it ---
create or replace function public.sub_my_jobs()
returns setof public.jobs
language sql
stable
security definer
set search_path = public
as $$
  select r.*
  from public.jobs j
  join public.subcontractors s on s.org_id = j.org_id
  cross join lateral jsonb_populate_record(null::public.jobs,
    to_jsonb(j) || jsonb_build_object(
      'client_email', '',
      'extra_emails', '[]'::jsonb,
      'client_id', null,
      'follow_up', null,
      'comms_opt_out', false,
      'recurring_from_id', null,
      'reminder_sent_for_due_at', null,
      'reminder2_sent_for_due_at', null,
      'reminder_last_sent_at', null,
      'confirmation_sent_for_at', null,
      'day_before_sent_for_at', null,
      'booked_by', null)) r
  where s.user_id = auth.uid()
    and s.status = 'active'
    and s.email <> ''
    and lower(j.assigned_to) = lower(s.email)
    and lower(s.email) = lower(coalesce(auth.jwt() ->> 'email', ''));
$$;

revoke execute on function public.sub_my_jobs() from public, anon;
grant execute on function public.sub_my_jobs() to authenticated;

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'jobs' and column_name = 'booked_by' and data_type = 'uuid')       as booked_by_column,
  (select count(*) from pg_trigger where tgrelid = 'public.jobs'::regclass
     and tgname in ('jobs_keep_booked_by', 'jobs_keep_booked_by_new') and not tgisinternal)    as booked_by_guards,
  has_column_privilege('authenticated', 'public.jobs', 'booked_by', 'SELECT')                  as phones_can_read,
  not has_function_privilege('authenticated', 'public.jobs_keep_booked_by()', 'EXECUTE')       as guard_not_callable,
  pg_get_functiondef('public.sub_my_jobs()'::regprocedure) like '%''booked_by'', null%'         as subs_blanked,
  pg_get_functiondef('public.sub_my_jobs()'::regprocedure) like '%''day_before_sent_for_at'', null%' as subs_still_blanked_as_before,
  has_table_privilege('anon', 'public.jobs', 'SELECT')                                          as anon_can_read_jobs,
  (select count(*) from public.jobs where booked_by is not null)                                as booked_now;
