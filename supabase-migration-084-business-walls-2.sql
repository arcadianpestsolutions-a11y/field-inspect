-- 084: closing the walls the v244 audit found (v245, 22 Dec 2026).
--
-- WHY. Tal asked for an audit of Scope on 22 Dec 2026 ("Audit this app"),
-- then said "yes go ahead with batch 1 and 2". Batch 1 is these database
-- rules. Live today there are 2 businesses, 0 client links, 0 client
-- acceptances, 0 calendar feeds, 0 paid invoices and 0 rows filed under the
-- wrong business, so nothing here has been abused and no row is changed.
--
-- WHAT EACH PART DOES, IN PLAIN WORDS.
--
--   1. job_in_my_org(job): a yes/no "is this job one of MY business's jobs",
--      used by the rules below. A job id from another business answers no.
--
--   2. Per-job client links (client_access), audit SEC-1 and SEC-10.
--      A link can only be made for one of your own jobs. Once made, its
--      code, job and business never change; a link turned off stays off; its
--      end date can only come sooner, and a new link lasts at most 400 days.
--      The view count and "last opened" are the client page's to write, not
--      a phone's. The code must look like a real one (64 hex characters).
--      This is the same set of rules client page links (client_links) have
--      had since 076.
--
--   3. Nothing can be filed onto another business's job, audit SEC-2.
--      Adding a report, photo record or invoice needs the job to be yours,
--      for the owner too (before, an owner's rule only checked the row's
--      business, not the job's). Changing a report needs the same, and a
--      report never moves to another job, for anyone (review R1-1: an owner
--      could add a report on their own job and then move it onto another
--      business's job). A subcontractor's report save never writes into a
--      report filed under another business, and never reads one. "Is this
--      report signed / kept" now only counts a report of the job's own
--      business. One live online acceptance per job and kind, per business.
--
--   4. A client's online signature is the client's, audit SEC-3.
--      Staff can no longer add an acceptance row at all (the client page,
--      on the server, is the only writer, as it always was meant to be).
--      Staff can only stamp that it was put on the report
--      (applied_to_report_at). Marking it replaced (superseded_at) is the
--      server's alone: nothing in the app does it, and a stamp a technician
--      could set would void the client's real signature for good (review
--      R1-4). The name, signature, what was shown, when, the IP and browser,
--      the job and the business never change, for anyone.
--
--   5. The calendar feed link is the owner's, audit SEC-5. Only an owner
--      (admin) can see or replace it. Its code must look like a real one.
--      When someone leaves the business (or stops being an owner), the
--      business's feed link is switched off, so a link they saw stops
--      working; the owner makes a new one in the Diary.
--
--   6. Photo records, audit SEC-6. Changing one now takes the same as adding
--      one: the owner, or the technician the job is assigned to (or a job
--      nobody has). Once the report is signed, only the owner changes a
--      photo's caption, zone or which file it points to; a phone that is
--      still uploading may only fill in a file that was missing. Every file
--      path must sit inside the job's own folder.
--
--   7. Deleted-markers for clients, enquiries and SWMS, audit SEC-7: the
--      owner, or whoever added the record (or a record not on the server
--      yet), the same people the delete rules already allowed.
--
--   8. Paid stays paid, audit DATA-7. A save from a phone that never saw the
--      payment cannot set an invoice back to unpaid. Marking it not paid is
--      deliberate: the invoice screen's "Mark not paid" now stamps
--      invoices.unpaid_at, and only an update carrying a NEW stamp, made
--      after the payment, clears paid. The notes of changes made after an
--      invoice was sent (sent_changes) are now joined on the server by note
--      id, as the report history is (050), so they never shrink.
--
--   9. The AI's records, audit OPS-8. Each AI call's row keeps how many
--      tokens went in and came out (written by the AI function after the
--      call, with the server's key, onto that person's row from the last
--      hour, once; a signed-in login cannot write them, so it cannot zero
--      its own, review R1-2), and rows are kept 90 days instead of 8, so the
--      cost per business can be read.
--
-- NOTHING IS SENT TO ANYONE. No message, email or text is sent by anything
-- here. No signed report changes.
--
-- GRANTS. Existing tables keep their grants, except: staff lose INSERT on
-- client_acceptances and UPDATE on all its columns but two. New columns get
-- explicit grants. New functions: trigger functions are run by nobody
-- directly; job_in_my_org is for signed-in users only; record_ai_tokens is
-- for the server's own key (service_role) only.
--
-- Additive and safe to run twice: every policy and trigger is dropped by its
-- own name before it is made, functions are create or replace.

-- ---------------------------------------------------------------- 1 ---
create or replace function public.job_in_my_org(p_job_id text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.my_org_id() is not null
    and exists (
      select 1 from public.jobs j
      where j.id = p_job_id and j.org_id = public.my_org_id()
    );
$$;
revoke execute on function public.job_in_my_org(text) from public, anon;
grant execute on function public.job_in_my_org(text) to authenticated;

-- ---------------------------------------------------------------- 2 ---
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'client_access_token_shape') then
    alter table public.client_access
      add constraint client_access_token_shape check (token ~ '^[a-f0-9]{64}$');
  end if;
end $$;

create or replace function public.client_access_keep()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  claims  text := nullif(current_setting('request.jwt.claims', true), '');
  caller  text;
  now_ms  bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  caller := coalesce(case when claims is not null then claims::jsonb ->> 'role' end,
                     nullif(current_setting('request.jwt.claim.role', true), ''), '');
  -- The client page (service role) stamps views; nothing else here is its.
  if caller not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.org_id is null or new.org_id is distinct from public.my_org_id()
       or not exists (select 1 from public.jobs j where j.id = new.job_id and j.org_id = new.org_id) then
      raise exception 'That job is not one of your business''s jobs.' using errcode = '42501';
    end if;
    new.created_by := auth.uid();
    new.created_at := now_ms;
    new.revoked_at := null;
    new.last_seen_at := null;
    new.view_count := 0;
    if new.expires_at is null or new.expires_at <= now_ms or new.expires_at > now_ms + 400::bigint * 86400000 then
      raise exception 'A client link lasts between a moment and 400 days.' using errcode = '22023';
    end if;
    return new;
  end if;
  if new.org_id is distinct from old.org_id
     or new.job_id is distinct from old.job_id
     or new.token is distinct from old.token then
    raise exception 'A client link''s business, job and code never change. Make a new link instead.' using errcode = '42501';
  end if;
  new.created_by := old.created_by;
  new.created_at := old.created_at;
  new.last_seen_at := old.last_seen_at;
  new.view_count := old.view_count;
  -- Off stays off.
  if old.revoked_at is not null then
    new.revoked_at := old.revoked_at;
  end if;
  -- The end date only ever comes sooner.
  if new.expires_at is null or new.expires_at > old.expires_at then
    new.expires_at := old.expires_at;
  end if;
  return new;
end
$$;
revoke execute on function public.client_access_keep() from public, anon, authenticated;

drop trigger if exists client_access_keep on public.client_access;
create trigger client_access_keep
  before insert or update on public.client_access
  for each row execute function public.client_access_keep();

drop policy if exists "org can write client access" on public.client_access;
create policy "org can write client access" on public.client_access
  for all to authenticated
  using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id() and public.job_in_my_org(job_id));

