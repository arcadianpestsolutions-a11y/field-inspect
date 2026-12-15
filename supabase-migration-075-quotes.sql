-- 075: stand-alone quotes (v230, 16 Dec 2026).
--
-- WHY. Tal, 15 Dec 2026, step 2 of the launch plan: "quotes". His to-do
-- list (item 1.8): "Stand-alone quotes for general pest and other work,
-- quote accepted -> job booked". Until now a quote lived only inside the
-- termite Action Plan (plan-options.js, accepted through client_access and
-- client_acceptances, migrations 027 and 030). That path is NOT touched here.
--
-- HOW THE APP USES IT (quotes.js, quotes-ui.js).
--   A quote is its own document: a client, a location, lines (services,
--   products, free lines; GST per line exactly as an invoice), a "valid
--   until" date, notes and terms. It is numbered Q-0001 from its OWN counter
--   (public.quote_counters below), never the invoice counter. It is never a
--   tax invoice, is never sent to Xero or Square and is never money owed:
--   it is not in public.invoices at all.
--   Sending keeps a copy of exactly what was sent (sent_copies, one per
--   revision). A change after sending is a new revision once it is sent
--   again; the client's page always shows the last copy sent.
--   The client opens portal.html?q=<link_token> and accepts (typing their
--   name) or declines (with an optional reason). Only the client-portal
--   Edge Function (service_role) writes that answer, into client_response.
--   An answer the office takes by phone goes in office_response.
--   Accepted -> the office books a job from it (booked_job_id).
--
-- 1. public.quotes, synced like invoices and leads (sync.js SyncQuotes).
--    Never deleted: a draft thrown away is marked removed (removed_at), so
--    no deletion marker is needed and migration 070's list of tables that
--    take markers (can_mark_deleted) is NOT changed. No grant to delete.
--
-- 2. Walled per business, like every table since 042. The owner (admin) has
--    every quote of the business. A technician has the quotes they made and
--    the quotes on jobs that are theirs (owns_job, as 057's invoice rule),
--    and may add or change only their own, and only while the owner lets
--    them make quotes (the new permission "makeQuotes", on by default, the
--    same switch as the app's permissions.js). A subcontractor has no
--    user_roles row (048): my_org_id() is null and they see none.
--
-- 3. What never changes once written (trigger quotes_keep, for the app's
--    logins): the business, who made it and when; a number once given;
--    every copy already sent (sent_copies only ever grows: what the client
--    was sent is kept); and client_response, which only the client-portal
--    function writes. Once booked, the job it was booked as; and an answer
--    the office took is never emptied by a phone that had not heard of it
--    (a newer one still replaces it). Kept quietly rather than refused, so
--    a phone holding a stale copy is not stuck retrying it.
--
-- 4. public.next_quote_number(): Q-0001 onwards per business, above every
--    number the business has used. Its own table; the invoice counter
--    (057) is not read or written.
--
-- 5. The permission. public.team_permission_defaults() is made again with
--    "makeQuotes": true added (062/063's shape), and the check on
--    user_roles.permissions is made again so the owner can switch it on the
--    Team screen. invoiceUnassigned and takeUnassigned are unchanged. No row
--    is changed.
--
-- What reads it: the app, the client-portal function (one quote, by its
-- link token, service_role) and send-report-email (the caller's own quote,
-- to put its link in the email). Nothing here sends anything to anyone.
--
-- UNTIL THIS IS APPLIED the v230 app keeps working: quotes stay on the
-- device they were made on and are sent up by themselves at the first sync
-- once the table exists. Their emails go without the online Accept link,
-- and a link opened meanwhile says online quotes are not available yet.
--
-- Additive only: new tables, functions, rules, a trigger and grants, and the
-- permission list redefined with one more key. No existing table, row or
-- rule changes: invoices, reports, the chemical register, the 050 and
-- 064-067 locks and client_access / client_acceptances are untouched. Safe
-- to run twice (if not exists, drop ... if exists before each create). Can
-- be tried first inside begin; ... rollback; to see the check at the end.

-- ------------------------------------------------------------- the table ---
create table if not exists public.quotes (
  id                 text primary key,
  org_id             uuid references public.organisations(id) on delete cascade,
  number             text not null default '',
  client_id          text,
  client_name        text not null default '',
  client_email       text not null default '',
  client_phone       text not null default '',
  site_id            text not null default '',
  property_address   text not null default '',
  lead_id            text,
  from_job_id        text,
  booked_job_id      text,
  booked_at          bigint,
  line_items         jsonb not null default '[]'::jsonb,
  gst_registered     boolean not null default true,
  issue_date         date,
  valid_until        date,
  notes              text not null default '',
  terms              text not null default '',
  -- What was sent, one entry per revision, oldest first. Only ever grows.
  sent_copies        jsonb not null default '[]'::jsonb,
  -- The client's own page (portal.html?q=...). 64 hex characters.
  link_token         text,
  link_expires_at    bigint,
  -- { kind: 'accepted' | 'declined', name, reason, at, revision }:
  -- written only by the client-portal function.
  client_response    jsonb,
  -- The same, taken by the office (a phone call): { ..., byEmail }.
  office_response    jsonb,
  -- Chasing a quiet quote: { count, lastAt, snoozedUntil }.
  chase              jsonb not null default '{}'::jsonb,
  -- The last email: the provider's id, when, and who it went to.
  email_provider_id  text,
  emailed_at         bigint,
  created_by         uuid default auth.uid(),
  created_by_email   text not null default '',
  created_at         bigint not null,
  updated_at         bigint not null,
  removed_at         bigint,
  removed_by_email   text not null default ''
);

-- The database stamps the business, not the app (as 023, 026, 074).
alter table public.quotes alter column org_id set default public.my_org_id();

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'quotes_text_lengths') then
    alter table public.quotes add constraint quotes_text_lengths
      check (char_length(id) <= 80
         and char_length(number) <= 20
         and char_length(client_name) <= 200
         and char_length(client_email) <= 320
         and char_length(client_phone) <= 40
         and char_length(site_id) <= 80
         and char_length(property_address) <= 300
         and char_length(notes) <= 4000
         and char_length(terms) <= 4000
         and char_length(created_by_email) <= 320
         and char_length(removed_by_email) <= 320);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'quotes_number_shape') then
    alter table public.quotes add constraint quotes_number_shape
      check (number = '' or number ~ '^Q-[0-9]{4,9}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'quotes_json_shapes') then
    alter table public.quotes add constraint quotes_json_shapes
      check (jsonb_typeof(line_items) = 'array' and octet_length(line_items::text) <= 65536
         and jsonb_typeof(sent_copies) = 'array' and octet_length(sent_copies::text) <= 524288
         and jsonb_typeof(chase) = 'object' and octet_length(chase::text) <= 2048
         and (client_response is null or (jsonb_typeof(client_response) = 'object' and octet_length(client_response::text) <= 4096))
         and (office_response is null or (jsonb_typeof(office_response) = 'object' and octet_length(office_response::text) <= 4096)));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'quotes_link_token_shape') then
    alter table public.quotes add constraint quotes_link_token_shape
      check (link_token is null or link_token ~ '^[a-f0-9]{64}$');
  end if;
end $$;

create index if not exists quotes_org_idx      on public.quotes(org_id);
create index if not exists quotes_updated_idx  on public.quotes(updated_at);
create index if not exists quotes_client_idx   on public.quotes(org_id, client_id);
create unique index if not exists quotes_link_token_unique on public.quotes(link_token) where link_token is not null;
create unique index if not exists quotes_org_number_unique on public.quotes(org_id, number) where number <> '';

comment on table public.quotes is
  'v230: stand-alone quotes (quotes.js). Its own Q- number series, never an invoice, never in Xero or Square, never '
  'money owed. sent_copies keeps exactly what was sent, per revision. client_response is written only by the '
  'client-portal function. Never deleted: removed_at marks a draft thrown away.';

-- --------------------------------------------- who may see and change it ---
-- Security definer so the rules below can ask it without running into the
-- rules on jobs and user_roles; it answers only for the caller.
create or replace function public.tech_may_see_quote(p_created_by uuid, p_from_job text, p_booked_job text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (
    select 1
      from public.user_roles r
     where r.user_id = auth.uid()
       and r.role = 'technician'
       and r.org_id is not null
       and (
         p_created_by = auth.uid()
         or exists (select 1 from public.jobs j
                     where j.org_id = r.org_id
                       and j.id in (coalesce(p_from_job, ''), coalesce(p_booked_job, ''))
                       and public.owns_job(j.assigned_to))
       )
  );
$fn$;

comment on function public.tech_may_see_quote(uuid, text, text) is
  'True when the caller is a technician of the business and the quote is theirs: made by them, or on a job that is '
  'theirs by owns_job(). Used by the quote rules (075).';

revoke all on function public.tech_may_see_quote(uuid, text, text) from public, anon;
grant execute on function public.tech_may_see_quote(uuid, text, text) to authenticated;

-- -------------------------------------------- who and what never changes ---
-- Security definer, so who is writing is read from the API's own claims, as
-- 057's invoices_guard_number does: the app's logins are 'authenticated' and
-- 'anon'. The client-portal function ('service_role') and SQL run by hand
-- are not held back, and only they may write client_response.
create or replace function public.quotes_keep()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  claims  text := nullif(current_setting('request.jwt.claims', true), '');
  caller  text;
  who     text;
  old_n   integer;
  extra   jsonb;
begin
  caller := coalesce(case when claims is not null then claims::jsonb ->> 'role' end,
                     nullif(current_setting('request.jwt.claim.role', true), ''), '');
  who := nullif(lower(coalesce(case when claims is not null then claims::jsonb ->> 'email' end, '')), '');
  if caller not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if auth.uid() is not null then new.created_by := auth.uid(); end if;
    if who is not null then new.created_by_email := who; end if;
    -- An answer from the client arrives only through the portal function.
    new.client_response := null;
    return new;
  end if;
  new.org_id := old.org_id;
  new.created_by := old.created_by;
  new.created_by_email := old.created_by_email;
  new.created_at := old.created_at;
  new.client_response := old.client_response;
  if coalesce(old.number, '') <> '' then
    new.number := old.number;
  end if;
  if old.link_token is not null then
    new.link_token := old.link_token;
  end if;
  -- What was sent stays: the copies already kept, then any new ones.
  old_n := jsonb_array_length(coalesce(old.sent_copies, '[]'::jsonb));
  if jsonb_typeof(new.sent_copies) is distinct from 'array'
     or jsonb_array_length(new.sent_copies) < old_n then
    new.sent_copies := old.sent_copies;
  else
    select coalesce(jsonb_agg(e.value order by e.ord), '[]'::jsonb) into extra
      from jsonb_array_elements(new.sent_copies) with ordinality as e(value, ord)
     where e.ord > old_n;
    new.sent_copies := coalesce(old.sent_copies, '[]'::jsonb) || extra;
  end if;
  -- Booked stays booked, and an answer the office took stays (v230 review
  -- R1-4): a phone holding a copy from before either was saved sends both
  -- as empty, and must not undo them (a second "book it", a second job).
  -- A newer office answer still replaces an older one.
  if old.booked_job_id is not null then
    new.booked_job_id := old.booked_job_id;
    new.booked_at := old.booked_at;
  end if;
  if new.office_response is null and old.office_response is not null then
    new.office_response := old.office_response;
  end if;
  if new.removed_at is not null and old.removed_at is null and who is not null then
    new.removed_by_email := who;
  end if;
  return new;
end
$fn$;

comment on function public.quotes_keep() is
  'Keeps a quote''s business, maker, number, link and every sent copy, and leaves the client''s answer to the '
  'client-portal function, for the app''s logins (075).';

revoke all on function public.quotes_keep() from public, anon, authenticated;

drop trigger if exists quotes_keep on public.quotes;
create trigger quotes_keep
  before insert or update on public.quotes
  for each row execute function public.quotes_keep();

-- ------------------------------------------------------ the permission ---
create or replace function public.team_permission_defaults()
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select '{"invoiceUnassigned": true, "takeUnassigned": true, "makeQuotes": true}'::jsonb;
$fn$;

comment on function public.team_permission_defaults() is
  'Every permission Scope knows, with its default (062, 063, 075). The app keeps the same list in permissions.js.';

revoke all on function public.team_permission_defaults() from public, anon;
grant execute on function public.team_permission_defaults() to authenticated, service_role;

-- Made again, so the new key is allowed at once (063's shape).
alter table public.user_roles drop constraint if exists user_roles_permissions_known;
alter table public.user_roles
  add constraint user_roles_permissions_known
  check (public.team_permissions_ok(permissions));

-- ----------------------------------------------------------------- rules ---
alter table public.quotes enable row level security;

-- Dropped before created, every name, every time (42710: 016, 023).
drop policy if exists "org admin can read quotes" on public.quotes;
drop policy if exists "org admin can add quotes" on public.quotes;
drop policy if exists "org admin can change quotes" on public.quotes;
drop policy if exists "org technician can read own quotes" on public.quotes;
drop policy if exists "org technician can add own quotes" on public.quotes;
drop policy if exists "org technician can change own quotes" on public.quotes;

create policy "org admin can read quotes" on public.quotes
  for select to authenticated
  using (org_id = public.my_org_id() and public.is_admin());

create policy "org admin can add quotes" on public.quotes
  for insert to authenticated
  with check (org_id = public.my_org_id() and public.is_admin());

create policy "org admin can change quotes" on public.quotes
  for update to authenticated
  using (org_id = public.my_org_id() and public.is_admin())
  with check (org_id = public.my_org_id() and public.is_admin());

create policy "org technician can read own quotes" on public.quotes
  for select to authenticated
  using (org_id = public.my_org_id() and public.tech_may_see_quote(created_by, from_job_id, booked_job_id));

-- created_by is stamped by quotes_keep() on insert, so "their own" is the
-- login that sent it, never what a phone claims.
create policy "org technician can add own quotes" on public.quotes
  for insert to authenticated
  with check (org_id = public.my_org_id() and public.my_permission('makeQuotes')
              and exists (select 1 from public.user_roles r where r.user_id = auth.uid() and r.role = 'technician'));

create policy "org technician can change own quotes" on public.quotes
  for update to authenticated
  using (org_id = public.my_org_id() and created_by = auth.uid() and public.my_permission('makeQuotes'))
  with check (org_id = public.my_org_id() and created_by = auth.uid() and public.my_permission('makeQuotes'));

-- No delete rule: nobody deletes a quote (a business deleted takes its rows
-- with it, by the foreign key).

-- Granted explicitly. RLS decides which rows; a grant decides whether the
-- role may touch the table at all, and a missing one once read as
-- "permission denied" (42501) for a morning (009). No DELETE, on purpose.
-- service_role: the client-portal function reads a quote by its link and
-- writes the client's answer; send-report-email reads as the caller.
revoke all on public.quotes from public, anon, authenticated, service_role;
grant select, insert, update on public.quotes to authenticated;
grant select, update on public.quotes to service_role;

-- ---------------------------------------------------------- the counter ---
create table if not exists public.quote_counters (
  org_id      uuid primary key references public.organisations(id) on delete cascade,
  last_number integer not null default 0 check (last_number >= 0),
  updated_at  timestamptz not null default now()
);

comment on table public.quote_counters is
  'The last quote number given out, per business. Read and written only by public.next_quote_number(); '
  'clients have no access at all. Not the invoice counter (057).';

alter table public.quote_counters enable row level security;
-- No policies: nothing gets in through the API.
revoke all on public.quote_counters from public, anon, authenticated;
grant select, insert, update on public.quote_counters to service_role;

create or replace function public.next_quote_number()
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  me      uuid := auth.uid();
  org     uuid;
  used    integer;
  last_n  integer;
  n       integer;
begin
  if me is null then
    raise exception 'Sign in again to get a quote number.' using errcode = '28000';
  end if;
  select r.org_id into org
    from public.user_roles r
   where r.user_id = me and r.org_id is not null and r.role in ('admin', 'technician');
  if org is null then
    raise exception 'Only people in the business can number its quotes.' using errcode = '42501';
  end if;

  -- The business's row, made on first use, then locked: anyone else asking
  -- waits here until this one is done.
  insert into public.quote_counters (org_id) values (org)
  on conflict (org_id) do nothing;
  select c.last_number into last_n
    from public.quote_counters c
   where c.org_id = org
     for update;

  -- Never below a number this business already used.
  select coalesce(max((substring(q.number from '^Q-([0-9]{1,9})$'))::integer), 0)
    into used
    from public.quotes q
   where q.org_id = org and q.number like 'Q-%';

  n := greatest(coalesce(last_n, 0), coalesce(used, 0)) + 1;
  update public.quote_counters
     set last_number = n, updated_at = now()
   where org_id = org;

  return 'Q-' || case when n < 10000 then lpad(n::text, 4, '0') else n::text end;
end
$fn$;

comment on function public.next_quote_number() is
  'Hands out the next quote number for the caller''s business, Q-0001 onwards, above every number that business '
  'has used. Members only. Its own counter, never the invoice one (075).';

revoke all on function public.next_quote_number() from public, anon;
grant execute on function public.next_quote_number() to authenticated;

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from information_schema.tables where table_schema = 'public'
            and table_name = 'quotes')                                                as quotes_table,
  (select relrowsecurity from pg_class where oid = 'public.quotes'::regclass)          as rules_on,
  (select count(*) from pg_policies where schemaname = 'public'
     and tablename = 'quotes')                                                         as rules,
  has_table_privilege('authenticated', 'public.quotes', 'INSERT')                      as members_can_add,
  has_table_privilege('authenticated', 'public.quotes', 'DELETE')                      as anyone_can_delete,
  has_table_privilege('authenticated', 'public.quote_counters', 'SELECT')              as counter_readable_by_app,
  exists (select 1 from pg_trigger where tgname = 'quotes_keep')                       as keep_trigger,
  public.team_permission_defaults() ? 'makeQuotes'                                     as quote_permission,
  (select count(*) from public.quotes)                                                 as rows_now;
