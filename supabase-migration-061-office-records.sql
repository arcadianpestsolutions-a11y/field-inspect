-- 061: office records (v214, 4 Dec 2026), the last release of Tal's Formitize
-- plan ("make a call on everything else").
--
-- WHAT EACH PART IS FOR
--
-- Part A (terms on reports, report-terms.js):
--
-- 1. organisations.report_terms (jsonb). The business's own terms and
--    conditions for each kind of report, written by the owner in Settings >
--    "Terms on your reports": { "v": 1, "texts": { "<kind>": "<plain text>" } },
--    holding only the kinds whose wording differs from Scope's. The kinds are
--    inspection_3660, inspection_4349, general_pest, action_plan,
--    action_plan_new, certificate, certificate_new, certificate_bait and
--    monitoring. A kind that is missing (or the whole column null, which is
--    what every business has until its owner saves) prints Scope's own
--    built-in wording, exactly as before v214. The texts are plain text: the
--    app escapes them when it prints, so nothing in them is ever read as a
--    web page. Owners change it (the existing "admin can write their
--    organisation" rule); everyone in the business can read it, so every
--    phone and PC prints the same terms, and each phone keeps a copy for
--    printing with no signal. The check keeps a hand-written value sane: an
--    object with an object of strings under "texts", no text over 15,000
--    characters, and the whole value no more than 256 KB.
--
--    A report keeps the terms it was signed with (the app copies them into
--    the report when it is signed), so changing them here never changes a
--    signed report. The agreement a client signs before a visit is kept by
--    the server (_shared/agreement.js) and is NOT changed by this column.
--
-- 2. sub_my_hosts() (migration 048) hands an approved subcontractor the
--    business details their reports print. It now hands them the business's
--    terms too, so a subcontractor's report prints the same terms as the
--    business's own. Redefined exactly as the live definition (read 4 Dec
--    2026), with 'reportTerms' added for an active subcontractor only.
--
-- Part B (client records: contacts-import.js, contacts-import-ui.js,
-- clients-ui.js, followups.js):
--
-- 3. clients.contact_type (text, '' = not set). Owner, Agent / property
--    manager, Builder, Strata, Business or Other ('owner', 'agent',
--    'builder', 'strata', 'business', 'other'), set by hand on the client or
--    by a contact import, shown on the client and in the client list.
--
-- 4. clients.last_service_at and clients.next_due_at (bigint, ms). The dates
--    a contact import brings from the old system: shown on the client, and
--    the next due date listed in Follow-ups like any due customer until
--    Scope has a job for that client. THESE ARE NOT jobs.next_due_at. No
--    Edge Function and no database function reads them (checked 4 Dec 2026:
--    send-due-reminders, send-client-message, client-portal, portal-chat,
--    notify-technician and schedule-agent read jobs only; the one function
--    that reads clients, sharepoint-files, names its columns: id, name,
--    address; pg_cron is not installed). So an import can never make the
--    server send anything. Follow-ups never sends by itself (v210): a person
--    taps Call or Text, which opens their own phone.
--
-- 5. clients.import_batch and clients.import_ref (text). Which import made
--    the client ("imp-20261204-1530-ab12") and the row it came from (the
--    old system's own id, "id:F-1001", or a fingerprint of the row), so
--    running the same file again adds nobody twice and "Undo this import"
--    removes only that import's clients that still have no jobs. Undo is
--    the owner's (the existing delete rule: admin or creator).
--
-- 6. clients.follow_up (jsonb). The calls logged and snoozes set in
--    Follow-ups for a client who has no job yet ({ log: [{ at, outcome,
--    note }], snoozedUntil }), the same shape as jobs.follow_up (046).
--
-- The clients rules are unchanged: everyone in the business reads and writes
-- clients (029/042), only an admin or the person who made one deletes it
-- (050). The new columns are covered by the table's grants already; granted
-- again by column below so a missing grant can never read as an RLS fault.
--
-- Nothing here sends anything. Additive and safe to run twice. The app keeps
-- working without it: the terms screen says saving needs a server update and
-- reports print Scope's built-in wording; the contact import says plainly
-- that contact types, dates and the import's label stay on the device that
-- imported them until this is applied (names, phones, emails and addresses
-- are saved for everyone either way). Apply this BEFORE the v214 app goes
-- live. Grants are explicit, although the table-level grants already cover
-- new columns: a missing GRANT once read as "permission denied" (42501) for a
-- morning (009).

-- --------------------------------------------- A1. the business's terms ---
alter table public.organisations add column if not exists report_terms jsonb;

-- The shape, as a function so the check can look at every text: an object;
-- "texts", when there, an object whose every value is a string of at most
-- 15,000 characters. Pure (immutable), reads nothing but its argument.
create or replace function public.report_terms_shape_ok(t jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select t is null or (
    jsonb_typeof(t) = 'object'
    and octet_length(t::text) <= 262144
    and case
      when not (t ? 'texts') then true
      when jsonb_typeof(t -> 'texts') <> 'object' then false
      else coalesce((select bool_and(jsonb_typeof(e.value) = 'string' and char_length(e.value #>> '{}') <= 15000)
                     from jsonb_each(t -> 'texts') e), true)
    end
  );
$$;
-- v214 review: closed to signed-out callers like every other function here
-- (a new function can be run by PUBLIC until that is taken away). Owners
-- still save, as signed-in users keep their grant.
revoke execute on function public.report_terms_shape_ok(jsonb) from public, anon;
grant execute on function public.report_terms_shape_ok(jsonb) to authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organisations_report_terms_shape') then
    alter table public.organisations
      add constraint organisations_report_terms_shape
      check (public.report_terms_shape_ok(report_terms));
  end if;
end $$;

comment on column public.organisations.report_terms is
  'v214 (report-terms.js): the business''s own terms per kind of report, {v, texts: {kind: plain text}}. '
  'A missing kind prints Scope''s built-in wording. Printed escaped. A signed report keeps the terms it '
  'was signed with (reports.sections.signedTerms). Not the pre-visit agreement (_shared/agreement.js).';

grant select (report_terms), update (report_terms) on public.organisations to authenticated;
grant select (report_terms) on public.organisations to service_role;

-- ----------------------------- A2. a subcontractor prints the same terms ---
create or replace function public.sub_my_hosts()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'subId', s.id,
    'orgId', s.org_id,
    'status', s.status,
    'business', case when s.status = 'active' then jsonb_build_object(
        'name', o.name, 'tradingName', o.trading_name, 'abn', o.abn,
        'licenceNumber', o.licence_number, 'phone', o.phone, 'email', o.email,
        'address', o.address, 'website', o.website, 'logoDataUrl', o.logo_data_url,
        'brandColour', o.brand_colour, 'reportTerms', o.report_terms)
      else jsonb_build_object('name', o.name, 'tradingName', o.trading_name) end,
    'me', jsonb_build_object(
        'email', s.email, 'fullName', s.full_name, 'businessName', s.business_name,
        'abn', s.abn, 'phone', s.phone,
        'licenceNumber', s.licence_number, 'licenceExpiry', s.licence_expiry,
        'insurer', s.insurer, 'insurancePolicy', s.insurance_policy,
        'insuranceExpiry', s.insurance_expiry),
    'agreementVersion', s.agreement_version,
    'agreementAcceptedAt', s.agreement_accepted_at,
    'appliedAt', s.applied_at
  ) order by s.applied_at), '[]'::jsonb)
  from public.subcontractors s
  join public.organisations o on o.id = s.org_id
  where s.user_id = auth.uid();
$$;

-- ------------------------------------------- B1. a client's contact type ---
alter table public.clients add column if not exists contact_type text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'clients_contact_type_known') then
    alter table public.clients
      add constraint clients_contact_type_known
      check (contact_type in ('', 'owner', 'agent', 'builder', 'strata', 'business', 'other'));
  end if;
