-- 085: batch 2 of the v244 audit fixes, first half (v246, 22 Dec 2026).
--
-- WHY. Tal asked for an audit of Scope on 22 Dec 2026 ("Audit this app"),
-- then said "yes go ahead with batch 1 and 2". Batch 1 was migration 084.
-- This file is the database part of batch 2's first half. Each part below
-- is its own section, says which audit item it is for, and is safe to run
-- twice. Nothing here changes how an existing business works unless its
-- section says so.
--
-- ===========================================================================
-- SECTION A. EACH BUSINESS SENDS AS ITSELF, WITH A RECORD AND A LIMIT
--            (audit PROD-1, SEC-8, OPS-7)
-- ===========================================================================
--
-- WHAT IT DOES, IN PLAIN WORDS.
--
--   A1. Five new settings on the business row, all the owner's to change in
--       Settings > Business details (the existing rule: only the owner writes
--       the business row; everyone in the business reads it):
--         sms_name        the name texts show as from, up to 11 letters,
--                         digits and spaces with at least one letter (what
--                         Australian carriers accept), used once Scope has
--                         approved it (section C). Blank: as before.
--         test_mode_on    this business's own test mode. Off for everyone.
--         test_emails     while it is on, the only addresses and mobiles
--         test_numbers    that get anything from Scope.
--         order_alerts_on email the office when a client orders online
--                         (audit OPS-7). On for every business.
--       Before this, test mode and the text sender were one setting for the
--       whole server: turning test mode on for one business stopped every
--       business's messages. The old server settings now apply only to the
--       first business on the project (the one they were set for), so it
--       sends exactly as it did; that part lives in the Edge Functions.
--
--   A2. send_log: one row for every email or text a Scope server function
--       sends, written by the server BEFORE it goes (audit SEC-8): which
--       business, which person (none for an automatic send), what kind,
--       email or text, how many people, the job id, and how it went. Never
--       the words, an address or a number. The owner can read their own
--       business's rows; nobody can write or change them from the app.
--       Kept 400 days.
--
--   A3. take_send(): the server's one way to record a send. It checks the
--       daily limits first, one send at a time per business, and refuses
--       with a reason the function turns into a sentence:
--         one person      200 people reached in the last 24 hours
--         one business    600 people reached in the last 24 hours
--       Automatic sends (the daily reminders, the new-order alert) count
--       against the business only. A minimum gap can be asked for (the
--       new-order alert asks for 5 minutes, so a burst of orders is one
--       email). Only the server's own key can run it.
--
-- Live before this: 2 businesses, no send log, no such columns.

-- ---------------------------------------------------------------- A1 ---
alter table public.organisations add column if not exists sms_name text not null default '';
alter table public.organisations add column if not exists test_mode_on boolean not null default false;
alter table public.organisations add column if not exists test_emails text not null default '';
alter table public.organisations add column if not exists test_numbers text not null default '';
alter table public.organisations add column if not exists order_alerts_on boolean not null default true;

alter table public.organisations drop constraint if exists organisations_sms_name_shape;
alter table public.organisations add constraint organisations_sms_name_shape
  check (sms_name = '' or (sms_name ~ '^[A-Za-z0-9 ]{1,11}$' and sms_name ~ '[A-Za-z]' and sms_name = btrim(sms_name)));
alter table public.organisations drop constraint if exists organisations_test_lists_size;
alter table public.organisations add constraint organisations_test_lists_size
  check (length(test_emails) <= 2000 and length(test_numbers) <= 1000);

-- The table's own grants already cover new columns (signed-in people read
-- and, by the owner-only row rule, write the row; the server reads it).
-- Said again column by column so it stays true if those grants are ever
-- narrowed to columns.
grant select (sms_name, test_mode_on, test_emails, test_numbers, order_alerts_on) on public.organisations to authenticated;
grant update (sms_name, test_mode_on, test_emails, test_numbers, order_alerts_on) on public.organisations to authenticated;
grant select (sms_name, test_mode_on, test_emails, test_numbers, order_alerts_on) on public.organisations to service_role;