-- ---------------------------------------------------------------- 3 ---
drop policy if exists "org own or admin can insert reports" on public.reports;
create policy "org own or admin can insert reports" on public.reports
  for insert to authenticated
  with check (
    org_id = public.my_org_id()
    and public.job_in_my_org(job_id)
    and (public.is_admin() or exists (
      select 1 from public.jobs j
      where j.id = reports.job_id and public.owns_job(j.assigned_to)))
  );

-- Changing a report takes the same as adding one (review R1-1): the row's
-- business, the job's business and, for a technician, a job that is theirs.
drop policy if exists "org own or admin can update reports" on public.reports;
create policy "org own or admin can update reports" on public.reports
  for update to authenticated
  using (
    org_id = public.my_org_id()
    and public.job_in_my_org(job_id)
    and (public.is_admin() or exists (
      select 1 from public.jobs j
      where j.id = reports.job_id and j.org_id = public.my_org_id() and public.owns_job(j.assigned_to)))
  )
  with check (
    org_id = public.my_org_id()
    and public.job_in_my_org(job_id)
    and (public.is_admin() or exists (
      select 1 from public.jobs j
      where j.id = reports.job_id and j.org_id = public.my_org_id() and public.owns_job(j.assigned_to)))
  );

-- A report stays on the job it was written for, for everyone signed in,
-- owners included (a photo record has had the same rule since 068, there
-- with an owner exception; a report has none: nothing in the app moves one).
-- A re-save carrying the same job is fine.
create or replace function public.reports_keep_job()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.job_id is distinct from old.job_id
     and current_user in ('authenticated', 'anon') then
    raise exception 'A report stays on the job it was written for.'
      using errcode = '42501', hint = 'scope-report-job-locked';
  end if;
  return new;
