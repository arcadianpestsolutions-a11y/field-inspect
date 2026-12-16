-- 078: a frozen copy of every signed report (v234, 16 Dec 2026).
--
-- WHY. Tal, asked "Keep a frozen copy of each report as signed?", said
-- "yes to all keep on". Until now Scope kept only the report as it stands
-- now. The PDF on the client's link (inspection-media/<job>/report/report.pdf)
-- is replaced every time a signed report is changed (v225), and the exact
-- PDF each email carried was never kept.
--
-- WHAT THE APP DOES (kept-copies.js). When a report is signed, and each time
-- a change to it is saved after signing, the device that did it draws the
-- report's PDF, takes its SHA-256, keeps it on the device, and uploads it to
-- a bucket of its own:
--     signed-copies/<job id>/v<NN>-<sha256 of the file>.pdf
-- The report's history records each one (version, signed or changed when,
-- who, SHA-256, size, path). The app never asks to overwrite one (upsert is
-- always false) and never deletes one.
--
-- WHAT THIS DOES
-- 1. A private bucket, signed-copies: PDFs only, 50 MB a file (the same
--    limit as inspection-media, 055).
-- 2. public.signed_copy_name_ok(name): the only names it takes,
--    <job id>/v<2 or 3 digits>-<64 lower-case hex>.pdf. The name holds the
--    file's own SHA-256, so a name can only ever mean one file.
-- 3. Rules on storage.objects for this bucket:
--    - ADD: a signed-in member of the business, for a job of their own
--      business (media_in_my_org, 042/070) whose report is signed on the
--      server (job_report_signed, 068), under a name of that shape.
--      Never a subcontractor (they have no business of their own here, and
--      the app makes no copy on their phone).
--    - READ: an admin of the business (the owner opens them from the
--      report's history and the records pack), or the person who uploaded
--      that file (the upload reads its own row back). Never another
--      business; never anyone signed out.
--    - CHANGE OR DELETE: no rule at all, so nobody signed in to the app can
--      replace, rename, move or delete a kept copy, the owner included.
--      Storage rules let nothing through that no rule allows.
--    The client's link copy (report.pdf) is in inspection-media and its
--    rules (070) are not touched: it never overwrites a kept copy.
--
-- NOT CHANGED (still known):
--  - Scope's own server key (service_role: the Edge Functions and the
--    Supabase dashboard) can still delete files. No function does.
--  - A file under this bucket is kept for as long as the project is: no
--    automatic tidy-up. Deleting a job leaves its kept copies.
--
-- v234 review (16 Dec 2026) adds, below:
-- 4. 050's reports_guard_update again, with one change: a kept copy's line
--    (and an email's) can never be replaced by another written with the
--    same time; it is kept beside it.
-- 5. public.signed_copies_of(job): the server's own list of a job's kept
--    files, with when and by whom each was uploaded, for the owner's
--    records pack (a file no history line names is shown as such).
--
-- Nothing is sent to anyone. No rows change. Safe to run twice.

-- ---------- 1. The bucket ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('signed-copies', 'signed-copies', false, 52428800, array['application/pdf'])
on conflict (id) do update
  set public = false,
      file_size_limit = 52428800,
      allowed_mime_types = array['application/pdf'];

-- ---------- 2. The shape of a kept copy's name ----------
create or replace function public.signed_copy_name_ok(object_name text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(object_name ~ '^[^/]{1,100}/v[0-9]{2,3}-[0-9a-f]{64}\.pdf$', false);
$$;

comment on function public.signed_copy_name_ok(text) is
  'Whether a file name is a kept signed copy: <job id>/v<NN>-<sha256>.pdf (078).';

revoke execute on function public.signed_copy_name_ok(text) from public, anon;
grant execute on function public.signed_copy_name_ok(text) to authenticated, service_role;

-- ---------- 3. Who may add and read; nobody may change or delete ----------
drop policy if exists "business can keep signed copies" on storage.objects;
create policy "business can keep signed copies" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'signed-copies'
    and public.signed_copy_name_ok(name)
    and public.media_in_my_org(name, false)
    and public.job_report_signed(split_part(name, '/', 1))
  );

drop policy if exists "owner can read signed copies" on storage.objects;
create policy "owner can read signed copies" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'signed-copies'
    and public.media_in_my_org(name, true)
    and (public.is_admin() or owner_id = (select auth.uid())::text)
  );

-- No update rule and no delete rule for signed-copies, on purpose. Any left
-- from an earlier try are taken away.
drop policy if exists "team can update signed copies" on storage.objects;
drop policy if exists "team can delete signed copies" on storage.objects;

