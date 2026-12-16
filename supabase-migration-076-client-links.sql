-- 076: one link per client (v232, 16 Dec 2026).
--
-- WHY. Tal, 15 Dec 2026, step 4 of his list: "client portal accounts". His
-- to-do list (item 1.9): one link that shows a client everything of theirs,
-- for agents and strata with many locations. This is the simple version:
-- not a login, a link, made by the owner for one client.
--
-- WHAT THE LINK SHOWS (the client-portal function, ?c=<token>, read through
-- supabase/functions/_shared/client-links.js) and NOTHING ELSE:
--   a) the client's jobs that ALREADY have a live per-job link (027
--      client_access: not revoked, not expired, the same business), each
--      opening that job's own page (?t=) exactly as before;
--   b) the client's quotes ALREADY sent with a live link (075, ?q=);
--   c) the client's booked visits still to come: the day, the time and the
--      service's name. No technician, no notes, no prices, no address;
--   d) the business's name, logo, colour, phone and email.
-- It shares nothing new: a job or quote never sent to the client stays off
-- it. Turning the link off (revoked_at) does not turn off the per-job or
-- quote links; each of those has its own switch, as before.
--
-- 1. public.client_links: one row per link. The token (32 random bytes as 64
--    hex characters, made on the owner's device) is the whole credential,
--    like 027's. Expires (12 months by default, never more than 400 days),
--    can be turned off at any time, and every opening is counted
--    (last_seen_at, view_count) by the function. shares: when the owner
--    opened it in their own Messages or email ({ via, at, by }, newest 20).
--    One link that is not turned off per client (a unique index), so two
--    taps or two devices make one link.
--
-- 2. Walled per business, and the owner's only. The owner (admin) of the
--    business reads, makes and turns off their own business's links. A
--    technician has none; a subcontractor has no user_roles row (048), so
--    my_org_id() is null and they have none. Nobody deletes a link (no
--    grant, no rule); a business deleted takes its rows by the foreign key,
--    and a client deleted takes theirs.
--
-- 3. What never changes (trigger client_links_keep, for the app's logins):
--    the business, the client and the token are refused if changed; who made
--    it and when are stamped by the database; the counter is the function's;
--    a link turned off stays off; the end date only ever comes sooner. The
--    client must be one of the business's own clients.
--
-- 4. The client-portal function (service_role) may read the rows and write
--    the counter (last_seen_at, view_count) and nothing else.
--
-- Nothing here sends anything to anyone. Additive only: one new table, its
-- rules, a trigger and grants. No existing table, row or rule changes:
-- client_access, quotes, jobs, clients and reports are untouched. Safe to run
-- twice (if not exists, drop ... if exists before each create). Can be tried
-- first inside begin; ... rollback; to see the check at the end.

-- ------------------------------------------------------------- the table ---
create table if not exists public.client_links (
  id                text primary key default ('cl_' || replace(gen_random_uuid()::text, '-', '')),
  org_id            uuid not null default public.my_org_id()
                      references public.organisations(id) on delete cascade,
  client_id         text not null references public.clients(id) on delete cascade,
  token             text not null,
  created_by        uuid default auth.uid(),
  created_by_email  text not null default '',
  created_at        bigint not null default (extract(epoch from now()) * 1000)::bigint,
  expires_at        bigint not null,
  revoked_at        bigint,
  last_seen_at      bigint,
  view_count        integer not null default 0,
  shares            jsonb not null default '[]'::jsonb
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'client_links_token_shape') then
    alter table public.client_links add constraint client_links_token_shape
      check (token ~ '^[a-f0-9]{64}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_links_text_lengths') then
    alter table public.client_links add constraint client_links_text_lengths
      check (char_length(id) <= 80 and char_length(client_id) <= 80 and char_length(created_by_email) <= 320);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_links_shares_shape') then
    alter table public.client_links add constraint client_links_shares_shape
      check (jsonb_typeof(shares) = 'array' and octet_length(shares::text) <= 8192);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_links_counts') then
    alter table public.client_links add constraint client_links_counts
      check (view_count >= 0 and expires_at > created_at);
  end if;
end $$;

create unique index if not exists client_links_token_unique on public.client_links(token);
create index if not exists client_links_org_client_idx on public.client_links(org_id, client_id);
-- One link that is not turned off per client.
create unique index if not exists client_links_one_live on public.client_links(org_id, client_id)
  where revoked_at is null;

comment on table public.client_links is
  'v232: one link per client (portal.html?c=<token>). Shows only what was already shared with that client (live '
  'per-job and quote links), their booked visits (day, time, service) and the business''s details. The owner''s '
  'only. Read by the client-portal function (service_role), which counts each opening.';

-- -------------------------------------------- who and what never changes ---
-- Security definer, so the client check can read public.clients past its
-- rules, and so who is writing is read from the API's own claims as
-- quotes_keep (075) does. The client-portal function ('service_role') and
-- SQL run by hand are not held back; the grants below hold the function to
-- the counter.
create or replace function public.client_links_keep()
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
  if caller not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if not exists (select 1 from public.clients c where c.id = new.client_id and c.org_id = new.org_id) then
      raise exception 'That client is not one of your business''s clients.' using errcode = '42501';
    end if;
    new.created_by := auth.uid();
    new.created_by_email := coalesce(who, '');
    new.created_at := now_ms;
    new.revoked_at := null;
    new.last_seen_at := null;
    new.view_count := 0;
    if new.expires_at is null or new.expires_at <= now_ms or new.expires_at > now_ms + 400::bigint * 86400000 then
      raise exception 'A client link lasts between a moment and 400 days.' using errcode = '22023';
    end if;
    return new;
  end if;
  if new.org_id is distinct from old.org_id
     or new.client_id is distinct from old.client_id
     or new.token is distinct from old.token
     or new.id is distinct from old.id then
    raise exception 'A client link''s business, client and token never change. Make a new link instead.' using errcode = '42501';
  end if;
  new.created_by := old.created_by;
  new.created_by_email := old.created_by_email;
  new.created_at := old.created_at;
  new.last_seen_at := old.last_seen_at;
  new.view_count := old.view_count;
  -- Off stays off.
  if old.revoked_at is not null then
    new.revoked_at := old.revoked_at;
  end if;
  -- The end date only ever comes sooner.
  if new.expires_at is null or new.expires_at > old.expires_at then
    new.expires_at := old.expires_at;
  end if;
  return new;
end
$fn$;

comment on function public.client_links_keep() is
  'Keeps a client link''s business, client and token (refused if changed), stamps who made it, leaves the '
  'counter to the client-portal function, keeps a link that was turned off off, and lets the end date only come '
  'sooner, for the app''s logins (076).';

revoke all on function public.client_links_keep() from public, anon, authenticated;

drop trigger if exists client_links_keep on public.client_links;
create trigger client_links_keep
  before insert or update on public.client_links
  for each row execute function public.client_links_keep();

-- ----------------------------------------------------------------- rules ---
alter table public.client_links enable row level security;

-- Dropped before created, every name, every time (42710: 016, 023).
drop policy if exists "org admin can read client links" on public.client_links;
drop policy if exists "org admin can add client links" on public.client_links;
drop policy if exists "org admin can change client links" on public.client_links;

create policy "org admin can read client links" on public.client_links
  for select to authenticated
  using (org_id = public.my_org_id() and public.is_admin());

create policy "org admin can add client links" on public.client_links
  for insert to authenticated
  with check (org_id = public.my_org_id() and public.is_admin());

create policy "org admin can change client links" on public.client_links
  for update to authenticated
  using (org_id = public.my_org_id() and public.is_admin())
  with check (org_id = public.my_org_id() and public.is_admin());

-- No delete rule: nobody deletes a link; turning it off is revoked_at.

-- Granted explicitly, after taking everything away first: migration 009's
-- default privileges would otherwise hand out DELETE (and more) on a new
-- table. RLS decides which rows; a grant decides whether the role may touch
-- the table at all. No DELETE for anyone, on purpose.
-- service_role: the client-portal function reads a link by its token and
-- counts the opening, and may change nothing else.
revoke all on public.client_links from public, anon, authenticated, service_role;
grant select, insert, update on public.client_links to authenticated;
grant select on public.client_links to service_role;
grant update (last_seen_at, view_count) on public.client_links to service_role;

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from information_schema.tables where table_schema = 'public'
            and table_name = 'client_links')                                           as links_table,
  (select relrowsecurity from pg_class where oid = 'public.client_links'::regclass)    as rules_on,
  (select count(*) from pg_policies where schemaname = 'public'
     and tablename = 'client_links')                                                   as rules,
  has_table_privilege('authenticated', 'public.client_links', 'INSERT')                as owners_can_add,
  has_table_privilege('authenticated', 'public.client_links', 'DELETE')                as anyone_can_delete,
  has_table_privilege('anon', 'public.client_links', 'SELECT')                         as anon_can_read,
  has_table_privilege('service_role', 'public.client_links', 'DELETE')                 as function_can_delete,
  has_column_privilege('service_role', 'public.client_links', 'token', 'UPDATE')       as function_can_change_token,
  has_column_privilege('service_role', 'public.client_links', 'view_count', 'UPDATE')  as function_can_count,
  exists (select 1 from pg_trigger where tgname = 'client_links_keep')                 as keep_trigger,
  (select count(*) from public.client_links)                                           as rows_now;
