-- 081: an agent orders an inspection from their client page (v240, 17 Dec 2026).
--
-- WHY. Tal's list, item 2.5: "Agent / property manager ordering page: an
-- agent orders a pre-purchase inspection for any of their locations" ("Builds
-- on v227 locations; agents are repeat buyers"). Tal said "keep going" on the
-- list on 17 Dec 2026.
--
-- WHAT IT IS. On a client's own page (v232, portal.html?c=<token>, the
-- client-portal function's ?c= path), once the owner has switched ordering on
-- for that client's link, an "Order an inspection" button. The agent picks
-- one of their own saved locations (v227, clients.sites) or types a new
-- address, picks one of the business's services marked orderable (by default
-- its timber pest inspections), gives a preferred day range, how to get in
-- and their name, and sends it. Their page then shows the order as Waiting,
-- Booked or Declined (with the office's reason).
--
-- NOTHING IS BOOKED AND NOTHING IS SENT BY THIS. An order is a row the office
-- reads. A person in the office books it as a normal job ("Book it" opens New
-- Job filled in, and saving the job marks the order booked) or declines it
-- with a short reason. No time is chosen by the agent, no job is made without
-- a person, and any confirmation to the agent is the existing booking
-- confirmation a person sends.
--
-- 1. public.client_links.orders_on boolean, default false. The owner's
--    switch, per client page, on the client's card ("Let them order
--    inspections from this page"). Off for every link that exists today and
--    every new one until the owner ticks it. The owner changes it under the
--    link's existing rules (076: the owner's only); client_links_keep (076)
--    leaves it alone. The client-portal function only reads it.
--
-- 2. public.client_orders: one row per order.
--    WRITTEN ONLY BY THE client-portal FUNCTION (service_role, INSERT only),
--    for a link that works (not turned off, not ended) and has orders_on, for
--    that link's business and client (never ids from the request), after its
--    checks (supabase/functions/_shared/client-orders.js): lengths capped,
--    control characters taken out, a saved location only by its id from the
--    client's own record, a service only from the business's orderable list,
--    days from today to a year ahead, a phone that looks like one, and at
--    most 5 an hour and 15 a day per link and 20 waiting per client.
--    THE LIMITS ARE HELD HERE TOO (v240 review R2-1): the function counts
--    first, but many requests sent at once would all count before any had
--    inserted. client_orders_keep counts again in the same step as the
--    insert, under a lock per client (pg_advisory_xact_lock, held until the
--    insert commits), and refuses with 'too-many' (P0001), which the
--    function says as "too many orders".
--    ONE ORDER PER TAP: the page makes a key (32 hex) when the form opens and
--    sends it with every try; client_orders_once keeps one order per link
--    and key, so a double tap or a retry hands back the same order.
--    READ AND ANSWERED BY THE BUSINESS'S OWNER ONLY (admin, as quotes and
--    client links): a technician and a subcontractor read none (a
--    subcontractor has no user_roles row, 048, so my_org_id() is null). One
--    business never sees another's.
--    WHAT THE OWNER MAY CHANGE (trigger client_orders_keep): only an order
--    that is waiting, and only to booked (with the job's id) or declined
--    (with a reason, 1 to 300 characters). Who and when are stamped by the
--    database. Everything the agent sent never changes. An answer sent again
--    exactly as it stands is let through unchanged (a phone with no signal
--    trying again); any other change to an answered order is refused.
--    Nobody deletes an order (no grant, no rule). A business deleted takes
--    its orders; a client deleted takes theirs.
--
-- 3. Reads the function needs, granted by column (already covered by older
--    table grants, 040 and 033; said again here so a missing GRANT can never
--    pass for a rule fault, 009): clients (id, org_id, sites) for the
--    agent's saved locations, and organisations (id, services) for the
--    orderable services. Nothing is revoked from either table.
--
-- No client's personal details are logged anywhere: the function logs only
-- error messages from the database, never a row.
--
-- Additive only: one new column (default false, so no link changes what it
-- shows), one new table, its rules, a trigger and grants. No existing row,
-- rule or grant is taken away. Safe to run twice (if not exists, drop ... if
-- exists before each create). Can be tried first inside begin; ... rollback;
-- to see the check at the end.

-- --------------------------------------------- 1. the owner's switch ---
alter table public.client_links add column if not exists orders_on boolean not null default false;

comment on column public.client_links.orders_on is
  'v240 (081): the owner lets this client order an inspection from their client page. Off by default. Read by the '
  'client-portal function; changed by the owner only (076''s rules).';

grant select (orders_on), update (orders_on) on public.client_links to authenticated;
grant select (orders_on) on public.client_links to service_role;

-- ------------------------------------------------------- 2. the orders ---
create table if not exists public.client_orders (
  id                text primary key,
  org_id            uuid not null references public.organisations(id) on delete cascade,
  client_id         text not null references public.clients(id) on delete cascade,
  link_id           text not null references public.client_links(id) on delete cascade,
  request_key       text not null,
  site_id           text not null default '',
  address           text not null,
  unit              text not null default '',
  new_address       boolean not null default false,
  service_id        text not null default '',
  service_name      text not null default '',
  from_day          text not null default '',
  to_day            text not null default '',
  access            text not null default '',
  tenant_name       text not null default '',
  tenant_phone      text not null default '',
  notes             text not null default '',
  ordered_by        text not null default '',
  ordered_phone     text not null default '',
  created_at        bigint not null,
  status            text not null default 'waiting',
  booked_job_id     text not null default '',
  decline_reason    text not null default '',
  decided_at        bigint,
  decided_by        uuid,
  decided_by_email  text not null default ''
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'client_orders_status') then
    alter table public.client_orders add constraint client_orders_status
      check (status in ('waiting', 'booked', 'declined'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_orders_access') then
    alter table public.client_orders add constraint client_orders_access
      check (access in ('', 'keys', 'tenant', 'vacant'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_orders_key_shape') then
    alter table public.client_orders add constraint client_orders_key_shape
      check (request_key ~ '^[a-f0-9]{32}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_orders_days') then
    alter table public.client_orders add constraint client_orders_days
      check ((from_day = '' or from_day ~ '^\d{4}-\d{2}-\d{2}$') and (to_day = '' or to_day ~ '^\d{4}-\d{2}-\d{2}$'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_orders_text_lengths') then
    alter table public.client_orders add constraint client_orders_text_lengths
      check (char_length(id) <= 80 and char_length(client_id) <= 80 and char_length(link_id) <= 80
         and char_length(site_id) <= 80 and char_length(address) between 1 and 300 and char_length(unit) <= 40
         and char_length(service_id) <= 60 and char_length(service_name) <= 120
         and char_length(tenant_name) <= 80 and char_length(tenant_phone) <= 30 and char_length(notes) <= 500
         and char_length(ordered_by) <= 80 and char_length(ordered_phone) <= 30
         and char_length(booked_job_id) <= 80 and char_length(decline_reason) <= 300
         and char_length(decided_by_email) <= 320);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_orders_answer_shape') then
    alter table public.client_orders add constraint client_orders_answer_shape
      check ((status = 'waiting' and booked_job_id = '' and decline_reason = '')
          or (status = 'booked' and booked_job_id <> '')
          or (status = 'declined' and decline_reason <> ''));
  end if;
end $$;

-- One order per tap: a double tap or a retry carries the same key.
create unique index if not exists client_orders_once on public.client_orders(link_id, request_key);
create index if not exists client_orders_org_status_idx on public.client_orders(org_id, status, created_at desc);
create index if not exists client_orders_client_idx on public.client_orders(org_id, client_id, created_at desc);
create index if not exists client_orders_link_idx on public.client_orders(link_id, created_at desc);

comment on table public.client_orders is
  'v240 (081): an inspection an agent ordered from their client page (portal.html?c=). Written only by the '
  'client-portal function (service_role, insert), read and answered (booked / declined) by the business''s owner. '
  'Nothing is booked or sent by an order: a person books it as a normal job.';

-- ------------------------------------- what the owner may and may not change ---
-- Security definer so who is writing is read from the API's own claims, as
-- client_links_keep (076) does. The client-portal function ('service_role')
-- only inserts; its grant holds it to that. Its inserts are counted here
-- (5 an hour and 15 a day per link, 20 waiting per client), one at a time
-- per client.
create or replace function public.client_orders_keep()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  claims  text := nullif(current_setting('request.jwt.claims', true), '');
  caller  text;
  who     text;
  now_ms  bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  caller := coalesce(case when claims is not null then claims::jsonb ->> 'role' end,
                     nullif(current_setting('request.jwt.claim.role', true), ''), '');
  who := nullif(lower(coalesce(case when claims is not null then claims::jsonb ->> 'email' end, '')), '');
  if tg_op = 'INSERT' then
    if caller in ('authenticated', 'anon') then
      raise exception 'Orders come only from a client''s own page.' using errcode = '42501';
    end if;
    -- One at a time per client, until this insert commits: requests sent at
    -- once are counted one after another, never all before any is in.
    perform pg_advisory_xact_lock(hashtext('client_orders:' || new.org_id::text || ':' || new.client_id));
    -- The same tap again: left to client_orders_once (the function hands
    -- back the order already made), never counted as another.
    if exists (select 1 from public.client_orders o
                where o.link_id = new.link_id and o.request_key = new.request_key) then
      return new;
    end if;
    if (select count(*) from public.client_orders o
         where o.link_id = new.link_id and o.created_at > now_ms - 3600000) >= 5
       or (select count(*) from public.client_orders o
         where o.link_id = new.link_id and o.created_at > now_ms - 86400000) >= 15
       or (select count(*) from public.client_orders o
         where o.org_id = new.org_id and o.client_id = new.client_id and o.status = 'waiting') >= 20 then
      raise exception 'too-many' using errcode = 'P0001';
    end if;
    return new;
  end if;
  if caller not in ('authenticated', 'anon') then
    return new;
  end if;
  -- An answer sent again exactly as it stands (a retry): nothing changes.
  if old.status <> 'waiting' then
    if new.status = old.status and new.booked_job_id is not distinct from old.booked_job_id
       and new.decline_reason is not distinct from old.decline_reason then
      return old;
    end if;
    raise exception 'This order was already answered.' using errcode = '23514';
  end if;
  if new.status not in ('booked', 'declined') then
    raise exception 'An order is answered as booked or declined.' using errcode = '22023';
  end if;
  -- What the agent sent, and whose order it is, never change.
  new.id := old.id;
  new.org_id := old.org_id;
  new.client_id := old.client_id;
  new.link_id := old.link_id;
  new.request_key := old.request_key;
  new.site_id := old.site_id;
  new.address := old.address;
  new.unit := old.unit;
  new.new_address := old.new_address;
  new.service_id := old.service_id;
  new.service_name := old.service_name;
  new.from_day := old.from_day;
  new.to_day := old.to_day;
  new.access := old.access;
  new.tenant_name := old.tenant_name;
  new.tenant_phone := old.tenant_phone;
  new.notes := old.notes;
  new.ordered_by := old.ordered_by;
  new.ordered_phone := old.ordered_phone;
  new.created_at := old.created_at;
  if new.status = 'booked' then
    new.booked_job_id := left(btrim(coalesce(new.booked_job_id, '')), 80);
    new.decline_reason := '';
    if new.booked_job_id = '' then
      raise exception 'Say which job this order was booked as.' using errcode = '22023';
    end if;
  else
    new.booked_job_id := '';
    new.decline_reason := left(btrim(coalesce(new.decline_reason, '')), 300);
    if new.decline_reason = '' then
      raise exception 'Say why the order was declined.' using errcode = '22023';
    end if;
  end if;
  new.decided_at := now_ms;
  new.decided_by := auth.uid();
  new.decided_by_email := coalesce(who, '');
  return new;
end
$fn$;

comment on function public.client_orders_keep() is
  'Lets the owner answer a waiting order once (booked with a job id, or declined with a reason), stamps who and '
  'when, keeps everything the agent sent, lets an answer sent again as it stands through unchanged, refuses '
  'inserts from the app''s logins, and holds the order limits (5 an hour, 15 a day per link, 20 waiting per '
  'client) under a lock per client (081).';

revoke all on function public.client_orders_keep() from public, anon, authenticated;

drop trigger if exists client_orders_keep on public.client_orders;
create trigger client_orders_keep
  before insert or update on public.client_orders
  for each row execute function public.client_orders_keep();

-- ----------------------------------------------------------------- rules ---
alter table public.client_orders enable row level security;

-- Dropped before created, every name, every time (42710: 016, 023).
drop policy if exists "org admin can read client orders" on public.client_orders;
drop policy if exists "org admin can answer client orders" on public.client_orders;

create policy "org admin can read client orders" on public.client_orders
  for select to authenticated
  using (org_id = public.my_org_id() and public.is_admin());

create policy "org admin can answer client orders" on public.client_orders
  for update to authenticated
  using (org_id = public.my_org_id() and public.is_admin())
  with check (org_id = public.my_org_id() and public.is_admin());

-- No insert rule for the app (orders come only from the function) and no
-- delete rule (nobody deletes an order).

-- Granted explicitly, after taking everything away first: migration 009's
-- default privileges would otherwise hand out DELETE (and more) on a new
-- table. RLS decides which rows; a grant decides whether the role may touch
-- the table at all.
revoke all on public.client_orders from public, anon, authenticated, service_role;
grant select, update on public.client_orders to authenticated;
grant select, insert on public.client_orders to service_role;

-- ---------------------------------------------- 3. what the function reads ---
grant select (id, org_id, sites) on public.clients to service_role;
grant select (id, services) on public.organisations to service_role;

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'client_links' and column_name = 'orders_on')                   as links_have_switch,
  (select count(*) from public.client_links where orders_on)                                as links_switched_on,
  exists (select 1 from information_schema.tables where table_schema = 'public'
            and table_name = 'client_orders')                                               as orders_table,
  (select relrowsecurity from pg_class where oid = 'public.client_orders'::regclass)        as rules_on,
  (select count(*) from pg_policies where schemaname = 'public'
     and tablename = 'client_orders')                                                       as rules,
  has_table_privilege('authenticated', 'public.client_orders', 'INSERT')                    as app_can_insert,
  has_table_privilege('authenticated', 'public.client_orders', 'DELETE')                    as anyone_can_delete,
  has_table_privilege('anon', 'public.client_orders', 'SELECT')                             as anon_can_read,
  has_table_privilege('service_role', 'public.client_orders', 'INSERT')                     as function_can_insert,
  has_table_privilege('service_role', 'public.client_orders', 'UPDATE')                     as function_can_update,
  has_column_privilege('service_role', 'public.clients', 'sites', 'SELECT')                 as function_reads_sites,
  has_column_privilege('service_role', 'public.organisations', 'services', 'SELECT')        as function_reads_services,
  exists (select 1 from pg_trigger where tgname = 'client_orders_keep')                     as keep_trigger,
  position('pg_advisory_xact_lock' in pg_get_functiondef('public.client_orders_keep()'::regprocedure)) > 0
                                                                                            as limits_held_here,
  exists (select 1 from pg_indexes where indexname = 'client_orders_once')                  as one_per_tap,
  (select count(*) from public.client_orders)                                               as rows_now;