-- ---------------------------------------------------------------- A2 ---
create table if not exists public.send_log (
  id          bigint generated always as identity primary key,
  org_id      uuid not null references public.organisations(id) on delete cascade,
  user_id     uuid,
  kind        text not null check (length(kind) between 1 and 40),
  channel     text not null check (channel in ('email', 'sms')),
  recipients  integer not null check (recipients between 1 and 50),
  job_id      text check (job_id is null or length(job_id) <= 200),
  automatic   boolean not null default false,
  outcome     text not null default 'reserved' check (outcome in ('reserved', 'sent', 'partial', 'failed')),
  created_at  timestamptz not null default now()
);
create index if not exists send_log_org_at_idx on public.send_log (org_id, created_at desc);
create index if not exists send_log_user_at_idx on public.send_log (user_id, created_at desc) where user_id is not null;
alter table public.send_log enable row level security;

revoke all on public.send_log from public, anon, authenticated, service_role;
grant select on public.send_log to authenticated;
grant select on public.send_log to service_role;
grant update (outcome) on public.send_log to service_role;

drop policy if exists "owners read their business's send log" on public.send_log;
create policy "owners read their business's send log" on public.send_log
  for select to authenticated
  using (public.is_admin() and org_id = public.my_org_id());

-- How it went is written once: a row that says sent, partial or failed
-- keeps saying it.
create or replace function public.send_log_keep()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if old.outcome <> 'reserved' then
    new.outcome := old.outcome;
  end if;
  return new;
end
$$;
revoke execute on function public.send_log_keep() from public, anon, authenticated;
drop trigger if exists send_log_keep on public.send_log;
create trigger send_log_keep
  before update on public.send_log
  for each row execute function public.send_log_keep();

-- ---------------------------------------------------------------- A3 ---
create or replace function public.take_send(
  p_org uuid, p_user uuid, p_kind text, p_channel text, p_count integer,
  p_job text default null, p_automatic boolean default false, p_gap_minutes integer default 0)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  per_user  constant integer := 200;
  per_org   constant integer := 600;
  org_used  integer;
  user_used integer;
  new_id    bigint;
begin
  if p_org is null or not exists (select 1 from public.organisations o where o.id = p_org) then
    return jsonb_build_object('allowed', false, 'reason', 'no-business');
  end if;
  if p_count is null or p_count < 1 or p_count > 50 then
    return jsonb_build_object('allowed', false, 'reason', 'count');
  end if;
  if p_channel is null or p_channel not in ('email', 'sms') then
    return jsonb_build_object('allowed', false, 'reason', 'channel');
  end if;
  if coalesce(btrim(p_kind), '') = '' or length(p_kind) > 40 then
    return jsonb_build_object('allowed', false, 'reason', 'kind');
  end if;

  -- One send at a time per business, so two at once cannot both slip under.
  perform pg_advisory_xact_lock(hashtextextended('take_send:' || p_org::text, 0));

  if coalesce(p_gap_minutes, 0) > 0 and exists (
    select 1 from public.send_log s
     where s.org_id = p_org and s.kind = p_kind
       and s.created_at > now() - make_interval(mins => least(p_gap_minutes, 1440))) then
    return jsonb_build_object('allowed', false, 'reason', 'too-soon');
  end if;

  select coalesce(sum(s.recipients), 0) into org_used
    from public.send_log s
   where s.org_id = p_org and s.created_at > now() - interval '24 hours';
  if org_used + p_count > per_org then
    return jsonb_build_object('allowed', false, 'reason', 'business', 'limit', per_org);
  end if;

  if p_user is not null and not coalesce(p_automatic, false) then
    select coalesce(sum(s.recipients), 0) into user_used
      from public.send_log s
     where s.user_id = p_user and not s.automatic and s.created_at > now() - interval '24 hours';
    if user_used + p_count > per_user then
      return jsonb_build_object('allowed', false, 'reason', 'user', 'limit', per_user);
    end if;
  end if;

  insert into public.send_log (org_id, user_id, kind, channel, recipients, job_id, automatic)
  values (p_org, p_user, btrim(p_kind), p_channel, p_count, left(p_job, 200), coalesce(p_automatic, false))
  returning id into new_id;

  -- Housekeeping: 400 days.
  delete from public.send_log s where s.org_id = p_org and s.created_at < now() - interval '400 days';

  return jsonb_build_object('allowed', true, 'id', new_id, 'used', org_used + p_count, 'limit', per_org);
