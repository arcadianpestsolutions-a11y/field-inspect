-- 060: extra addresses and an office copy when a report or invoice is emailed
-- (v212, 3 Dec 2026).
--
-- Tal's side-by-side with Formitize: Formitize emails the report "also to any
-- extra address"; Scope sent one email to one address. The app's new send
-- sheet (send-sheet.js) sends to the client, up to three more addresses (an
-- agent, a property manager) and a copy to the office. The send itself is
-- send-report-email; this is where the two things it needs are kept.
--
-- 1. jobs.extra_emails (text[]). The extra addresses typed for a job, so a
--    second send of its report, or its invoice, has them filled in, and so
--    the office can type an agent's email at booking (Edit details) for the
--    technician's phone to use. '{}' for every job made before this. The
--    check keeps a hand-written value sane: at most 3, no blanks, no spaces
--    or commas, none longer than 254 characters, and each one shaped like
--    one email address (one @, a dot after it, no ; < or >). A client's earlier addresses are
--    worked out from that client's other jobs, so the clients table needs
--    nothing.
--
-- 2. organisations.office_copy_on (boolean) and office_copy_email (text).
--    Whether the send sheet's "copy to the office" tick starts ticked, and
--    the office's address ('' = the business's email). Two columns, not one:
--    with the default off a technician can still tick a one-off office copy,
--    and switching the default off does not forget the address. The SERVER
--    reads the address from this row (send-report-email officeAddress); the
--    app only ever asks for an office copy, never names the address. Owners
--    change it (the existing "admin can write their organisation" rule).
--
-- 3. sub_my_jobs() (migration 048) hands a subcontractor their jobs with the
--    client's email blanked. It copies every column of the job, so without
--    this it would hand them the agent's and property manager's addresses
--    too. Redefined exactly as 048 has it (checked against the live
--    definition, 3 Dec 2026), with extra_emails blanked as well.
--
-- Nothing here sends anything. Additive and safe to run twice. The app keeps
-- working without it: the addresses stay on the phone that typed them, and
-- Settings shows no office-copy section until the columns exist. Apply this
-- BEFORE the v212 app goes live, so addresses typed on day one reach the
-- other devices. Grants are explicit, although the table-level grants already
-- cover new columns: a missing GRANT once read as "permission denied" (42501)
-- for a morning (009).

-- --------------------------------------------- 1. extra addresses on a job ---
alter table public.jobs add column if not exists extra_emails text[] not null default '{}';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'jobs_extra_emails_shape') then
    alter table public.jobs
      add constraint jobs_extra_emails_shape
      check (
        cardinality(extra_emails) <= 3
        and coalesce(array_ndims(extra_emails), 1) = 1
        and array_position(extra_emails, null) is null
        and not ('' = any (extra_emails))
        and array_to_string(extra_emails, '') !~ '[[:space:],]'
        and array_to_string(extra_emails, ',') !~ '[^,]{255}'
        and (cardinality(extra_emails) = 0
             or array_to_string(extra_emails, ',') ~
                '^[^[:space:],;<>@]+@[^[:space:],;<>@]+\.[^[:space:],;<>@]+(,[^[:space:],;<>@]+@[^[:space:],;<>@]+\.[^[:space:],;<>@]+)*$')
      );
  end if;
end $$;

comment on column public.jobs.extra_emails is
  'v212 (send-sheet.js): up to 3 more addresses the job''s report and invoice are emailed to (an agent, a property '
  'manager), besides client_email. Filled in on the next send; never sent to without a person pressing Send. '
  'Blanked for subcontractors by sub_my_jobs().';

grant select (extra_emails), insert (extra_emails), update (extra_emails) on public.jobs to authenticated;
grant select (extra_emails) on public.jobs to service_role;

-- ------------------------------------------------------ 2. office copies ---
alter table public.organisations add column if not exists office_copy_on boolean not null default false;
alter table public.organisations add column if not exists office_copy_email text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organisations_office_copy_email_shape') then
    alter table public.organisations
      add constraint organisations_office_copy_email_shape
      check (office_copy_email = '' or (
        char_length(office_copy_email) <= 254
        and office_copy_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      ));
  end if;
end $$;

comment on column public.organisations.office_copy_on is
  'v212: the send sheet''s "copy to the office" tick starts ticked. A one-off office copy can be ticked either way.';
comment on column public.organisations.office_copy_email is
  'v212: where office copies go ('''' = the business email). Read by send-report-email itself; the app never sends it.';

grant select (office_copy_on, office_copy_email), update (office_copy_on, office_copy_email)
  on public.organisations to authenticated;
grant select (office_copy_on, office_copy_email) on public.organisations to service_role;

-- ------------------------------- 3. a subcontractor never sees the extras ---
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
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'jobs' and column_name = 'extra_emails')                     as job_extra_column,
  exists (select 1 from pg_constraint where conname = 'jobs_extra_emails_shape')          as job_extra_check,
  (select count(*) from information_schema.columns where table_schema = 'public'
     and table_name = 'organisations' and column_name in ('office_copy_on', 'office_copy_email')) as office_columns,
  exists (select 1 from pg_constraint where conname = 'organisations_office_copy_email_shape') as office_check,
  has_column_privilege('authenticated', 'public.jobs', 'extra_emails', 'UPDATE')          as phones_can_store,
  has_column_privilege('authenticated', 'public.organisations', 'office_copy_email', 'UPDATE') as owners_can_save,
  pg_get_functiondef('public.sub_my_jobs()'::regprocedure) like '%''extra_emails'', ''[]''::jsonb%' as subs_blanked,
  (select count(*) from public.jobs where cardinality(extra_emails) > 0)                  as jobs_with_extras;
