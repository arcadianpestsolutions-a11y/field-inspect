-- 070: deleted markers stay inside their own business, and the files of a
-- signed report are locked (v224, 12 Dec 2026; launch roadmap item 1.2).
--
-- WHY. When something is deleted, Scope stores a marker (a row in
-- public.deletions, migration 018). Two holes:
--
--  a) can_mark_deleted (064, 068) checked the business only for photos. For
--     jobs, reports and invoices it checked the caller was an admin of SOME
--     business, and every other table fell through to "else true". So an
--     admin at business B could write a marker for one of business A's job
--     ids, and the file rules (042) then let B list, download and delete
--     that job's photos and voice notes, because media_in_my_org trusted any
--     marker carrying the caller's own business. B needs the id of one of
--     A's unsigned jobs, for example through a subcontractor who works for
--     both. The marker key has no business in it (018), so B's marker also
--     sat where A's own marker should go, and A's delete then never reached
--     A's other phones.
--  b) Any team member could delete or overwrite the photo files behind a
--     signed report (042, 048): the 3- and 10-year keep rules (050, 064)
--     covered the database rows only, not the files.
--
-- WHAT THIS DOES
--
-- 1. can_mark_deleted: a fixed list of tables (jobs, reports, captures,
--    invoices, clients, leads, swms), anything else is refused. A record
--    that is on the server must belong to the caller's business. The keep
--    rules of 064 and the photo rules of 068 are unchanged.
-- 2. deletions.confirmed (new): true only when the marker was written while
--    the job was on the server in that same business. A trigger sets it;
--    nothing a phone sends can set it. Only a confirmed marker opens the
--    files of a deleted job (media_in_my_org). A marker for a job the
--    server never had opens nothing.
-- 3. jobs_write_tombstone: deleting a job row now writes its marker in the
--    same transaction, with the job's own business, confirmed. A delete
--    and its marker can no longer come apart, and a marker another business
--    put at that key first is replaced (the job row is the truth about
--    whose job it was).
-- 4. Bad markers are cleaned out: any marker whose record is on the server
--    in a different business. On 12 Dec 2026 there were none (327 markers,
--    two businesses, checked before writing this).
-- 5. Files (storage.objects, bucket inspection-media):
--    - delete: an admin of the business only, and never under a job whose
--      report is kept (report_is_kept, 064). Was: any team member.
--    - delete also needs the job row gone (v224 review): files are removed
--      only after the server has deleted the job, through its confirmed
--      marker. Every reason the server keeps a job (a kept report, a paid
--      invoice) keeps its files too, even against a phone on v223, which
--      deletes the files before it asks.
--    - overwrite: never for a photo, voice note or report photo once the
--      job's report is kept. The report PDF (<job>/report/report.pdf) can
--      be replaced by anyone in the business until the report is kept, and
--      after that by an admin only (an amended report replaces the copy the
--      portal serves; report.js uploadReportPdf). Was: any team member, any
--      time. (v224 review: kept, not signed, for the team: a phone on v223
--      re-sends a photo whose record never landed by overwriting, and would
--      otherwise be stuck once the report was signed.)
--    - a subcontractor may overwrite files of their own job only while its
--      report is not signed. Was: any time while the job was theirs.
--    - a job id that another business has marked deleted cannot be used
--      for a new job (v224 review): otherwise that business could make a
--      job with the id and reach files left under it, and the first
--      business's marker would open the new job's files.
--    v224 phones stop asking to overwrite photos at all: each photo has its
--    own name, and a second upload of the same name is taken as already
--    done (media.js). Phones on v223 or older that try to overwrite a
--    signed report's photo are refused and keep it listed as not uploaded,
--    which they did not need: the file is already there.
--
-- NOT CHANGED (still known):
--  - The marker key stays (table_name, record_id). With 1 and 3, another
--    business can only take a key for a record the server does not have,
--    whose id it cannot know.
--  - Deleting a single photo still leaves its file (v219, 068).
--  - P4 of the roadmap (an insider editing a signed report outside the app).
--
-- Nothing is sent to anyone. Rows changed: markers set confirmed (all
-- markers for jobs, written before any second business existed), and any bad
-- markers (none). Safe to run twice. Grants are explicit (migration 009).