end
$$;
revoke execute on function public.take_send(uuid, uuid, text, text, integer, text, boolean, integer) from public, anon, authenticated;
grant execute on function public.take_send(uuid, uuid, text, text, integer, text, boolean, integer) to service_role;

-- ============================================================ (end of A) ===

-- ===========================================================================
-- SECTION B. A NEW BUSINESS IS READY FOR ITS OWN CLIENTS
--            (audit PROD-2, PROD-7, PROD-14)
-- ===========================================================================
--
-- WHAT IT DOES, IN PLAIN WORDS.
--
--   B1. (PROD-2) GST and how clients pay, on the business row, the owner's
--       to change in Settings > Business details (the existing rule: only
--       the owner writes the business row; everyone in it reads it):
--         gst_registered      whether new invoices and quotes add GST. Both
--                             businesses there now get true (what every
--                             invoice did until now); a business made from
--                             now on starts with false and says so in
--                             Settings (a sole trader is often not
--                             registered). An invoice is only called a
--                             "Tax Invoice" when the business's ABN is a
--                             real one; that rule is in the app and in
--                             send-report-email.
--         pay_bsb, pay_account_name, pay_account_number
--                             a bank account to pay into ('' for none; both
--                             the BSB and the number, or neither)
--         pay_note            the business's own words (a PayID, "call to
--                             pay by card"), up to 200 characters
--         pay_terms_days      days clients have to pay, 0 to 120, 14 as
--                             before. Sets the due date of a new invoice.
--       Printed on the invoice, in the invoice email and on the client page.
--
--   B2. (PROD-7) A business made from now on starts with Invoices, Enquiries
--       and Follow-ups switched ON, and Referrals, Safety statements, the SOP
--       library, the Station register, Business figures and the Booking
--       assistant off. It used to start with all nine off. Only the
--       column's default changes: no business there now is touched.
--
--   B3. (PROD-14) On the two inspection reports (AS 4349.3 and AS 3660.2),
--       clauses 1, 2, 2a, 5 and 6 of the terms stay: the nature and scope of
--       the inspection, the non-invasive limitation, the limitations, and the
--       notice about photos and software, word for word. The owner can put
--       words of their own before or after them, not inside them. A save of report_terms without one of them, word
--       for word (spaces aside), is refused (23514, "a locked clause is
--       missing"). Terms already saved are not checked again until they are
--       changed; none are saved live today. The app holds the same rule and
--       prints a missing one back in (report-terms.js).
--
-- Live before this: 2 businesses, parts_off empty for both, report_terms
-- null for both, no such payment columns.

-- ---------------------------------------------------------------- B1 ---
-- Added true, so the businesses there now keep adding GST as they always
-- have; then the default for a business made from now on is false.
do $b1$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'organisations' and column_name = 'gst_registered'
  ) then
    alter table public.organisations add column gst_registered boolean not null default true;
  end if;
end
$b1$;
alter table public.organisations alter column gst_registered set default false;
alter table public.organisations add column if not exists pay_bsb text not null default '';
alter table public.organisations add column if not exists pay_account_name text not null default '';
alter table public.organisations add column if not exists pay_account_number text not null default '';
alter table public.organisations add column if not exists pay_note text not null default '';
alter table public.organisations add column if not exists pay_terms_days integer not null default 14;