end $$;

comment on column public.clients.contact_type is
  'v214: Owner, Agent / property manager, Builder, Strata, Business or Other (owner, agent, builder, strata, '
  'business, other); empty = not set. Set by hand or by a contact import.';

-- ------------------------ B2. dates from the old system, kept as history ---
-- Milliseconds, as every date in Scope. Between 1980 and 2100, so a slip in a
-- spreadsheet cannot store the year 20250. NOT read by anything that sends.
alter table public.clients add column if not exists last_service_at bigint;
alter table public.clients add column if not exists next_due_at bigint;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'clients_import_dates_sane') then
    alter table public.clients
      add constraint clients_import_dates_sane
      check ((last_service_at is null or last_service_at between 315532800000 and 4133980800000)
         and (next_due_at is null or next_due_at between 315532800000 and 4133980800000));
  end if;
end $$;

comment on column public.clients.last_service_at is
  'v214: last service date from the old system (contact import), ms. History only: nothing on the server reads it.';
comment on column public.clients.next_due_at is
  'v214: next due date from the old system (contact import), ms. Listed in Follow-ups until Scope has a job for '
  'the client. NOT jobs.next_due_at: no Edge Function or database function reads it, so it never sends anything.';

-- ----------------------------------------- B3. which import made a client ---
alter table public.clients add column if not exists import_batch text;
alter table public.clients add column if not exists import_ref text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'clients_import_label_sane') then
    alter table public.clients
      add constraint clients_import_label_sane
      check ((import_batch is null or char_length(import_batch) <= 60)
         and (import_ref is null or char_length(import_ref) <= 140));
  end if;