end
$$;
revoke execute on function public.reports_keep_job() from public, anon, authenticated;

drop trigger if exists reports_keep_job on public.reports;
create trigger reports_keep_job
  before update of job_id on public.reports
  for each row execute function public.reports_keep_job();

-- A subcontractor saves its report through this (066). It never writes into
-- a report filed under another business than the job's (review R1-1: that
-- row's business could read what the subcontractor wrote). The rest is the
-- live definition, unchanged.
create or replace function public.sub_save_report(p jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job text := nullif(btrim(coalesce(p ->> 'job_id', '')), '');
  cur public.reports;
  had boolean;
  v_sections jsonb;
  v_audit jsonb;
  v_email text;
begin
  if auth.uid() is null or v_job is null or char_length(v_job) > 80 then
    return null;
  end if;
  if not public.sub_can_touch_job(v_job) then return null; end if;
  if jsonb_typeof(p -> 'sections') is distinct from 'object' then return null; end if;

  select * into cur from public.reports where job_id = v_job for update;
  had := found;

  -- v245 (084): a row under another business than the job's is not this job's report.
  if had and cur.org_id is distinct from (select j.org_id from public.jobs j where j.id = v_job) then
    return null;
  end if;

  -- Signed and submitted: the business's until it is sent back (048).
  if had and cur.finalized_at is not null then return null; end if;

  -- The client's email is the business's copy, never the phone's.
  v_sections := p -> 'sections';
  v_email := case when had then coalesce(cur.sections #>> '{clientDetails,clientEmail}', '') else '' end;
  if jsonb_typeof(v_sections -> 'clientDetails') = 'object' then
    v_sections := jsonb_set(v_sections, '{clientDetails,clientEmail}', to_jsonb(v_email), true);
  elsif v_email <> '' then
    v_sections := v_sections || jsonb_build_object('clientDetails', jsonb_build_object('clientEmail', v_email));
  end if;

  -- Their history lines, less any about the client's email. On an update
  -- 050's reports_guard_update merges every stored line back in.
  v_audit := case
    when jsonb_typeof(p -> 'audit_log') = 'array' then (
      select coalesce(jsonb_agg(e order by ord), '[]'::jsonb)
      from jsonb_array_elements(p -> 'audit_log') with ordinality as t(e, ord)
      where not (jsonb_typeof(e) = 'object' and e ->> 'fieldId' = 'clientEmail'))
    else '[]'::jsonb
  end;

  if had then
    update public.reports r set
      sections = v_sections,
      ai_draft = case when p ? 'ai_draft' then p -> 'ai_draft' else r.ai_draft end,
      finalized_at = (p ->> 'finalized_at')::bigint,
      audit_log = v_audit,
      schema_version = case when p ? 'schema_version' then (p ->> 'schema_version')::integer else r.schema_version end,
      document_type = case when nullif(p ->> 'document_type', '') is not null
                        then left(p ->> 'document_type', 60) else r.document_type end,
      updated_by = auth.uid(),
      updated_at = greatest(coalesce((p ->> 'updated_at')::bigint, 0), coalesce(r.updated_at, 0))
    where r.job_id = v_job;
  else
    -- org_id is set from the job by 048's sub_fix_org_id.
    insert into public.reports (job_id, sections, ai_draft, finalized_at, audit_log, schema_version, document_type, updated_by, updated_at)
    values (
      v_job, v_sections, p -> 'ai_draft', (p ->> 'finalized_at')::bigint, v_audit,
      (p ->> 'schema_version')::integer, nullif(left(coalesce(p ->> 'document_type', ''), 60), ''),
      auth.uid(),
      coalesce((p ->> 'updated_at')::bigint, (extract(epoch from now()) * 1000)::bigint)
    );
  end if;
  return v_job;
end;
$$;

-- And a subcontractor reads only the report of the job's own business.
create or replace function public.sub_my_reports()
returns setof public.reports
language sql
stable
security definer
set search_path = public
as $$
  select r2.*
  from public.reports r
  join public.jobs j on j.id = r.job_id and j.org_id = r.org_id
  join public.subcontractors s on s.org_id = j.org_id
  cross join lateral jsonb_populate_record(null::public.reports,
    to_jsonb(r) || jsonb_build_object(
      'sections', public.sub_scrub_report_sections(r.sections),
      'audit_log', public.sub_scrub_report_audit(r.audit_log))) r2
  where s.user_id = auth.uid()
    and s.status = 'active'
    and s.email <> ''
    and lower(j.assigned_to) = lower(s.email)
    and lower(s.email) = lower(coalesce(auth.jwt() ->> 'email', ''));
$$;

drop policy if exists "org can insert captures" on public.captures;
create policy "org can insert captures" on public.captures
  for insert to authenticated
  with check (
    org_id = public.my_org_id()
    and public.job_in_my_org(job_id)
    and (public.is_admin() or exists (
      select 1 from public.jobs j
      where j.id = captures.job_id and public.owns_job(j.assigned_to)))
  );

drop policy if exists "org admin can write invoices" on public.invoices;
create policy "org admin can write invoices" on public.invoices
  for all to authenticated
  using (org_id = public.my_org_id() and public.is_admin())
  with check (org_id = public.my_org_id() and public.is_admin() and public.job_in_my_org(job_id));

drop policy if exists "org technician can add own job invoices" on public.invoices;
create policy "org technician can add own job invoices" on public.invoices
  for insert to authenticated
  with check (org_id = public.my_org_id() and public.job_in_my_org(job_id) and public.tech_may_invoice_job(job_id));

-- A report only counts as signed or kept when it belongs to the job's own
-- business: a row planted under another business never freezes the job.
create or replace function public.report_is_kept(p_job_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.reports r
    join public.jobs j on j.id = r.job_id and j.org_id = r.org_id
    where r.job_id = p_job_id and public.report_is_kept_doc(r.finalized_at, r.emailed_at, r.document_type)
  );
$$;

create or replace function public.job_report_signed(p_job_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.reports r
    join public.jobs j on j.id = r.job_id and j.org_id = r.org_id
    where r.job_id = p_job_id and r.finalized_at is not null
  );
$$;

create unique index if not exists client_acceptances_one_live_per_org_kind_idx
  on public.client_acceptances (org_id, job_id, kind) where superseded_at is null;
-- Nothing depends on the old one (checked live 22 Dec 2026).
drop index if exists public.client_acceptances_one_live_per_kind_idx;

-- ---------------------------------------------------------------- 4 ---
revoke insert, update, delete on public.client_acceptances from anon, public;
revoke insert, update on public.client_acceptances from authenticated;
revoke insert (id, job_id, token, document_type, report_finalized_at, accepted_name, signature, accepted_at,
               presented, ip, user_agent, applied_to_report_at, superseded_at, created_at, updated_at, org_id, kind)
  on public.client_acceptances from authenticated;
revoke update (id, job_id, token, document_type, report_finalized_at, accepted_name, signature, accepted_at,
               presented, ip, user_agent, superseded_at, created_at, org_id, kind)
  on public.client_acceptances from authenticated;
grant select on public.client_acceptances to authenticated;
-- Only "it went on the report". "Replaced" (superseded_at) is the server's:
-- a stamp staff could set would void the client's signature for good and let
-- a second one be made in its place (review R1-4).
grant update (applied_to_report_at, updated_at) on public.client_acceptances to authenticated;

drop policy if exists "org can write client acceptances" on public.client_acceptances;
drop policy if exists "org can mark client acceptances" on public.client_acceptances;
create policy "org can mark client acceptances" on public.client_acceptances
  for update to authenticated
  using (org_id = public.my_org_id())
  with check (org_id = public.my_org_id() and public.job_in_my_org(job_id));

create or replace function public.client_acceptances_keep()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.id is distinct from old.id
     or new.job_id is distinct from old.job_id
     or new.org_id is distinct from old.org_id
     or new.kind is distinct from old.kind
     or new.token is distinct from old.token
     or new.document_type is distinct from old.document_type
     or new.report_finalized_at is distinct from old.report_finalized_at
     or new.accepted_name is distinct from old.accepted_name
     or new.signature is distinct from old.signature
     or new.accepted_at is distinct from old.accepted_at
     or new.presented is distinct from old.presented
     or new.ip is distinct from old.ip
     or new.user_agent is distinct from old.user_agent
     or new.created_at is distinct from old.created_at then
    raise exception 'A client''s acceptance is kept exactly as they gave it.' using errcode = '42501';
  end if;
  -- Once put on the report, or replaced, it stays that way.
  if old.applied_to_report_at is not null then
    new.applied_to_report_at := old.applied_to_report_at;
  end if;
  if old.superseded_at is not null then
    new.superseded_at := old.superseded_at;
  end if;
  return new;
end
$$;
revoke execute on function public.client_acceptances_keep() from public, anon, authenticated;

drop trigger if exists client_acceptances_keep on public.client_acceptances;
create trigger client_acceptances_keep
  before update on public.client_acceptances
  for each row execute function public.client_acceptances_keep();

-- ---------------------------------------------------------------- 5 ---
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'calendar_feed_token_shape') then
    alter table public.calendar_feed
      add constraint calendar_feed_token_shape check (token ~ '^[a-f0-9]{64}$');
  end if;
end $$;

drop policy if exists "org can read calendar feed" on public.calendar_feed;
drop policy if exists "org can write calendar feed" on public.calendar_feed;
drop policy if exists "org admin can read calendar feed" on public.calendar_feed;
drop policy if exists "org admin can write calendar feed" on public.calendar_feed;
create policy "org admin can read calendar feed" on public.calendar_feed
  for select to authenticated
  using (org_id = public.my_org_id() and public.is_admin());
create policy "org admin can write calendar feed" on public.calendar_feed
  for all to authenticated
  using (org_id = public.my_org_id() and public.is_admin())
  with check (org_id = public.my_org_id() and public.is_admin());

create or replace function public.calendar_feed_revoke_on_leave()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.org_id is null then
    return null;
  end if;
  if tg_op = 'DELETE' then
    delete from public.calendar_feed where org_id = old.org_id;
  elsif new.org_id is distinct from old.org_id
     or (old.role = 'admin' and new.role is distinct from 'admin') then
    delete from public.calendar_feed where org_id = old.org_id;
  end if;
  return null;
end
$$;
revoke execute on function public.calendar_feed_revoke_on_leave() from public, anon, authenticated;

drop trigger if exists calendar_feed_revoke_on_leave on public.user_roles;
create trigger calendar_feed_revoke_on_leave
  after delete or update of org_id, role on public.user_roles
  for each row execute function public.calendar_feed_revoke_on_leave();

-- ---------------------------------------------------------------- 6 ---
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'captures_paths_in_job_folder') then
    alter table public.captures
      add constraint captures_paths_in_job_folder check (
        (coalesce(photo_path, '') = ''
          or (left(photo_path, char_length(job_id) + 1) = job_id || '/' and photo_path !~ '(^|/)\.\.(/|$)'))
        and (coalesce(audio_path, '') = ''
          or (left(audio_path, char_length(job_id) + 1) = job_id || '/' and audio_path !~ '(^|/)\.\.(/|$)'))
      );
  end if;