-- ---------- 1. Who may mark what deleted ----------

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
    when p_table = 'leads' then
      not exists (select 1 from public.leads l where l.id = p_record and l.org_id <> public.my_org_id())
    when p_table = 'swms' then
      not exists (select 1 from public.swms s where s.id = p_record and s.org_id <> public.my_org_id())
    else false
  end;
$$;

comment on function public.can_mark_deleted(text, text) is
  'Whether the caller may mark this record deleted: a fixed list of tables, the record (if the server has it) '
  'in the caller''s business, and the keep rules of 064 and 068 (070).';

grant execute on function public.can_mark_deleted(text, text) to authenticated, service_role;

-- ---------- 2. Confirmed markers ----------

alter table public.deletions add column if not exists confirmed boolean not null default false;

comment on column public.deletions.confirmed is
  'True only when the marker was written while the job was on the server in the same business (070). '
  'Set by deletions_set_confirmed; only a confirmed marker opens a deleted job''s files.';

create or replace function public.deletions_set_confirmed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.table_name = 'jobs' then
    new.confirmed :=
      (tg_op = 'UPDATE' and coalesce(old.confirmed, false)
        and old.org_id is not distinct from new.org_id and old.record_id = new.record_id)
      or exists (select 1 from public.jobs j where j.id = new.record_id and j.org_id = new.org_id);
  else
    new.confirmed := false;
  end if;
  return new;
end;
$$;

drop trigger if exists deletions_set_confirmed on public.deletions;
create trigger deletions_set_confirmed
  before insert or update on public.deletions
  for each row execute function public.deletions_set_confirmed();

-- ---------- 3. Deleting a job writes its own marker ----------

create or replace function public.jobs_write_tombstone()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.org_id is not null then
    insert into public.deletions (table_name, record_id, deleted_at, deleted_by, org_id)
    values ('jobs', old.id, (extract(epoch from clock_timestamp()) * 1000)::bigint, auth.uid(), old.org_id)
    on conflict (table_name, record_id) do update
      set org_id = excluded.org_id, deleted_at = excluded.deleted_at, deleted_by = excluded.deleted_by;
  end if;
  return old;
end;
$$;

drop trigger if exists jobs_write_tombstone on public.jobs;
create trigger jobs_write_tombstone
  before delete on public.jobs
  for each row execute function public.jobs_write_tombstone();

-- ---------- 3b. A deleted job's id stays with its business ----------
-- A new job may not take an id another business has marked deleted. The
-- same business may (a job brought back by its own phone).

create or replace function public.jobs_refuse_foreign_deleted_id()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (
    select 1 from public.deletions d
    where d.table_name = 'jobs' and d.record_id = new.id and d.org_id is distinct from new.org_id
  ) then
    raise exception 'That job id is not available.' using errcode = '42501', hint = 'scope:job-id-taken';
  end if;
  return new;
end;
$$;

revoke execute on function public.jobs_refuse_foreign_deleted_id() from public, anon, authenticated;

drop trigger if exists jobs_refuse_foreign_deleted_id on public.jobs;
create trigger jobs_refuse_foreign_deleted_id
  before insert on public.jobs
  for each row execute function public.jobs_refuse_foreign_deleted_id();

-- ---------- 4. Clean out bad markers, confirm the old ones ----------

delete from public.deletions d
where (d.table_name in ('jobs', 'reports') and exists (select 1 from public.jobs j where j.id = d.record_id and j.org_id <> d.org_id))
   or (d.table_name = 'reports' and exists (select 1 from public.reports r where r.job_id = d.record_id and r.org_id <> d.org_id))
   or (d.table_name = 'captures' and exists (select 1 from public.captures c where c.id = d.record_id and c.org_id <> d.org_id))
   or (d.table_name = 'invoices' and exists (select 1 from public.invoices i where i.id = d.record_id and i.org_id <> d.org_id))
   or (d.table_name = 'clients' and exists (select 1 from public.clients c where c.id = d.record_id and c.org_id <> d.org_id))
   or (d.table_name = 'leads' and exists (select 1 from public.leads l where l.id = d.record_id and l.org_id <> d.org_id))
   or (d.table_name = 'swms' and exists (select 1 from public.swms s where s.id = d.record_id and s.org_id <> d.org_id));