alter table public.organisations drop constraint if exists organisations_pay_shape;
alter table public.organisations add constraint organisations_pay_shape
  check ((pay_bsb = '' or pay_bsb ~ '^[0-9]{3}-[0-9]{3}$')
     and (pay_account_number = '' or pay_account_number ~ '^[0-9]{5,10}$')
     and ((pay_bsb = '') = (pay_account_number = ''))
     and (pay_account_name = '' or pay_bsb <> '')
     and length(pay_account_name) <= 100
     and length(pay_note) <= 200
     and pay_terms_days between 0 and 120);

-- Column by column, as section A: signed-in people read them (the app
-- prints them), and the owner writes them through the row rule; the server
-- reads them for the invoice email and the client page.
grant select (gst_registered, pay_bsb, pay_account_name, pay_account_number, pay_note, pay_terms_days) on public.organisations to authenticated;
grant update (gst_registered, pay_bsb, pay_account_name, pay_account_number, pay_note, pay_terms_days) on public.organisations to authenticated;
grant select (gst_registered, pay_bsb, pay_account_name, pay_account_number, pay_note, pay_terms_days) on public.organisations to service_role;

-- ---------------------------------------------------------------- B2 ---
alter table public.organisations alter column parts_off
  set default array['referrals', 'swms', 'sops', 'stations', 'figures', 'assistant']::text[];

-- ---------------------------------------------------------------- B3 ---
-- The clauses as Scope prints them (report-print.js, as plain text: the
-- same text report-terms.js compares). A suite test checks this list
-- against the app's wording, so the two cannot drift apart.
create or replace function public.organisations_terms_keep()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  c   record;
  own text;
begin
  if new.report_terms is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.report_terms is not distinct from old.report_terms then
    return new;
  end if;
  if jsonb_typeof(new.report_terms) <> 'object' or jsonb_typeof(new.report_terms -> 'texts') is distinct from 'object' then
    return new;
  end if;
  for c in
    select v.kind, v.num, v.body from (values
      ('inspection_4349', '1', '1. Nature of the Inspection. This Report does not conclusively determine that the Property is free of timber pests or damage caused by timber pests. The Inspection undertaken was a Non-Invasive, visual Inspection of the Property carried out in accordance with AS 4349.3-2010 (Inspection of buildings — Timber pest inspections), using the inspection methodology of AS 3660.2-2017 where it applies to termite management in and around existing buildings. Use of and reliance upon this Report is solely at the reader''s own risk, and only the Client (not any third party) may rely on it.'),
      ('inspection_4349', '2', '2. Scope and exclusions. This Inspection covers the four timber pest categories within the scope of AS 4349.3-2010: subterranean termites, dampwood termites, borers of seasoned timber, and wood decay fungi. Drywood termites and mould are outside the scope of that Standard. Where evidence of drywood termites or any other pest outside scope is observed, it is noted in the Report as a courtesy (duty to warn), and a specific inspection by a suitably qualified provider is recommended.'),
      ('inspection_4349', '2a', '2a. Non-invasive limitation. No part of the Inspection involved cutting into, dismantling, or removing any part of the building, its linings, coverings or insulation, and furniture and stored articles were not moved. Timber pest activity and damage may be concealed behind or within any of these and remain undetectable by a non-invasive inspection.'),
      ('inspection_4349', '5', '5. Limitations. The Inspection did not include areas that were inaccessible, obstructed, restricted, or deemed unsafe at the time of Inspection (see "Areas We Were Unable to Inspect"). Non-detectable Termite activity and damage may be present at the Property despite this Inspection.'),
      ('inspection_4349', '6', '6. Photographs, records and software. The Inspection Provider takes photographs (and, where it helps, video) of the Property during the Inspection. Photographs, the Report and the Client''s details are stored securely and kept for at least three years, and are not shared outside the Inspection Provider except as the law requires or the Client asks. Software, including artificial intelligence, may read the photographs to help draft the Report; a licensed technician checks and approves every finding before the Report is issued.'),
      ('inspection_3660', '1', '1. Nature of the Inspection. This Report does not conclusively determine that the Property is free of termites or damage caused by termites. The Inspection undertaken was a Non-Invasive, visual termite inspection of the Property carried out in accordance with AS 3660.2-2017 (Termite management — In and around existing buildings and structures — Guidelines). Use of and reliance upon this Report is solely at the reader''s own risk, and only the Client (not any third party) may rely on it.'),
      ('inspection_3660', '2', '2. Scope and exclusions. This Inspection is for subterranean termites, evidence of their activity or damage, and conditions that make termite attack more likely. Borers of seasoned timber, wood decay fungi and dampwood termites are outside the scope of AS 3660.2-2017; where they were seen they are noted in this Report as additional findings, as a courtesy. A full timber pest inspection in accordance with AS 4349.3-2010 is available on request. Drywood termites and mould are also outside scope; where evidence of them or of any other pest is observed, it is noted (duty to warn) and a specific inspection by a suitably qualified provider is recommended.'),
      ('inspection_3660', '2a', '2a. Non-invasive limitation. No part of the Inspection involved cutting into, dismantling, or removing any part of the building, its linings, coverings or insulation, and furniture and stored articles were not moved. Timber pest activity and damage may be concealed behind or within any of these and remain undetectable by a non-invasive inspection.'),
      ('inspection_3660', '5', '5. Limitations. The Inspection did not include areas that were inaccessible, obstructed, restricted, or deemed unsafe at the time of Inspection (see "Areas We Were Unable to Inspect"). Non-detectable Termite activity and damage may be present at the Property despite this Inspection.'),
      ('inspection_3660', '6', '6. Photographs, records and software. The Inspection Provider takes photographs (and, where it helps, video) of the Property during the Inspection. Photographs, the Report and the Client''s details are stored securely and kept for at least three years, and are not shared outside the Inspection Provider except as the law requires or the Client asks. Software, including artificial intelligence, may read the photographs to help draft the Report; a licensed technician checks and approves every finding before the Report is issued.')
    ) as v(kind, num, body)
  loop
    -- Not a text of its own (blank or not there): Scope's wording prints.
    if jsonb_typeof(new.report_terms -> 'texts' -> c.kind) is distinct from 'string' then
      continue;
    end if;
    own := btrim(regexp_replace(translate(new.report_terms -> 'texts' ->> c.kind, chr(160), ' '), '\s+', ' ', 'g'));
    if own = '' then
      continue;
    end if;
    if position(btrim(regexp_replace(c.body, '\s+', ' ', 'g')) in own) = 0 then
      raise exception 'report terms: a locked clause is missing (% clause %)', c.kind, c.num
        using errcode = '23514';
    end if;
  end loop;
  return new;
