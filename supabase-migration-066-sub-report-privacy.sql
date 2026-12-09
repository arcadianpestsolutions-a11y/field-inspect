-- 066: the client's email stays out of a subcontractor's reports (v218, 9 Dec 2026).
--
-- WHY. The 30-user test (B19) found the client's email reaching a
-- subcontractor through the report. Their job comes through sub_my_jobs
-- (048), which blanks the email, and the Subcontractors screen promises
-- "not a client's email address". But the report row was read straight from
-- the table (048's "subcontractor can read own reports"), and a report can
-- hold the email in two places:
--   * sections -> clientDetails -> clientEmail, filled from the job when the
--     report was started. A report started before the job was handed over,
--     or edited by the office before a send-back, has it.
--   * audit_log: a "field-changed" line for clientEmail carries the old and
--     new address in "from" and "to".
-- Row-level security can only hand over a whole row or none of it, so a
-- subcontractor now reads and saves their reports through two functions, the
-- same way their jobs already go (sub_my_jobs, sub_save_job), and the three
-- direct rules on public.reports for them are taken away.
--
-- 1. public.sub_my_reports(): the reports of the jobs assigned to the
--    caller, exactly as sub_my_jobs picks jobs, with the client's email
--    blanked ('') in clientDetails and in the from/to of every history line
--    about it. Nothing else is changed. Paged and ordered by the app like a
--    table (sync.js fetchAllRows).
--
-- 2. public.sub_save_report(p jsonb): saves one report row from a
--    subcontractor's phone, as 048's rules allowed: only for a job of theirs
--    (sub_can_touch_job), and only while the stored copy is not finalised
--    (signed and submitted, it is the business's to review, send back or
--    send). Returns the job id when stored, null when refused. What it never
--    takes from them:
--      * the client's email. The stored value is kept (none on a new report,
--        as a report started on their phone has always had none);
--      * a history line about the client's email (they only ever hold it
--        blanked). The stored lines stay: 050's reports_guard_update merges
--        every line an update leaves out back in;
--      * when it was emailed (email_provider_id, emailed_at, email_status),
--        which is the business's;
--      * which business it belongs to: 048's sub_fix_org_id still sets it
--        from the job.
--
-- 3. The three direct rules for subcontractors on public.reports (048) are
--    dropped. A subcontractor has no team row (no my_org_id()), so with them
--    gone the table gives them nothing directly; everything goes through the
--    two functions above.
--
-- BEFORE THIS IS APPLIED (v218). The app is safe without it: a
-- subcontractor's phone blanks the email itself as each report comes in and
-- as it is opened (sync.js scrubReportRowForSub, report.js
-- loadOrCreateReport), never shows it, and when it saves, puts the
-- business's stored address back first so a blank never wipes it
-- (saveReportForSub). The server still SENDS the email to their phone until
-- this is applied, which is the hole this file closes.
--
-- ORDER. Apply only after v218 is live: v218 asks for these functions first
-- and falls back to the table when they are missing. A phone still on v217
-- reads and saves the table directly, so after 066 its report sync is
-- refused until the app updates itself (it does on the next open).
--
-- Nothing is sent to anyone by this file. No existing row is changed.
-- Safe to run twice.

-- --------------------------------------------------- what is blanked ---
-- The client's email in Client Details, when the key is there at all.
create or replace function public.sub_scrub_report_sections(s jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case
    when jsonb_typeof(s) = 'object' and jsonb_typeof(s -> 'clientDetails') = 'object'
         and (s -> 'clientDetails') ? 'clientEmail'
      then jsonb_set(s, '{clientDetails,clientEmail}', '""'::jsonb, false)
    else s
  end;
$$;

-- The from/to of every history line about the client's email. The line
-- itself stays (when it changed, by whom), the address does not. Blanked to
-- '' exactly as the app blanks it (sync.js scrubEntry), so the two copies of
-- a line are the same line.
create or replace function public.sub_scrub_report_audit(a jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case
    when jsonb_typeof(a) = 'array' then (
      select coalesce(jsonb_agg(
               case when jsonb_typeof(e) = 'object' and e ->> 'fieldId' = 'clientEmail'
                    then e || '{"from": "", "to": ""}'::jsonb
                    else e end
               order by ord), '[]'::jsonb)
      from jsonb_array_elements(a) with ordinality as t(e, ord))
    else a
  end;
$$;

-- --------------------------------------------- reading their reports ---
-- The same jobs sub_my_jobs hands over, and their reports, blanked.
create or replace function public.sub_my_reports()
returns setof public.reports
language sql
stable
security definer
set search_path = public
as $$
  select r2.*
  from public.reports r
  join public.jobs j on j.id = r.job_id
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

-- ---------------------------------------------- saving their reports ---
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

-- ------------------------------------- no direct way in any more ---
drop policy if exists "subcontractor can read own reports" on public.reports;
drop policy if exists "subcontractor can insert own reports" on public.reports;
drop policy if exists "subcontractor can update own open reports" on public.reports;

-- ------------------------------------------------------------- grants ---
-- The two a subcontractor calls, for signed-in callers only. The blanking
-- helpers are used inside them and are nobody's to call.
revoke execute on function public.sub_my_reports() from public, anon;
revoke execute on function public.sub_save_report(jsonb) from public, anon;
revoke execute on function public.sub_scrub_report_sections(jsonb) from public, anon, authenticated;
revoke execute on function public.sub_scrub_report_audit(jsonb) from public, anon, authenticated;

grant execute on function public.sub_my_reports() to authenticated;
grant execute on function public.sub_save_report(jsonb) to authenticated;

-- --------------------------------------------------------------- check ---
select
  public.sub_scrub_report_sections('{"clientDetails": {"clientName": "A", "clientEmail": "a@example.com"}}'::jsonb)
    = '{"clientDetails": {"clientName": "A", "clientEmail": ""}}'::jsonb                       as email_blanked,
  public.sub_scrub_report_sections('{"clientDetails": {"clientName": "A"}}'::jsonb)
    = '{"clientDetails": {"clientName": "A"}}'::jsonb                                           as nothing_added,
  public.sub_scrub_report_audit('[{"fieldId": "clientEmail", "from": "a@example.com", "to": "b@example.com", "at": 1},
                                  {"fieldId": "clientPhone", "from": "1", "to": "2", "at": 2}]'::jsonb)
    = '[{"fieldId": "clientEmail", "from": "", "to": "", "at": 1},
        {"fieldId": "clientPhone", "from": "1", "to": "2", "at": 2}]'::jsonb                    as history_blanked,
  not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'reports'
                and policyname like 'subcontractor can %')                                      as no_direct_rules,
  has_function_privilege('authenticated', 'public.sub_my_reports()', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.sub_save_report(jsonb)', 'EXECUTE')    as subs_can_call,
  not has_function_privilege('anon', 'public.sub_my_reports()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.sub_save_report(jsonb)', 'EXECUTE')         as anon_cannot_call,
  not has_function_privilege('authenticated', 'public.sub_scrub_report_sections(jsonb)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.sub_scrub_report_audit(jsonb)', 'EXECUTE') as helpers_closed,
  pg_get_functiondef('public.sub_save_report(jsonb)'::regprocedure) ~* 'for update'             as save_locks_row;
