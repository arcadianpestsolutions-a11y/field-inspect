-- 082: an agent picks a time when they order an inspection (v241, 18 Dec 2026).
--
-- WHY. Tal's list, item 2.3: "Online booking for clients: pick a free slot
-- from the real diary (with drive time), office confirms" (why: "AVRO's
-- portal cannot book"). Tal said "keep going" on the list on 17 Dec 2026.
--
-- WHAT IT IS. Built on the v240 order (081), not beside it. Where the owner
-- has switched it on, the "Order an inspection" form on a client's own page
-- (portal.html?c=) offers "Pick a time (optional)": a few free times over
-- the next three weeks, worked out by the client-portal function from the
-- business's own diary (supabase/functions/_shared/client-booking.js, with
-- availability.js's strict rules: working hours, booked jobs with a drive
-- either side, blocked-out time, the daily cap, the service's length, from
-- tomorrow on). Only the times leave the server: never a job, a name, an
-- address or a person.
--
-- A PICKED TIME IS A REQUEST. It is kept on the order and nothing else
-- happens: no job is made, the time is not held for anyone (two agents may
-- ask for the same one; the office decides), and nothing is sent. The office
-- books the order as a normal job ("Book it" fills in the time asked for,
-- and says so if it has been taken since); any confirmation to the agent is
-- the existing one a person sends.
--
-- 1. public.organisations.order_times_on boolean, default false. The
--    owner's switch, in Settings > Online booking. OFF for every business
--    until the owner ticks it, because it offers times on the business's
--    behalf. Changed by the owner only, by the existing "admin can write
--    their organisation" rule (042). The client-portal function only reads
--    it. Ordering itself stays switched per client page (081 orders_on).
--
-- 2. public.client_orders.requested_at bigint (null: no time asked for) and
--    requested_tech text ('' : one diary). WRITTEN ONLY BY THE client-portal
--    FUNCTION, with the order, after it has checked again that the time is
--    still free under the same rules (a time made up, or taken since the page
--    was opened, is refused in words with the times free now).
--    requested_tech is who in the business was free then (the first by
--    email, when two or more people do jobs), for the office's "Who is doing
--    it?" only; the agent never sees it.
--    Like everything else the agent sent, neither ever changes afterwards:
--    client_orders_keep (081) is replaced below with the same body plus
--    these two kept. Nothing else in it changes.
--
-- 3. Reads the function needs, granted by column (the tables' older grants
--    already cover them; said again so a missing GRANT can never pass for a
--    rule fault, 009): organisations (order_times_on, working_hours,
--    services), jobs (when and who only: id, org_id, scheduled_at,
--    scheduled_duration_mins, assigned_to), unavailability (054: id, to read
--    it a page at a time in order; whose, when,
--    weekly, removed) and user_roles (email, org_id: who is on the team).
--    Nothing is revoked from any of them.
--
-- No new table. No client's personal details are logged: the function logs
-- only error messages from the database, never a row.
--
-- Additive only: two columns on client_orders (null and '' for every order
-- that exists), one on organisations (false, so no business offers times
-- until its owner says so), the keep rule re-made with two more fields kept,
-- grants. No row, rule or grant is taken away. Safe to run twice (if not
-- exists, guarded checks, create or replace). Can be tried first inside
-- begin; ... rollback; to see the check at the end.

-- --------------------------------------------- 1. the owner's switch ---
alter table public.organisations add column if not exists order_times_on boolean not null default false;

comment on column public.organisations.order_times_on is
  'v241 (082): clients ordering from their client page may pick one of the business''s free times (a request the '
  'office confirms; nothing is booked or held). Off until the owner turns it on. Read by the client-portal function.';

grant select (order_times_on), update (order_times_on) on public.organisations to authenticated;
grant select (order_times_on, working_hours, services) on public.organisations to service_role;

-- ---------------------------------------------- 2. the time asked for ---
alter table public.client_orders add column if not exists requested_at bigint;
alter table public.client_orders add column if not exists requested_tech text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'client_orders_requested_shape') then
    alter table public.client_orders add constraint client_orders_requested_shape
      check ((requested_at is null or requested_at > 0)
         and char_length(requested_tech) <= 320
         and (requested_at is not null or requested_tech = ''));
  end if;
end $$;

comment on column public.client_orders.requested_at is
  'v241 (082): the start the agent asked for (epoch ms), null for none. Checked free by the client-portal function '
  'when the order was sent. A request only: nothing is booked or held by it. Never changes afterwards.';
comment on column public.client_orders.requested_tech is
  'v241 (082): who in the business was free at requested_at (email), '''' for one diary. For the office only; never '
  'shown to the agent. Never changes afterwards.';

-- The keep rule (081), the same in every line, plus the two new fields kept
-- as the agent sent them. Security definer as before; who is writing is read
-- from the API's own claims.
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
  -- v241 (082): the time they asked for, and who was free then.
  new.requested_at := old.requested_at;
  new.requested_tech := old.requested_tech;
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
  'when, keeps everything the agent sent (082: the time asked for and who was free then too), lets an answer sent '
  'again as it stands through unchanged, refuses inserts from the app''s logins, and holds the order limits (5 an '
  'hour, 15 a day per link, 20 waiting per client) under a lock per client (081, 082).';

revoke all on function public.client_orders_keep() from public, anon, authenticated;

-- The trigger (081) already calls this function; made again so this file
-- also stands on its own.
drop trigger if exists client_orders_keep on public.client_orders;
create trigger client_orders_keep
  before insert or update on public.client_orders
  for each row execute function public.client_orders_keep();

-- ---------------------------------------------- 3. what the function reads ---
grant select (id, org_id, scheduled_at, scheduled_duration_mins, assigned_to) on public.jobs to service_role;
grant select (id, org_id, person_email, starts_at, ends_at, repeat_weekly, deleted_at) on public.unavailability to service_role;
grant select (email, org_id) on public.user_roles to service_role;

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'organisations' and column_name = 'order_times_on')             as business_switch,
  (select count(*) from public.organisations where order_times_on)                          as businesses_offering_times,
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'client_orders' and column_name = 'requested_at')               as orders_have_time,
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'client_orders' and column_name = 'requested_tech')             as orders_have_who,
  exists (select 1 from pg_constraint where conname = 'client_orders_requested_shape')       as time_check,
  position('new.requested_at := old.requested_at' in pg_get_functiondef('public.client_orders_keep()'::regprocedure)) > 0
                                                                                            as time_kept,
  position('pg_advisory_xact_lock' in pg_get_functiondef('public.client_orders_keep()'::regprocedure)) > 0
                                                                                            as limits_still_held,
  has_table_privilege('authenticated', 'public.client_orders', 'INSERT')                    as app_can_insert,
  has_table_privilege('authenticated', 'public.client_orders', 'DELETE')                    as anyone_can_delete,
  has_column_privilege('service_role', 'public.organisations', 'order_times_on', 'SELECT')  as function_reads_switch,
  has_column_privilege('service_role', 'public.jobs', 'scheduled_at', 'SELECT')             as function_reads_diary,
  has_column_privilege('service_role', 'public.unavailability', 'repeat_weekly', 'SELECT')  as function_reads_blocks,
  has_column_privilege('service_role', 'public.user_roles', 'email', 'SELECT')              as function_reads_team,
  exists (select 1 from pg_trigger where tgname = 'client_orders_keep')                     as keep_trigger,
  (select count(*) from public.client_orders where requested_at is not null)                as orders_with_time;
