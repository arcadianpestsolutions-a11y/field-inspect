-- 068: a technician deletes their own photos until the report is signed (v219, 9 Dec 2026).
--
-- WHY. Tal, 9 Dec 2026: "The technician should be able to delete a photo
-- unless he has submitted his report." Until now only the owner could
-- delete a photo (016's "admin can delete captures", made org-wide as the
-- live rule "org admin can delete captures": org_id = my_org_id() and
-- is_admin()). A technician who took a wrong photo had to ring the office.
--
-- THE RULE (the app's photoDeleteRule in app.js is the same rule):
--   * the owner (admin): any photo of their business, any time, as now;
--   * a technician: photos on a job they may edit (owns_job: assigned to
--     them, or to nobody) while that job's report is NOT signed
--     (reports.finalized_at is null, or there is no report yet);
--   * a subcontractor: photos on their own jobs (048's sub_can_touch_job)
--     until they sign and submit the report.
-- "Submitted" is signed: reports.finalized_at. A report is one row per job
-- (reports.job_id is the primary key and references jobs.id).
--
-- 1. public.job_report_signed(job_id): whether that job's report is
--    signed. SECURITY DEFINER, so a policy can ask it whatever the reports
--    table's own rules let the caller read (066 hides some of a
--    subcontractor's report from them).
-- 2. public.tech_may_delete_photos(job_id): a job of the caller's business
--    that owns_job() says is theirs, whose report is not signed.
-- 3. captures DELETE: "org admin can delete captures" (and 016's old name)
--    is replaced by "org admin or own open job can delete captures":
--    org_id = my_org_id() and (is_admin() or tech_may_delete_photos(job_id)).
--    Added: "subcontractor can delete own photos before submitting":
--    sub_can_touch_job(job_id) and not job_report_signed(job_id).
-- 4. can_mark_deleted: 064's, word for word, except the 'captures' branch:
--    a technician may mark a photo deleted only on their own job whose report
--    is not signed (as before: the owner always, and anyone in the business
--    once the photo is gone from the server).
-- 5. public.sub_mark_capture_deleted(capture_id, job_id): a subcontractor
--    has no team row, so the deletions table's rules (050) never let them
--    write a deletion marker, and without one the business's phones (which
--    still hold the photo) send it straight back up. This writes it for
--    them, in the job's business, only for their own job and only once the
--    photo is gone from the server. The worst a subcontractor can do with it
--    is mark an id that is not on the server as deleted in their own host's
--    business.
-- 6. captures_keep_job trigger: only the owner (or the server) may move a
--    photo to another job, so the rules above, which go by the photo's job,
--    cannot be got round by moving it first (v219 review).
--
-- KNOWN, NOT CHANGED HERE (pre-existing, for a later migration if wanted):
--   * 042's storage rules let any member of the business delete or
--     overwrite any file in inspection-media, so the photo FILE of a signed
--     report is not locked by this, only its captures row.
--   * 050's reports_guard_update lets whoever may update a report unsign it
--     if they write their own 'returned' history line; the app only does
--     that from the owner's "Send back". After an unsign this rule (not
--     signed) applies again.
--
-- STORAGE. Deleting a photo deletes its captures row. The file in the
-- inspection-media bucket is not removed, for the owner today or for anyone
-- after this: the app has never removed it (sync.js deleteCaptureRemote),
-- and 042's storage rules are unchanged. Nothing here changes that.
--
-- UNTIL THIS IS APPLIED the app (v219) offers a technician Delete on their
-- own job while the report is not signed, the server refuses it (the delete
-- matches no rows), and the app puts the photo back and says it was not
-- deleted. Nothing is lost.
--
-- Nothing is changed in any row and nothing is sent to anyone. Safe to run
-- twice (create or replace, drop policy if exists). Grants are explicit: a
-- missing GRANT once read as "permission denied" (42501) for a morning
-- (migration 009).

-- ---------- 1. Is the job's report signed? ----------

create or replace function public.job_report_signed(p_job_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.reports r
    where r.job_id = p_job_id and r.finalized_at is not null
  );
$$;

comment on function public.job_report_signed(text) is
  'True when the job''s report is signed (finalized_at set). No report is not signed (068).';

-- ---------- 2. May a technician delete this job's photos? ----------

create or replace function public.tech_may_delete_photos(p_job_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.my_org_id() is not null
    and exists (
      select 1 from public.jobs j
      where j.id = p_job_id
        and j.org_id = public.my_org_id()
        and public.owns_job(j.assigned_to)
    )
    and not public.job_report_signed(p_job_id);
$$;

comment on function public.tech_may_delete_photos(text) is
  'A job of the caller''s business that is theirs (owns_job) and whose report is not signed (068).';

-- ---------- 3. Who may delete a photo ----------

drop policy if exists "admin can delete captures" on public.captures;
drop policy if exists "org admin can delete captures" on public.captures;
drop policy if exists "org admin or own open job can delete captures" on public.captures;
create policy "org admin or own open job can delete captures" on public.captures
  for delete to authenticated
  using (org_id = public.my_org_id() and (public.is_admin() or public.tech_may_delete_photos(job_id)));

drop policy if exists "subcontractor can delete own photos before submitting" on public.captures;
create policy "subcontractor can delete own photos before submitting" on public.captures
  for delete to authenticated
  using (public.sub_can_touch_job(job_id) and not public.job_report_signed(job_id));

-- ---------- 4. Who may mark a photo deleted ----------
-- 064's can_mark_deleted; only the 'captures' branch is new.
create or replace function public.can_mark_deleted(p_table text, p_record text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_table in ('jobs', 'reports') then public.is_admin() and not public.report_is_kept(p_record)
      and not (p_table = 'jobs' and exists (
        select 1 from public.invoices i
        where i.job_id = p_record and public.invoice_is_paid_row(i.paid_at, i.xero_status)
      ))
    when p_table = 'invoices' then public.is_admin() and not exists (
        select 1 from public.invoices i
        where i.id = p_record and public.invoice_is_paid_row(i.paid_at, i.xero_status)
      )
    when p_table = 'captures' then public.is_admin()
      or not exists (select 1 from public.captures c where c.id = p_record)
      or exists (
        select 1 from public.captures c join public.jobs j on j.id = c.job_id
        where c.id = p_record and j.org_id = public.my_org_id() and public.owns_job(j.assigned_to)
          and not public.job_report_signed(j.id)
      )
    else true
  end;
$$;

-- ---------- 5. A subcontractor's deletion marker ----------

create or replace function public.sub_mark_capture_deleted(p_capture_id text, p_job_id text)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_org uuid;
begin
  if auth.uid() is null then return false; end if;
  if p_capture_id is null or char_length(p_capture_id) < 1 or char_length(p_capture_id) > 200 then return false; end if;
  if not public.sub_can_touch_job(p_job_id) then return false; end if;
  -- Still on the server: it was not deleted, so nothing is marked.
  if exists (select 1 from public.captures c where c.id = p_capture_id) then return false; end if;
  select j.org_id into v_org from public.jobs j where j.id = p_job_id;
  if v_org is null then return false; end if;
  insert into public.deletions (table_name, record_id, deleted_at, deleted_by, org_id)
  values ('captures', p_capture_id, (extract(epoch from clock_timestamp()) * 1000)::bigint, auth.uid(), v_org)
  on conflict do nothing;
  return true;
end
$fn$;

comment on function public.sub_mark_capture_deleted(text, text) is
  'A subcontractor''s marker for a photo of their own job already gone from the server, in the job''s business (068).';

-- ---------- 6. A photo stays on the job it was taken on ----------
-- (v219 review) The rules above go by captures.job_id. 023's "org can
-- update captures" checks only the business, and 048's subcontractor rule
-- lets a subcontractor move a photo between any of their jobs, so a direct
-- request could move a photo off a signed job (or someone else's) onto an
-- open job of their own, then delete it, or mark it deleted and move it
-- back. The app never moves a photo between jobs (sync.js pushCapture
-- always sends the job it was taken on), so only the owner, or the server
-- itself (service_role, the SQL editor), may change it. An upsert that
-- sends the same job is not a change and passes.
create or replace function public.captures_keep_job()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
begin
  if new.job_id is distinct from old.job_id
     and current_user in ('authenticated', 'anon')
     and not coalesce(public.is_admin(), false) then
    raise exception 'A photo stays on the job it was taken on.'
      using errcode = '42501', hint = 'scope-capture-job-locked';
  end if;
  return new;
end
$fn$;

comment on function public.captures_keep_job() is
  'Only the owner (or the server) may move a photo to another job: the delete rules go by job_id (068).';

drop trigger if exists captures_keep_job on public.captures;
create trigger captures_keep_job
  before update of job_id on public.captures
  for each row execute function public.captures_keep_job();

-- ---------- 7. Grants (explicit, as every migration since 009) ----------

-- Trigger functions are never called directly (as 050).
revoke execute on function public.captures_keep_job() from public, anon, authenticated;
revoke execute on function public.job_report_signed(text) from public, anon;
revoke execute on function public.tech_may_delete_photos(text) from public, anon;
revoke execute on function public.can_mark_deleted(text, text) from public, anon;
revoke execute on function public.sub_mark_capture_deleted(text, text) from public, anon;
grant execute on function public.job_report_signed(text) to authenticated, service_role;
grant execute on function public.tech_may_delete_photos(text) to authenticated, service_role;
grant execute on function public.can_mark_deleted(text, text) to authenticated, service_role;
grant execute on function public.sub_mark_capture_deleted(text, text) to authenticated, service_role;
-- The table grants are unchanged: authenticated already has delete on
-- captures (004/009); the policies above decide which rows.

-- --------------------------------------------------------------- check ---
select
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'captures'
     and cmd = 'DELETE')                                                                     as photo_delete_rules,
  exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'captures'
     and policyname = 'org admin or own open job can delete captures')                       as staff_rule,
  exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'captures'
     and policyname = 'subcontractor can delete own photos before submitting')               as subcontractor_rule,
  not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'captures'
     and policyname in ('org admin can delete captures', 'admin can delete captures'))       as old_rule_gone,
  has_function_privilege('authenticated', 'public.job_report_signed(text)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.tech_may_delete_photos(text)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.sub_mark_capture_deleted(text, text)', 'EXECUTE')
                                                                                              as phones_can_ask,
  not has_function_privilege('anon', 'public.sub_mark_capture_deleted(text, text)', 'EXECUTE') as anon_cannot,
  exists (select 1 from pg_trigger where tgrelid = 'public.captures'::regclass
     and tgname = 'captures_keep_job' and not tgisinternal)                                   as photos_stay_on_their_job;