end
$$;
revoke execute on function public.organisations_terms_keep() from public, anon, authenticated;
drop trigger if exists organisations_terms_keep on public.organisations;
create trigger organisations_terms_keep
  before insert or update of report_terms on public.organisations
  for each row execute function public.organisations_terms_keep();

-- ============================================================ (end of B) ===

-- ===========================================================================
-- SECTION C. WHAT AN OWNER CANNOT CHANGE ON THEIR BUSINESS ROW
--            (v246 review R1-1 and R1-2, on sections A and B)
-- ===========================================================================
--
-- WHAT IT DOES, IN PLAIN WORDS.
--
--   C1. (R1-1) When a business was made (created_at) never changes. The old
--       server settings (the first business's text sender, names and
--       details) and the SharePoint connection go to the business made
--       first, and the owner-only row rule let any owner rewrite every
--       column of their own row, this one included: backdate it and become
--       "the first business". Now every update keeps it as it was.
--
--   C2. (R1-2) The name a business's texts come from is approved by Scope
--       before it is used. The owner asks for one in Settings (sms_name, as
--       section A); Scope support registers it on the platform's one text
--       account and copies it into sms_name_approved, which only the server
--       side can write (the SQL editor, or the server's own key). The Edge
--       Functions send a name only when the two match (business.js
--       smsFromRow): an unregistered sender is refused by the carriers, and
--       an unchecked one could be another business's or a bank's. No two
--       businesses can be approved for the same name.
--       To approve, after registering it on the text account:
--         update public.organisations set sms_name_approved = sms_name
--          where id = '<the business id>';
--
--   C3. (R1-2) No business can take another business's name. Emails go out
--       with the business's own name in front of the platform's address,
--       and create_business only checked the name when a business was made.
--       A signed-in owner who renames their business (registered or
--       trading name) to the name another business on Scope uses, or its
--       registered name, is refused (23505, "business name: another
--       business on Scope uses that name"). Live today: no two businesses
--       share a name.
--
-- One trigger does all three (organisations_keep_fixed). It runs with the
-- owner's rights of this file so it can see the other businesses' names,
-- which the row rules hide from a signed-in owner; it tells a signed-in
-- person (the app) from the server by the role the request came in as.

-- ---------------------------------------------------------------- C2 ---
alter table public.organisations add column if not exists sms_name_approved text not null default '';
alter table public.organisations drop constraint if exists organisations_sms_name_approved_shape;
alter table public.organisations add constraint organisations_sms_name_approved_shape
  check (sms_name_approved = '' or (sms_name_approved ~ '^[A-Za-z0-9 ]{1,11}$' and sms_name_approved ~ '[A-Za-z]'
         and sms_name_approved = btrim(sms_name_approved)));
create unique index if not exists organisations_sms_name_approved_once
  on public.organisations (lower(sms_name_approved)) where sms_name_approved <> '';
-- Read by everyone in the business (Settings says whether it is approved)
-- and by the server. Written only by the server side: the table-wide update
-- grant the owner-only row rule rests on cannot be narrowed by a column
-- revoke, so the trigger below puts back any change a signed-in person makes.
grant select (sms_name_approved) on public.organisations to authenticated;
grant select (sms_name_approved), update (sms_name_approved) on public.organisations to service_role;

-- ------------------------------------------------------------ C1, C3 ---
create or replace function public.organisations_keep_fixed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  claims  text := nullif(current_setting('request.jwt.claims', true), '');
  via_app boolean;
  shown   text;
  legal   text;
  renamed boolean := false;
begin
  -- A signed-in or signed-out person through the app (not the server's own
  -- key, not the SQL editor). Read from the request, since inside this
  -- function the current user is the function's owner.
  via_app := coalesce(current_setting('role', true), '') in ('authenticated', 'anon')
          or coalesce((claims::jsonb) ->> 'role', '') in ('authenticated', 'anon');

  if tg_op = 'UPDATE' then
    -- C1: for everyone.
    new.created_at := old.created_at;
    -- C2: only the server side approves a text sender name.
    if via_app then
      new.sms_name_approved := old.sms_name_approved;
    end if;
  elsif via_app then
    new.sms_name_approved := '';
  end if;

  -- C3: a name another business uses, when a person through the app
  -- changes theirs. Compared as clients see it (trading name, else the
  -- registered name) and as registered, capitals and spaces aside.
  if via_app then
    if tg_op = 'INSERT' then
      renamed := true;
    else
      renamed := new.name is distinct from old.name or new.trading_name is distinct from old.trading_name;
    end if;
  end if;
  if renamed then
    shown := lower(btrim(coalesce(nullif(btrim(new.trading_name), ''), new.name, '')));
    legal := lower(btrim(coalesce(new.name, '')));
    if exists (
      select 1 from public.organisations o
       where o.id <> new.id
         and (lower(btrim(coalesce(nullif(btrim(o.trading_name), ''), o.name, ''))) in (shown, legal)
              or lower(btrim(coalesce(o.name, ''))) in (shown, legal))
         and (shown <> '' or legal <> '')) then
      raise exception 'business name: another business on Scope uses that name'
        using errcode = '23505';
    end if;
  end if;
  return new;
end
$$;
revoke execute on function public.organisations_keep_fixed() from public, anon, authenticated;
drop trigger if exists organisations_keep_fixed on public.organisations;
create trigger organisations_keep_fixed
  before insert or update on public.organisations
  for each row execute function public.organisations_keep_fixed();

-- ============================================================ (end of C) ===

-- --------------------------------------------------------------- check ---
-- Read only. One row of named answers; every one should be true (the
-- counts are for reading).
select
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'organisations'
     and column_name in ('sms_name', 'test_mode_on', 'test_emails', 'test_numbers', 'order_alerts_on')) = 5       as a_sending_columns,
  exists (select 1 from pg_constraint where conname = 'organisations_sms_name_shape')
    and exists (select 1 from pg_constraint where conname = 'organisations_test_lists_size')                     as a_sending_checks,
  not exists (select 1 from public.organisations where test_mode_on or sms_name <> '' or not order_alerts_on)    as a_businesses_as_before,
  to_regclass('public.send_log') is not null
    and (select relrowsecurity from pg_class where oid = 'public.send_log'::regclass)                            as a_send_log,
  not has_table_privilege('authenticated', 'public.send_log', 'INSERT')
    and not has_table_privilege('authenticated', 'public.send_log', 'UPDATE')
    and not has_table_privilege('authenticated', 'public.send_log', 'DELETE')
    and has_table_privilege('authenticated', 'public.send_log', 'SELECT')
    and not has_table_privilege('anon', 'public.send_log', 'SELECT')                                              as a_send_log_read_only,
  not has_function_privilege('anon', 'public.take_send(uuid, uuid, text, text, integer, text, boolean, integer)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.take_send(uuid, uuid, text, text, integer, text, boolean, integer)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.take_send(uuid, uuid, text, text, integer, text, boolean, integer)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.send_log_keep()', 'EXECUTE')                         as a_functions_closed,
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'organisations'
     and column_name in ('gst_registered', 'pay_bsb', 'pay_account_name', 'pay_account_number', 'pay_note', 'pay_terms_days')) = 6 as b_payment_columns,
  exists (select 1 from pg_constraint where conname = 'organisations_pay_shape')                                 as b_payment_check,
  not exists (select 1 from public.organisations where not gst_registered or pay_bsb <> '' or pay_note <> '' or pay_terms_days <> 14)
                                                                                                                 as b_businesses_as_before,
  (select column_default from information_schema.columns where table_schema = 'public' and table_name = 'organisations'
     and column_name = 'gst_registered') = 'false'                                                                as b_new_business_no_gst,
  (select column_default from information_schema.columns where table_schema = 'public' and table_name = 'organisations'
     and column_name = 'parts_off') like '%referrals%' and (select column_default from information_schema.columns
     where table_schema = 'public' and table_name = 'organisations' and column_name = 'parts_off') not like '%invoices%'
                                                                                                                 as b_new_business_parts,
  exists (select 1 from pg_trigger where tgname = 'organisations_terms_keep' and tgrelid = 'public.organisations'::regclass)
    and not has_function_privilege('authenticated', 'public.organisations_terms_keep()', 'EXECUTE')              as b_terms_locked,
  exists (select 1 from pg_trigger where tgname = 'organisations_keep_fixed' and tgrelid = 'public.organisations'::regclass)
    and not has_function_privilege('authenticated', 'public.organisations_keep_fixed()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.organisations_keep_fixed()', 'EXECUTE')                       as c_row_kept,
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'organisations'
     and column_name = 'sms_name_approved')
    and exists (select 1 from pg_indexes where indexname = 'organisations_sms_name_approved_once')
    and not exists (select 1 from public.organisations where sms_name_approved <> '')                            as c_sender_needs_approval,
  not exists (select 1 from public.organisations a join public.organisations o on o.id <> a.id
     and lower(btrim(coalesce(nullif(btrim(o.trading_name), ''), o.name, ''))) = lower(btrim(coalesce(nullif(btrim(a.trading_name), ''), a.name, ''))))
                                                                                                                 as c_names_distinct,
  (select count(*) from public.organisations where report_terms is not null)                                     as businesses_with_own_terms,
  (select count(*) from public.organisations)                                                                    as businesses_now,
  (select count(*) from public.send_log)                                                                         as send_log_rows_now;
