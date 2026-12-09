-- 064: certificates and paid invoices are kept (v218, 8 Dec 2026).
--
-- WHY. The 30-user test (B17) deleted a signed Certificate of Installation
-- from 2021, with its paid invoice, by deleting its job. 050 keeps every
-- signed report for 3 years from signing, and a certificate's own terms
-- promise the provider keeps a copy for at least ten years (report-print.js
-- TERMS_CERTIFICATE). From v218 the app keeps a signed certificate for 10
-- years (ReportAssurance.retention) and never deletes a job that has a paid
-- invoice (app.js). This puts the same two rules on the server, where a
-- modified app or a second phone cannot skip them.
--
-- 1. CERTIFICATES. public.report_keep_years(document_type): 10 for
--    'termite_certificate', 3 for everything else. public.report_is_kept_doc
--    (finalized_at, emailed_at, document_type) is 050's report_is_kept_row
--    with that number of years; the way out within a day of signing, while
--    never emailed, is unchanged. report_is_kept(job_id) and the delete
--    trigger reports_refuse_kept_delete() use it, so a certificate cannot be
--    deleted, nor its job, nor marked deleted (can_mark_deleted calls
--    report_is_kept), for 10 years. 050's report_is_kept_row is left as it
--    was for anything else that calls it.
--
-- 2. PAID INVOICES. public.invoice_is_paid_row(paid_at, xero_status): paid
--    in Scope (paid_at, set by Mark as paid and by Square) or in Xero.
--    A before-delete trigger refuses deleting a paid invoice, which also
--    stops a job with one being deleted (invoices.job_id cascades, so the
--    job's delete fails with the invoice's). can_mark_deleted refuses a
--    deletion marker for a paid invoice, so no phone is told to remove one.
--    The same escape as 050 (`set local scope.allow_paid_delete = 'on'`)
--    exists for a cleanup run by hand in the SQL editor.
--
-- Nothing is changed in any row. Safe to run twice.
-- The app works the same until this is run: it already refuses both.

-- ---------- 1. Certificates are kept for 10 years ----------

create or replace function public.report_keep_years(p_document_type text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case when p_document_type = 'termite_certificate' then 10 else 3 end;
$$;

create or replace function public.report_is_kept_doc(p_finalized bigint, p_emailed bigint, p_document_type text)
returns boolean
language sql
stable
set search_path = public
as $$
  select p_finalized is not null
    and to_timestamp(p_finalized / 1000.0) + make_interval(years => public.report_keep_years(p_document_type)) > now()
    and not (p_emailed is null and (extract(epoch from now()) * 1000) - p_finalized < 86400000);
$$;

create or replace function public.report_is_kept(p_job_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.reports r
    where r.job_id = p_job_id and public.report_is_kept_doc(r.finalized_at, r.emailed_at, r.document_type)
  );
$$;

create or replace function public.reports_refuse_kept_delete()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.report_is_kept_doc(old.finalized_at, old.emailed_at, old.document_type)
     and coalesce(current_setting('scope.allow_kept_delete', true), '') <> 'on' then
    raise exception 'This % is signed and is kept for % years from signing (until %).',
      case when old.document_type = 'termite_certificate' then 'certificate' else 'report' end,
      public.report_keep_years(old.document_type),
      to_char(to_timestamp(old.finalized_at / 1000.0) + make_interval(years => public.report_keep_years(old.document_type)), 'DD Mon YYYY')
      using errcode = 'P0001', hint = 'scope-report-kept';
  end if;
  return old;
end;
$$;

-- The trigger itself is 050's (reports_refuse_kept_delete, before delete on
-- public.reports); made again here so this file stands on its own.
drop trigger if exists reports_refuse_kept_delete on public.reports;
create trigger reports_refuse_kept_delete
  before delete on public.reports
  for each row execute function public.reports_refuse_kept_delete();

-- ---------- 2. Paid invoices are kept ----------

create or replace function public.invoice_is_paid_row(p_paid_at bigint, p_xero_status text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select p_paid_at is not null or upper(coalesce(p_xero_status, '')) = 'PAID';
$$;

create or replace function public.invoices_refuse_paid_delete()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.invoice_is_paid_row(old.paid_at, old.xero_status)
     and coalesce(current_setting('scope.allow_paid_delete', true), '') <> 'on' then
    raise exception 'Invoice % is paid, and paid invoices are kept.', coalesce(old.number, '(no number)')
      using errcode = 'P0001', hint = 'scope-invoice-paid-kept';
  end if;
  return old;
end;
$$;

drop trigger if exists invoices_refuse_paid_delete on public.invoices;
create trigger invoices_refuse_paid_delete
  before delete on public.invoices
  for each row execute function public.invoices_refuse_paid_delete();

-- 050's can_mark_deleted, with a paid invoice refused. Jobs and reports use
-- report_is_kept (above), which now knows certificates.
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
      )
    else true
  end;
$$;

-- ---------- 3. Grants (explicit, as every migration since 009) ----------

revoke execute on function public.report_keep_years(text) from public, anon;
revoke execute on function public.report_is_kept_doc(bigint, bigint, text) from public, anon;
revoke execute on function public.invoice_is_paid_row(bigint, text) from public, anon;
revoke execute on function public.report_is_kept(text) from public, anon;
revoke execute on function public.can_mark_deleted(text, text) from public, anon;
grant execute on function public.report_keep_years(text) to authenticated, service_role;
grant execute on function public.report_is_kept_doc(bigint, bigint, text) to authenticated, service_role;
grant execute on function public.invoice_is_paid_row(bigint, text) to authenticated, service_role;
grant execute on function public.report_is_kept(text) to authenticated, service_role;
grant execute on function public.can_mark_deleted(text, text) to authenticated, service_role;
-- Trigger functions are never called directly.
revoke execute on function public.reports_refuse_kept_delete() from public, anon, authenticated;
revoke execute on function public.invoices_refuse_paid_delete() from public, anon, authenticated;