-- ---------- 4. A kept copy's history line can never be replaced ----------
-- (v234 review, SEC-1.) The report's history is the record of each kept
-- copy (its path, SHA-256 and who kept it). 050's reports_guard_update
-- merges the stored lines back into every update, but two lines with the
-- same time, event, section, field and answer counted as one, and the
-- incoming one won: a line written with the same time as "Signed copy 1"
-- but naming another file would have taken its place. Lines of a kept copy
-- or of an email's PDF are now told apart by everything in them, so a
-- stored one always stays and a new one can only be added beside it. The
-- rest of 050's function is unchanged (sync.js mergeAuditLogs matches).
create or replace function public.reports_guard_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Merge back any entries the update left out (same key as sync.js mergeAuditLogs).
  if jsonb_typeof(old.audit_log) = 'array' and jsonb_array_length(old.audit_log) > 0 then
    if jsonb_typeof(new.audit_log) is distinct from 'array' then
      new.audit_log := '[]'::jsonb;
    end if;
    select coalesce(jsonb_agg(e order by coalesce((e->>'at')::numeric, 0)), '[]'::jsonb)
      into new.audit_log
      from (
        select distinct on (k) e
        from (
          select e,
                 case when e->>'event' in ('copy-kept', 'emailed-copy') then e::text
                      else coalesce(e->>'at','')||'|'||coalesce(e->>'event','')||'|'||coalesce(e->>'sectionId','')
                           ||'|'||coalesce(e->>'fieldId','')||'|'||coalesce(e->>'to','')
                 end as k, src
          from (
            select e, 0 as src from jsonb_array_elements(new.audit_log) e
            union all
            select e, 1 as src from jsonb_array_elements(old.audit_log) e
          ) both_logs
          where jsonb_typeof(e) = 'object'
        ) keyed
        order by k, src
      ) merged;
  end if;

  -- Unsigning (report.js returnToSubcontractor) must say why, for this signature.
  if old.finalized_at is not null and new.finalized_at is null
     and coalesce(auth.role(), '') <> 'service_role'
     and not exists (
       select 1 from jsonb_array_elements(coalesce(new.audit_log, '[]'::jsonb)) e
       where e->>'event' = 'returned' and (e->>'of')::numeric = old.finalized_at
     ) then
    raise exception 'A signed report can only be reopened by sending it back with a reason.'
      using errcode = 'P0001', hint = 'scope-report-unsign';
  end if;
  return new;
end;
$$;

revoke execute on function public.reports_guard_update() from public, anon, authenticated;

-- ---------- 5. The server's own list of a job's kept copies ----------
-- (v234 review, SEC-1.) For the records pack: every file in signed-copies
-- for one job, with when it was uploaded and by whom, from Storage's own
-- record (not from the history line, which the app writes). The owner or
-- an admin of the business that has the job only; nobody else gets a row.
create or replace function public.signed_copies_of(p_job_id text)
returns table (name text, size bigint, uploaded_at timestamptz, uploaded_by text)
language sql
stable
security definer
set search_path = public
as $$
  select o.name::text,
         coalesce(nullif(o.metadata->>'size', '')::bigint, 0),
         o.created_at,
         coalesce(u.email, '')::text
  from storage.objects o
  left join auth.users u on u.id::text = o.owner_id
  where o.bucket_id = 'signed-copies'
    and split_part(o.name, '/', 1) = p_job_id
    and public.is_admin()
    and public.media_in_my_org(p_job_id || '/', true)
  order by o.created_at, o.name;
$$;

comment on function public.signed_copies_of(text) is
  'The kept signed copies of one job, with upload time and uploader, for the business owner or an admin (078).';

revoke execute on function public.signed_copies_of(text) from public, anon;
grant execute on function public.signed_copies_of(text) to authenticated, service_role;

-- --------------------------------------------------------------- check ---
select
  position('copy-kept' in pg_get_functiondef('public.reports_guard_update()'::regprocedure)) > 0 as kept_lines_guarded,
  exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = 'signed_copies_of')                     as copies_list_fn,
  not has_function_privilege('anon', 'public.signed_copies_of(text)', 'EXECUTE')             as anon_cannot_list,
  (select public from storage.buckets where id = 'signed-copies')                           as bucket_public,
  (select file_size_limit from storage.buckets where id = 'signed-copies')                  as size_limit,
  (select allowed_mime_types from storage.buckets where id = 'signed-copies')               as types,
  exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
            and policyname = 'business can keep signed copies' and cmd = 'INSERT')         as add_rule,
  exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
            and policyname = 'owner can read signed copies' and cmd = 'SELECT')            as read_rule,
  (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects'
     and cmd in ('UPDATE', 'DELETE', 'ALL')
     and (coalesce(qual, '') like '%signed-copies%' or coalesce(with_check, '') like '%signed-copies%')) as change_rules_on_copies,
  -- Should be 0: a change or delete rule tied to no bucket would reach these files.
  (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects'
     and cmd in ('UPDATE', 'DELETE', 'ALL')
     and coalesce(qual, '') not like '%bucket_id%')                                         as change_rules_for_any_bucket,
  (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects'
     and cmd in ('INSERT', 'ALL')
     and coalesce(with_check, '') not like '%bucket_id%')                                   as add_rules_for_any_bucket,
  public.signed_copy_name_ok('mabc12-x1y2z3/v01-' || repeat('a', 64) || '.pdf')              as good_name_taken,
  not public.signed_copy_name_ok('mabc12-x1y2z3/report/report.pdf')                          as report_pdf_refused,
  not public.signed_copy_name_ok('mabc12-x1y2z3/v01-' || repeat('A', 64) || '.pdf')          as upper_hex_refused,
  (select count(*) from storage.objects where bucket_id = 'signed-copies')                   as copies_now;