-- Every marker for a job so far was written by its own business: until this
-- migration there was never a second business with an admin who could have
-- done otherwise, and step 4 removed any marker that contradicts a job on the
-- server. The trigger would set confirmed back to false on a plain update, so
-- it is set with the trigger switched off for this one statement.
alter table public.deletions disable trigger deletions_set_confirmed;
update public.deletions set confirmed = true
where table_name = 'jobs' and org_id is not null and not confirmed;
alter table public.deletions enable trigger deletions_set_confirmed;

-- ---------- 5. Files ----------

-- The files of a deleted job open only through a confirmed marker.
create or replace function public.media_in_my_org(object_name text, include_deleted boolean)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.my_org_id() is not null and (
    exists (
      select 1 from public.jobs j
      where j.id = split_part(object_name, '/', 1) and j.org_id = public.my_org_id()
    )
    or (include_deleted and exists (
      select 1 from public.deletions d
      where d.table_name = 'jobs' and d.record_id = split_part(object_name, '/', 1)
        and d.org_id = public.my_org_id() and d.confirmed
        and not exists (
          select 1 from public.jobs j2
          where j2.id = d.record_id and j2.org_id is distinct from public.my_org_id()
        )
    ))
  );
$$;

-- May this file be replaced? The report PDF until the report is kept, then
-- by an admin; every other file only while the report is not kept.
create or replace function public.media_may_change(object_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when split_part(object_name, '/', 2) = 'report' and split_part(object_name, '/', 3) = 'report.pdf'
      then public.is_admin() or not public.report_is_kept(split_part(object_name, '/', 1))
    else not public.report_is_kept(split_part(object_name, '/', 1))
  end;
$$;

comment on function public.media_may_change(text) is
  'Whether a stored file may be overwritten: the report PDF until the report is kept, then by an admin; '
  'any other file only while the job''s report is not kept (070).';

-- May this file be deleted? An admin, once the job is gone (so never under
-- a kept report, a paid invoice or anything else the server keeps).
create or replace function public.media_may_delete(object_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_admin()
    and not exists (select 1 from public.jobs j where j.id = split_part(object_name, '/', 1))
    and not public.report_is_kept(split_part(object_name, '/', 1));
$$;

comment on function public.media_may_delete(text) is
  'Whether a stored file may be deleted: by an admin of the business, once the job is gone (070).';

-- Not for anyone signed out (as 042, 050 and 068 do for their helpers):
-- these answer whether a job's report is signed or kept.
revoke execute on function public.media_may_change(text) from public, anon;
revoke execute on function public.media_may_delete(text) from public, anon;
revoke execute on function public.deletions_set_confirmed() from public, anon, authenticated;
revoke execute on function public.jobs_write_tombstone() from public, anon, authenticated;
grant execute on function public.media_in_my_org(text, boolean) to authenticated, service_role;
grant execute on function public.media_may_change(text) to authenticated, service_role;
grant execute on function public.media_may_delete(text) to authenticated, service_role;

drop policy if exists "team can update media" on storage.objects;
create policy "team can update media" on storage.objects
  for update to authenticated
  using (bucket_id = 'inspection-media' and public.media_in_my_org(name, false) and public.media_may_change(name))
  with check (bucket_id = 'inspection-media' and public.media_in_my_org(name, false) and public.media_may_change(name));

drop policy if exists "team can delete media" on storage.objects;
create policy "team can delete media" on storage.objects
  for delete to authenticated
  using (bucket_id = 'inspection-media' and public.media_in_my_org(name, true) and public.media_may_delete(name));

drop policy if exists "subcontractor can update own media" on storage.objects;
create policy "subcontractor can update own media" on storage.objects
  for update to authenticated
  using (bucket_id = 'inspection-media' and public.sub_can_touch_job(split_part(name, '/', 1))
    and not public.job_report_signed(split_part(name, '/', 1)))
  with check (bucket_id = 'inspection-media' and public.sub_can_touch_job(split_part(name, '/', 1))
    and not public.job_report_signed(split_part(name, '/', 1)));
