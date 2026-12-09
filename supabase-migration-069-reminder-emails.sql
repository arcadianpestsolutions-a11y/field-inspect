-- 069: reminder emails 9 and 11 months after a visit (v220, 9 Dec 2026).
--
-- WHY. Tal, 9 Dec 2026: "general pests and termite inspections should be
-- automatically sent client reminder emails 9 months after service and then
-- again at 11 months after service if not rebooked." There was one email (at
-- 9 months, termite only) with one stamp, and nothing ever sent it. The
-- send-client-message Edge Function (v220) now has a reminder sweep with two
-- emails; this adds what it needs to keep, and the owner's switch.
--
-- 1. organisations.due_reminders_on (boolean, default false): the owner's
--    switch, in the app's Settings > Reminder emails. A live run of the
--    reminder sweep sends nothing for a business while it is false, whoever
--    calls. It starts OFF for every business, Arcadian included.
--    due_reminders_since: when the owner last turned it on (the app writes
--    it). due_reminders_last_run: when the last live run started, written
--    only by the Edge Function, which claims the day with it (a conditional
--    update) so several devices open at once still send once a day.
-- 2. jobs.reminder2_sent_for_due_at: the due date the SECOND email (11
--    months) went for, as reminder_sent_for_due_at (011) is for the first.
--    jobs.reminder_last_sent_at: when the last reminder email went, so the
--    second is never within 21 days of the first. Both written only by the
--    Edge Function, which claims each email by writing its stamp BEFORE it
--    sends, so two runs at once can never send the same email twice.
-- 3. The phones may read the job stamps (Follow-ups shows "2nd reminder
--    sent") but never change them: a trigger keeps all three reminder stamps
--    as they were when a signed-in device writes the row. Phones on v219 or
--    older still send reminder_sent_for_due_at with every job they save, and
--    a phone holding an old blank would otherwise clear it and the same
--    email would go again the next day. v220 no longer sends it at all.
-- 4. sub_my_jobs (060's, word for word) also blanks the two new stamps, as
--    it already blanks the first: they are the business's, not the
--    subcontractor's.
--
-- UNTIL THIS IS APPLIED the v220 app hides nothing and breaks nothing: its
-- Settings switch says the server needs an update and cannot be turned on,
-- and the Edge Function's preview fails and its live run sends nothing.
--
-- Nothing is sent to anyone by this file: no email, no text. Safe to run
-- twice (add column if not exists, create or replace, drop trigger if
-- exists). Grants are explicit: a missing GRANT once read as "permission
-- denied" (42501) for a morning (migration 009).

-- ------------------------------------------------------ 1. the switch ---
alter table public.organisations add column if not exists due_reminders_on boolean not null default false;
alter table public.organisations add column if not exists due_reminders_since bigint;
alter table public.organisations add column if not exists due_reminders_last_run bigint;

comment on column public.organisations.due_reminders_on is
  'v220: email clients 9 and 11 months after a general pest service or termite inspection, unless they have rebooked. '
  'Off until the owner turns it on in Settings. send-client-message refuses a live reminder run while it is false.';
comment on column public.organisations.due_reminders_since is
  'v220: when the owner last turned reminder emails on (epoch ms). Written by the app.';
comment on column public.organisations.due_reminders_last_run is
  'v220: when the last live reminder run started (epoch ms). Written only by send-client-message, which claims each day with it.';

-- The owner reads and saves the switch (the "admin can write their
-- organisation" rule, 042, decides who may). The Edge Function reads it and
-- writes only the day's claim: 033 took every other write on organisations
-- away from it, and this gives back exactly one column.
grant select (due_reminders_on, due_reminders_since, due_reminders_last_run),
      update (due_reminders_on, due_reminders_since)
  on public.organisations to authenticated;
grant select (due_reminders_on, due_reminders_since, due_reminders_last_run),
      update (due_reminders_last_run)
  on public.organisations to service_role;

-- ------------------------------------------------- 2. the job stamps ---
alter table public.jobs add column if not exists reminder2_sent_for_due_at bigint;
alter table public.jobs add column if not exists reminder_last_sent_at bigint;

comment on column public.jobs.reminder2_sent_for_due_at is
  'v220: the next_due_at the second reminder email (11 months) went for. Written only by send-client-message, before it sends.';
comment on column public.jobs.reminder_last_sent_at is
  'v220: when the last reminder email to this job''s client went (epoch ms). Written only by send-client-message.';

grant select (reminder2_sent_for_due_at, reminder_last_sent_at) on public.jobs to authenticated;
grant select (reminder_sent_for_due_at, reminder2_sent_for_due_at, reminder_last_sent_at),
      update (reminder_sent_for_due_at, reminder2_sent_for_due_at, reminder_last_sent_at)
  on public.jobs to service_role;
-- v220 review: what else the reminder sweep reads, granted by name rather
-- than trusted to an older table-level grant: a repeat plan
-- (recurrence_months, 017), whether the client asked not to be emailed on
-- any of their jobs, and the client record's current email (029; 040 already
-- lets the Edge Functions read clients). Read only.
grant select (id, org_id, client_id, address, recurrence_months, comms_opt_out, client_email, client_phone, follow_up)
  on public.jobs to service_role;
grant select (id, org_id, email) on public.clients to service_role;

-- ------------------------------- 3. the server's stamps stay the server's ---
-- Not security definer: it only changes the row being written, and it has to
-- see who is writing (current_user is 'authenticated' for the app and
-- 'service_role' for the Edge Functions; inside a security definer function
-- such as sub_save_job, the request's role is in the JWT claims). The same
-- test as 058's invoices_guard_square.
create or replace function public.jobs_keep_reminder_stamps()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  claims text := nullif(current_setting('request.jwt.claims', true), '');
  caller text;
begin
  caller := coalesce(case when claims is not null then claims::jsonb ->> 'role' end,
                     nullif(current_setting('request.jwt.claim.role', true), ''), '');
  if current_user not in ('authenticated', 'anon') and caller not in ('authenticated', 'anon') then
    return new;
  end if;
  new.reminder_sent_for_due_at := old.reminder_sent_for_due_at;
  new.reminder2_sent_for_due_at := old.reminder2_sent_for_due_at;
  new.reminder_last_sent_at := old.reminder_last_sent_at;
  return new;
end
$fn$;

revoke all on function public.jobs_keep_reminder_stamps() from public, anon, authenticated;

drop trigger if exists jobs_keep_reminder_stamps on public.jobs;
create trigger jobs_keep_reminder_stamps
  before update of reminder_sent_for_due_at, reminder2_sent_for_due_at, reminder_last_sent_at on public.jobs
  for each row execute function public.jobs_keep_reminder_stamps();

-- ------------------------------- 4. a subcontractor never sees the stamps ---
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
      'day_before_sent_for_at', null)) r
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
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'organisations'
     and column_name in ('due_reminders_on', 'due_reminders_since', 'due_reminders_last_run')) = 3    as org_columns,
  (select column_default from information_schema.columns where table_schema = 'public' and table_name = 'organisations'
     and column_name = 'due_reminders_on') = 'false'                                                   as starts_off,
  not exists (select 1 from public.organisations where due_reminders_on)                               as every_business_off,
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'jobs'
     and column_name in ('reminder2_sent_for_due_at', 'reminder_last_sent_at')) = 2                     as job_columns,
  has_column_privilege('authenticated', 'public.organisations', 'due_reminders_on', 'UPDATE')          as owners_can_save,
  has_column_privilege('service_role', 'public.organisations', 'due_reminders_last_run', 'UPDATE')     as function_can_claim_day,
  not has_column_privilege('service_role', 'public.organisations', 'due_reminders_on', 'UPDATE')       as function_cannot_switch_on,
  has_column_privilege('service_role', 'public.jobs', 'reminder2_sent_for_due_at', 'UPDATE')           as function_can_stamp,
  has_column_privilege('authenticated', 'public.jobs', 'reminder2_sent_for_due_at', 'SELECT')          as phones_can_read,
  has_column_privilege('service_role', 'public.jobs', 'recurrence_months', 'SELECT')
    and has_column_privilege('service_role', 'public.jobs', 'comms_opt_out', 'SELECT')                 as function_reads_plans_and_opt_outs,
  has_column_privilege('service_role', 'public.clients', 'email', 'SELECT')                            as function_reads_client_emails,
  exists (select 1 from pg_trigger where tgname = 'jobs_keep_reminder_stamps' and not tgisinternal)    as stamps_guarded,
  pg_get_functiondef('public.sub_my_jobs()'::regprocedure) like '%''reminder2_sent_for_due_at'', null%' as subs_blanked;