end $$;

create index if not exists clients_import_batch_idx
  on public.clients(org_id, import_batch) where import_batch is not null;

comment on column public.clients.import_batch is
  'v214: the contact import that made this client (imp-YYYYMMDD-HHMM-xxxx), for "Undo this import". Null = not imported.';
comment on column public.clients.import_ref is
  'v214: the row it came from: id:<the old system''s own id>, or row:<fingerprint>, so the same file run again adds nobody twice.';

-- ------------------------------ B4. follow-ups for a client with no job ---
alter table public.clients add column if not exists follow_up jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'clients_follow_up_shape') then
    alter table public.clients
      add constraint clients_follow_up_shape
      check (follow_up is null or (jsonb_typeof(follow_up) = 'object' and octet_length(follow_up::text) <= 32768));
  end if;
end $$;

comment on column public.clients.follow_up is
  'v214: calls logged and snoozes set in Follow-ups for a client with no job yet: {log: [{at, outcome, note}], '
  'snoozedUntil}. The same shape as jobs.follow_up (046). Nothing reads it to send.';

-- Explicit, by column. The table's grants (029) already cover new columns;
-- said again so a missing grant can never pass for an RLS fault (009).
-- service_role keeps only the SELECT it has on the table: no Edge Function
-- reads these.
grant select (contact_type, last_service_at, next_due_at, import_batch, import_ref, follow_up),
      insert (contact_type, last_service_at, next_due_at, import_batch, import_ref, follow_up),
      update (contact_type, last_service_at, next_due_at, import_batch, import_ref, follow_up)
  on public.clients to authenticated;

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'organisations' and column_name = 'report_terms')               as terms_column,
  exists (select 1 from pg_constraint where conname = 'organisations_report_terms_shape')    as terms_check,
  has_column_privilege('authenticated', 'public.organisations', 'report_terms', 'UPDATE')   as owners_can_save,
  has_column_privilege('authenticated', 'public.organisations', 'report_terms', 'SELECT')   as team_can_read,
  position('reportTerms' in pg_get_functiondef('public.sub_my_hosts'::regproc)) > 0          as subcontractors_get_terms,
  (select count(*) from public.organisations where report_terms is not null)                as businesses_with_own_terms,
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'clients'
     and column_name in ('contact_type', 'last_service_at', 'next_due_at', 'import_batch', 'import_ref', 'follow_up')) = 6
                                                                                            as client_columns,
  (select count(*) from pg_constraint where conname in ('clients_contact_type_known', 'clients_import_dates_sane',
     'clients_import_label_sane', 'clients_follow_up_shape')) = 4                            as client_checks,
  has_column_privilege('authenticated', 'public.clients', 'contact_type', 'UPDATE')         as team_can_set_type,
  has_column_privilege('authenticated', 'public.clients', 'import_batch', 'INSERT')         as imports_can_label,
  (select count(*) from public.clients where import_batch is not null)                      as clients_from_imports;