end $$;

drop policy if exists "org can update captures" on public.captures;
create policy "org can update captures" on public.captures
  for update to authenticated
  using (
    org_id = public.my_org_id()
    and (public.is_admin() or exists (
      select 1 from public.jobs j
      where j.id = captures.job_id and j.org_id = public.my_org_id() and public.owns_job(j.assigned_to)))
  )
  with check (
    org_id = public.my_org_id()
    and public.job_in_my_org(job_id)
    and (public.is_admin() or exists (
      select 1 from public.jobs j
      where j.id = captures.job_id and j.org_id = public.my_org_id() and public.owns_job(j.assigned_to)))
  );

-- Once the report is signed, a photo record is the owner's to change. A
-- phone still uploading may fill in a file that was missing; anything else it
-- sends is kept as it was, and the record comes back to it at the next sync.
create or replace function public.captures_guard_signed()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  claims text := nullif(current_setting('request.jwt.claims', true), '');
  caller text;
  kept   boolean := false;
begin
  caller := coalesce(case when claims is not null then claims::jsonb ->> 'role' end,
                     nullif(current_setting('request.jwt.claim.role', true), ''), '');
  if current_user not in ('authenticated', 'anon') and caller not in ('authenticated', 'anon') then
    return new;
  end if;
  if coalesce(public.is_admin(), false) or not public.job_report_signed(old.job_id) then
    return new;
  end if;
  if new.zone is distinct from old.zone or new.type is distinct from old.type
     or new.note is distinct from old.note or new.suggested_zone is distinct from old.suggested_zone
     or new.created_at is distinct from old.created_at or new.created_by is distinct from old.created_by
     or (coalesce(old.photo_path, '') <> '' and new.photo_path is distinct from old.photo_path)
     or (coalesce(old.audio_path, '') <> '' and new.audio_path is distinct from old.audio_path) then
    kept := true;
  end if;
  new.zone := old.zone;
  new.type := old.type;
  new.note := old.note;
  new.suggested_zone := old.suggested_zone;
  new.created_at := old.created_at;
  new.created_by := old.created_by;
  if coalesce(old.photo_path, '') <> '' then new.photo_path := old.photo_path; end if;
  if coalesce(old.audio_path, '') <> '' then new.audio_path := old.audio_path; end if;
  if kept then
    new.updated_at := greatest(coalesce(new.updated_at, 0), coalesce(old.updated_at, 0)) + 1;
  end if;
  return new;
