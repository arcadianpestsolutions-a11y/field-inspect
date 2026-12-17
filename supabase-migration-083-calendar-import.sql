-- 083: where an imported job came from (v242 calendar import, 18 Dec 2026).
--
-- WHY. Tal's list item 1.11: "Import bookings from Google Calendar (for
-- businesses switching over)". The owner picks a calendar file (.ics, or the
-- .zip Google Calendar's Export gives) on their own phone or computer; Scope
-- reads it there, shows every booking it found, and brings in the ones the
-- owner chooses as ordinary jobs (calendar-import.js, calendar-import-ui.js).
-- Two things need to outlive the device that did the import:
--   * the same file chosen again (on any device) must bring nobody in twice,
--     so each job keeps which booking it came from; and
--   * "Undo this import" (on any device) must remove that import's jobs and
--     nothing else, so each job keeps which import made it.
-- No existing jobs column holds either: notes are the office's own text, and
-- follow_up is the chase on a due property. So, two new columns, the same
-- pair the contact import added to clients in 061.
--
-- WHAT THIS ADDS. Two columns on public.jobs, both empty for every job made
-- any other way:
--   import_batch text: the import that made the job, cal-YYYYMMDD-HHMM-xxxx
--     (at most 60 characters). Undo removes that import's jobs nobody has
--     touched since (status still new, no report, photos or invoice, no save
--     after the import's own).
--   import_ref text: the booking it came from, "cal:" and a fingerprint of the
--     calendar event's UID, and for one visit of a repeating booking the time
--     that visit was first set for (at most 140 characters). Never the
--     client's name, address or anything else from the calendar.
-- The app sends them only for an imported job (sync.js localJobToRemote), so
-- every other job is pushed exactly as before.
--
-- NOTHING IS SENT TO ANYONE. Nothing on the server reads these columns: no
-- Edge Function, trigger or database function. An imported job is a job like
-- any other once saved; the import itself asks for no confirmation, alert or
-- reminder.
--
-- GRANTS. A new column of an existing table takes the table's grants; said
-- again by column so a missing grant can never pass for an RLS fault (009).
-- The business's own logins read and write them under the job's own row rules
-- (one business never sees another's). Nothing is revoked from public.jobs:
-- its grants are the app's and are left exactly as they are (080 did the
-- same). service_role gets nothing new: no Edge Function reads them.
-- sub_my_jobs (080) is not changed: a subcontractor's copy of an imported job
-- carries the two labels, which say nothing about the client; sub_save_job
-- (048) names its columns and never writes them.
--
-- Additive only, safe to run twice. No existing row changes.

alter table public.jobs add column if not exists import_batch text;
alter table public.jobs add column if not exists import_ref text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'jobs_import_label_sane') then
    alter table public.jobs
      add constraint jobs_import_label_sane
      check ((import_batch is null or char_length(import_batch) <= 60)
         and (import_ref is null or char_length(import_ref) <= 140));
  end if;
end $$;

create index if not exists jobs_import_batch_idx
  on public.jobs(org_id, import_batch) where import_batch is not null;

comment on column public.jobs.import_batch is
  'v242 (083): the calendar import that made this job (cal-YYYYMMDD-HHMM-xxxx), for "Undo this import". Null = not imported. '
  'Nothing on the server reads it.';
comment on column public.jobs.import_ref is
  'v242 (083): the calendar booking it came from (cal:<fingerprint of the event UID>[:<first time of that visit>]), so the '
  'same file imported again adds nothing twice; then #<a code of the job as it came in>, so Undo can tell a job someone changed. '
  'Nothing on the server reads it.';

grant select (import_batch, import_ref),
      insert (import_batch, import_ref),
      update (import_batch, import_ref)
  on public.jobs to authenticated;

-- --------------------------------------------------------------- check ---
select
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'jobs'
     and column_name in ('import_batch', 'import_ref') and data_type = 'text') = 2          as import_columns,
  exists (select 1 from pg_constraint where conname = 'jobs_import_label_sane')               as import_check,
  exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'jobs_import_batch_idx') as import_index,
  has_column_privilege('authenticated', 'public.jobs', 'import_batch', 'INSERT')              as phones_can_save_batch,
  has_column_privilege('authenticated', 'public.jobs', 'import_ref', 'UPDATE')                as phones_can_save_ref,
  has_column_privilege('authenticated', 'public.jobs', 'import_ref', 'SELECT')                as phones_can_read,
  has_table_privilege('anon', 'public.jobs', 'SELECT')                                        as anon_can_read_jobs,
  (select relrowsecurity from pg_class where oid = 'public.jobs'::regclass)                   as jobs_rls_on,
  (select count(*) from public.jobs where import_batch is not null)                           as imported_now;