end
$$;
revoke execute on function public.captures_guard_signed() from public, anon, authenticated;

drop trigger if exists captures_guard_signed on public.captures;
create trigger captures_guard_signed
  before update on public.captures
  for each row execute function public.captures_guard_signed();

-- ---------------------------------------------------------------- 7 ---
create or replace function public.can_mark_deleted(p_table text, p_record text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.my_org_id() is not null and case
    when p_table in ('jobs', 'reports') then public.is_admin()
      and not exists (select 1 from public.jobs j where j.id = p_record and j.org_id <> public.my_org_id())
      and not exists (select 1 from public.reports r where r.job_id = p_record and r.org_id <> public.my_org_id())
      and not public.report_is_kept(p_record)
      and not (p_table = 'jobs' and exists (
        select 1 from public.invoices i
        where i.job_id = p_record and public.invoice_is_paid_row(i.paid_at, i.xero_status)
      ))
    when p_table = 'invoices' then public.is_admin()
      and not exists (select 1 from public.invoices i where i.id = p_record and i.org_id <> public.my_org_id())
      and not exists (
        select 1 from public.invoices i
        where i.id = p_record and public.invoice_is_paid_row(i.paid_at, i.xero_status)
      )
    when p_table = 'captures' then
      not exists (select 1 from public.captures c where c.id = p_record and c.org_id <> public.my_org_id())
      and (public.is_admin()
        or not exists (select 1 from public.captures c where c.id = p_record)
        or exists (
          select 1 from public.captures c join public.jobs j on j.id = c.job_id
          where c.id = p_record and j.org_id = public.my_org_id() and public.owns_job(j.assigned_to)
            and not public.job_report_signed(j.id)
        ))
    when p_table = 'clients' then
      not exists (select 1 from public.clients c where c.id = p_record and c.org_id <> public.my_org_id())
      and (public.is_admin()
        or not exists (select 1 from public.clients c where c.id = p_record)
        or exists (select 1 from public.clients c where c.id = p_record and c.created_by = auth.uid()))
    when p_table = 'leads' then
      not exists (select 1 from public.leads l where l.id = p_record and l.org_id <> public.my_org_id())
      and (public.is_admin()
        or not exists (select 1 from public.leads l where l.id = p_record)
        or exists (select 1 from public.leads l where l.id = p_record and l.created_by = auth.uid()))
    when p_table = 'swms' then
      not exists (select 1 from public.swms s where s.id = p_record and s.org_id <> public.my_org_id())
      and (public.is_admin()
        or not exists (select 1 from public.swms s where s.id = p_record)
        or exists (select 1 from public.swms s where s.id = p_record and s.created_by = auth.uid()))
    else false
  end;
$$;

-- ---------------------------------------------------------------- 8 ---
alter table public.invoices add column if not exists unpaid_at bigint;
grant select (unpaid_at), insert (unpaid_at), update (unpaid_at) on public.invoices to authenticated;
grant select (unpaid_at) on public.invoices to service_role;
comment on column public.invoices.unpaid_at is
  'v245 (084): when someone last tapped "Mark not paid" (invoice-ui.js). Only an update carrying a new one, '
  'later than the payment, clears paid_at (invoices_keep_paid).';

create or replace function public.invoices_keep_paid()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  claims     text := nullif(current_setting('request.jwt.claims', true), '');
  caller     text;
  deliberate boolean;
begin
  caller := coalesce(case when claims is not null then claims::jsonb ->> 'role' end,
                     nullif(current_setting('request.jwt.claim.role', true), ''), '');
  -- The server's own functions (Square, Xero) are trusted with paid.
  if current_user not in ('authenticated', 'anon') and caller not in ('authenticated', 'anon') then
    return new;
  end if;
  deliberate := new.unpaid_at is not null
    and new.unpaid_at is distinct from old.unpaid_at
    and (old.paid_at is null or new.unpaid_at >= old.paid_at);
  -- The stamp only moves forward.
  new.unpaid_at := greatest(old.unpaid_at, new.unpaid_at);
  if old.paid_at is not null and not deliberate
     and (new.paid_at is distinct from old.paid_at or new.paid_method is distinct from old.paid_method) then
    new.paid_at := old.paid_at;
    new.paid_method := old.paid_method;
    new.updated_at := greatest(coalesce(new.updated_at, 0), coalesce(old.updated_at, 0)) + 1;
  end if;
  return new;
end
$$;
revoke execute on function public.invoices_keep_paid() from public, anon, authenticated;

drop trigger if exists invoices_keep_paid on public.invoices;
create trigger invoices_keep_paid
  before update on public.invoices
  for each row execute function public.invoices_keep_paid();

-- The same rule as invoicing.js mergeSentChanges: one note per id, the later
-- copy of a note wins, oldest first. Kept to the newest 200 (the column's
-- limit) so a join can never make the save fail.
create or replace function public.invoices_merge_sent_changes()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if jsonb_typeof(old.sent_changes) = 'array' and jsonb_array_length(old.sent_changes) > 0 then
    select coalesce(jsonb_agg(e order by at_ms), '[]'::jsonb)
      into new.sent_changes
      from (
        select e, at_ms from (
          select distinct on (k) e, at_ms
          from (
            select e,
                   coalesce(e ->> 'id', md5(e::text)) as k,
                   case when jsonb_typeof(e -> 'at') = 'number' then (e ->> 'at')::numeric else 0 end as at_ms,
                   src
            from (
              select e, 0 as src
                from jsonb_array_elements(case when jsonb_typeof(new.sent_changes) = 'array' then new.sent_changes else '[]'::jsonb end) e
              union all
              select e, 1 as src from jsonb_array_elements(old.sent_changes) e
            ) both_lists
            where jsonb_typeof(e) = 'object'
          ) keyed
          order by k, at_ms desc, src
        ) one_each
        order by at_ms desc
        limit 200
      ) newest;
  end if;
  return new;
end
$$;
revoke execute on function public.invoices_merge_sent_changes() from public, anon, authenticated;

drop trigger if exists invoices_merge_sent_changes on public.invoices;
create trigger invoices_merge_sent_changes
  before update on public.invoices
  for each row execute function public.invoices_merge_sent_changes();

-- ---------------------------------------------------------------- 9 ---
alter table public.ai_calls add column if not exists input_tokens integer;
alter table public.ai_calls add column if not exists output_tokens integer;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ai_calls_tokens_sane') then
    alter table public.ai_calls
      add constraint ai_calls_tokens_sane
      check ((input_tokens is null or input_tokens >= 0) and (output_tokens is null or output_tokens >= 0));
  end if;
end $$;

create or replace function public.take_ai_call(p_fn text, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid       uuid := auth.uid();
  org       uuid;
  hour_used integer;
  day_used  integer;
  org_used  integer;
  call_id   bigint;
  per_hour  constant integer := 120;
  per_day   constant integer := 500;
  org_day   constant integer := 2000;
begin
  if uid is null then
    return jsonb_build_object('allowed', false, 'reason', 'signed-out');
  end if;
  begin
    org := public.my_org_id();
  exception when others then
    org := null; -- a subcontractor or a login with no business: the per-person limits still hold
  end;

  -- One call at a time per person, so two at once cannot both slip under.
  perform pg_advisory_xact_lock(hashtextextended('take_ai_call:' || uid::text, 0));

  select count(*) filter (where at > now() - interval '1 hour'), count(*)
    into hour_used, day_used
    from public.ai_calls
   where user_id = uid and at > now() - interval '24 hours';

  if hour_used >= per_hour then
    return jsonb_build_object('allowed', false, 'reason', 'hour', 'limit', per_hour);
  end if;
  if day_used >= per_day then
    return jsonb_build_object('allowed', false, 'reason', 'day', 'limit', per_day);
  end if;
  if org is not null then
    select count(*) into org_used
      from public.ai_calls
     where org_id = org and at > now() - interval '24 hours';
    if org_used >= org_day then
      return jsonb_build_object('allowed', false, 'reason', 'business', 'limit', org_day);
    end if;
  end if;

  insert into public.ai_calls (user_id, org_id, fn, action)
  values (uid, org, left(coalesce(p_fn, ''), 40), left(coalesce(p_action, ''), 40))
  returning id into call_id;

  -- Housekeeping: 90 days, so the cost per business can be read back.
  delete from public.ai_calls where user_id = uid and at < now() - interval '90 days';

  return jsonb_build_object('allowed', true, 'used', day_used + 1, 'limit', per_day, 'id', call_id);
end
$$;

-- Written once per call by the AI function, with the server's own key, onto
-- the row of the person it checked (p_user) from the last hour that has no
-- counts yet. Not for signed-in logins (review R1-2): take_ai_call hands its
-- row id back and ids run in order, so a login that could run this could
-- write 0/0 onto its own next call before the AI function did, and keep the
-- cost of its calls off the record. (An earlier draft of 084 had a
-- three-argument version for signed-in users: dropped by name.)
drop function if exists public.record_ai_tokens(bigint, integer, integer);
create or replace function public.record_ai_tokens(p_id bigint, p_user uuid, p_input integer, p_output integer)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_id is null or p_user is null then
    return false;
  end if;
  update public.ai_calls
     set input_tokens = greatest(0, least(coalesce(p_input, 0), 100000000)),
         output_tokens = greatest(0, least(coalesce(p_output, 0), 100000000))
   where id = p_id
     and user_id = p_user
     and input_tokens is null and output_tokens is null
     and at > now() - interval '1 hour';
  return found;
end
$$;
revoke execute on function public.record_ai_tokens(bigint, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.record_ai_tokens(bigint, uuid, integer, integer) to service_role;

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from pg_trigger where tgname = 'client_access_keep' and tgrelid = 'public.client_access'::regclass)          as link_rules,
  exists (select 1 from pg_constraint where conname = 'client_access_token_shape')                                             as link_code_shape,
  (select count(*) from pg_policies where schemaname = 'public' and tablename in ('reports', 'captures', 'invoices', 'client_access')
     and coalesce(with_check, '') like '%job_in_my_org(job_id)%') = 7                                                       as own_jobs_only,
  exists (select 1 from pg_trigger where tgname = 'reports_keep_job' and tgrelid = 'public.reports'::regclass)            as report_job_locked,
  not has_table_privilege('authenticated', 'public.client_acceptances', 'INSERT')
    and not has_column_privilege('authenticated', 'public.client_acceptances', 'signature', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.client_acceptances', 'superseded_at', 'UPDATE')
    and has_column_privilege('authenticated', 'public.client_acceptances', 'applied_to_report_at', 'UPDATE')              as signatures_kept,
  exists (select 1 from pg_indexes where indexname = 'client_acceptances_one_live_per_org_kind_idx')
    and not exists (select 1 from pg_indexes where indexname = 'client_acceptances_one_live_per_kind_idx')                 as acceptance_index,
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'calendar_feed' and qual like '%is_admin()%') = 2 as feed_owner_only,
  exists (select 1 from pg_trigger where tgname = 'calendar_feed_revoke_on_leave')                                           as feed_off_on_leave,
  exists (select 1 from pg_constraint where conname = 'captures_paths_in_job_folder')
    and exists (select 1 from pg_trigger where tgname = 'captures_guard_signed')                                             as photo_rules,
  exists (select 1 from pg_trigger where tgname = 'invoices_keep_paid')
    and exists (select 1 from pg_trigger where tgname = 'invoices_merge_sent_changes')                                       as paid_kept,
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'ai_calls'
     and column_name in ('input_tokens', 'output_tokens')) = 2                                                               as ai_tokens,
  not has_function_privilege('anon', 'public.job_in_my_org(text)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.client_access_keep()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.record_ai_tokens(bigint, uuid, integer, integer)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.record_ai_tokens(bigint, uuid, integer, integer)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.record_ai_tokens(bigint, uuid, integer, integer)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.reports_keep_job()', 'EXECUTE')                               as functions_closed,
  (select count(*) from public.client_access)                                                                                as client_links_now,
  (select count(*) from public.client_acceptances)                                                                           as acceptances_now;
