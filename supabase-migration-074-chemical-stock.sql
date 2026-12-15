-- 074: chemical stock (v230, 16 Dec 2026).
--
-- WHY. Tal, 15 Dec 2026, step 2 of the launch plan: "chemical stock". His
-- to-do list (item 1.2): "stock deducted when a product is used on a job,
-- low-stock list, safety data sheet + label stored per product, stock on
-- quotes".
--
-- HOW THE APP USES IT (stock.js). Stock is WORKED OUT, never counted down:
--   on hand = the latest stock count (or nothing)
--           + deliveries since that count
--           - the concentrate (or, for a gel, bait or dust, the amount) on
--             the applied product rows of treatment reports since then,
--             the same rows the chemical register lists.
-- So nothing on the server is ever "deducted". Editing, amending or deleting
-- a report puts the stock back by itself; two phones can never take the same
-- job off twice; work done with no signal counts once it syncs. Proposed
-- products (an action plan's) are never counted. Reports, the chemical
-- register, invoices and every keep rule (050, 064-067) are untouched: this
-- migration only adds a table.
--
-- 1. public.chemical_stock. One row per thing the owner records:
--    kind 'product'  : a product the owner tracks, with its settings
--                      (unit, low-stock level, supplier, pack size, safety
--                      data sheet and label links) in `details`.
--    kind 'delivery' : stock that came in: amount + unit, the day, and an
--                      optional batch and expiry in `details`.
--    kind 'count'    : "I counted X today": amount + unit and the day.
--    product_key is the product's name in lower case, spaces tidied: how
--    records and report rows find their product.
--
-- 2. Nothing is ever deleted. A record taken back is marked removed
--    (removed_at, removed_by_email) and stays, and "Undo" clears the mark.
--    So no deletion markers are needed: migration 070's list of tables that
--    take markers (can_mark_deleted) is NOT changed, and no grant to delete
--    is given. A delivery or a count is a record: once stored, only its
--    "removed" mark changes (a trigger keeps the rest as it was). A
--    product's settings can be changed.
--
-- 3. Walled per business, like every table since 042: everyone in the
--    business reads (a technician can see the stock and open a safety data
--    sheet); only an admin of that business adds or changes rows. A
--    subcontractor has no user_roles row (048), so my_org_id() is null for
--    them and they see none of it. Who made a row and when are stamped by
--    the server on insert and never change.
--
-- 4. No file storage. Safety data sheets and labels are kept as web links
--    (https only). A PDF kept for offline viewing would need a storage
--    place outside the job folders the 042/070 file rules wall, which this
--    migration does not open.
--
-- What reads it: only the app. No Edge Function and no database function
-- reads it, so it sends nothing to anyone.
--
-- UNTIL THIS IS APPLIED the v230 app keeps working: what the owner records
-- stays on the phone it was recorded on, and is sent up by itself at the
-- first sync once the table exists (sync.js SyncStock). Other phones see
-- none of it meanwhile.
--
-- Additive only: a new table, its checks, rules, trigger and grants. No
-- other table, function or row changes. Safe to run twice (if not exists,
-- drop ... if exists before each create). Can be tried first inside
-- begin; ... rollback; to see the check at the end without keeping it.

-- ------------------------------------------------------------- the table ---
create table if not exists public.chemical_stock (
  id                text primary key,
  org_id            uuid references public.organisations(id) on delete cascade,
  kind              text not null,
  product_key       text not null,
  product_name      text not null default '',
  -- Products: null. Deliveries and counts: the amount, in `unit`.
  amount            double precision,
  unit              text not null default '',
  -- The day a delivery came or a count was made (local date). Null for a product.
  on_date           date,
  details           jsonb not null default '{}'::jsonb,
  created_by        uuid default auth.uid(),
  created_by_email  text not null default '',
  created_at        bigint not null,
  updated_at        bigint not null,
  removed_at        bigint,
  removed_by_email  text not null default ''
);

-- The database stamps the business, not the app (as 023, 026).
alter table public.chemical_stock alter column org_id set default public.my_org_id();

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'chemical_stock_kind') then
    alter table public.chemical_stock add constraint chemical_stock_kind
      check (kind in ('product', 'delivery', 'count'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'chemical_stock_unit') then
    alter table public.chemical_stock add constraint chemical_stock_unit
      check (unit in ('', 'mL', 'L', 'g', 'kg', 'each'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'chemical_stock_amount') then
    alter table public.chemical_stock add constraint chemical_stock_amount
      check ((kind = 'product' or amount is not null)
         and (amount is null or (amount >= 0 and amount <= 1000000000)));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'chemical_stock_text_lengths') then
    alter table public.chemical_stock add constraint chemical_stock_text_lengths
      check (char_length(product_key) between 1 and 200
         and char_length(product_name) <= 200
         and char_length(created_by_email) <= 320
         and char_length(removed_by_email) <= 320
         and char_length(id) <= 80);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'chemical_stock_details_shape') then
    alter table public.chemical_stock add constraint chemical_stock_details_shape
      check (jsonb_typeof(details) = 'object' and octet_length(details::text) <= 8192);
  end if;
end $$;

create index if not exists chemical_stock_org_idx     on public.chemical_stock(org_id);
create index if not exists chemical_stock_product_idx on public.chemical_stock(org_id, product_key);
create index if not exists chemical_stock_updated_idx on public.chemical_stock(updated_at);

comment on table public.chemical_stock is
  'v230: chemical stock (stock.js). kind product = a tracked product and its settings; delivery / count = a record '
  '(amount + unit on a day). Never deleted: removed_at marks one taken back. On hand is worked out in the app from '
  'the last count, deliveries since and the applied product rows of reports since. Read only by the app; sends nothing.';

-- -------------------------------------------- who and what never changes ---
-- On insert: who made it, from the login (never from what a phone sends).
-- On update: the business, the kind, the product, who made it and when stay
-- as they were; a delivery's or a count's amount, unit, day and details
-- too (only its removed mark changes). Kept silently rather than refused,
-- so a phone that sends a stale copy is not stuck retrying it.
create or replace function public.chemical_stock_keep()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  who text := nullif(coalesce(auth.jwt() ->> 'email', ''), '');
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null then new.created_by := auth.uid(); end if;
    if who is not null then new.created_by_email := lower(who); end if;
    return new;
  end if;
  new.org_id := old.org_id;
  new.kind := old.kind;
  new.product_key := old.product_key;
  new.created_by := old.created_by;
  new.created_by_email := old.created_by_email;
  new.created_at := old.created_at;
  if old.kind in ('delivery', 'count') then
    new.product_name := old.product_name;
    new.amount := old.amount;
    new.unit := old.unit;
    new.on_date := old.on_date;
    new.details := old.details;
  end if;
  if new.removed_at is not null and old.removed_at is null and who is not null then
    new.removed_by_email := lower(who);
  end if;
  return new;
end;
$$;

revoke execute on function public.chemical_stock_keep() from public, anon, authenticated;

drop trigger if exists chemical_stock_keep on public.chemical_stock;
create trigger chemical_stock_keep
  before insert or update on public.chemical_stock
  for each row execute function public.chemical_stock_keep();

-- ----------------------------------------------------------------- rules ---
alter table public.chemical_stock enable row level security;

-- Dropped before created, every name, every time (42710 cost two round
-- trips: 016, 023).
drop policy if exists "org can read chemical stock" on public.chemical_stock;
drop policy if exists "org admin can add chemical stock" on public.chemical_stock;
drop policy if exists "org admin can change chemical stock" on public.chemical_stock;

create policy "org can read chemical stock" on public.chemical_stock
  for select to authenticated
  using (org_id = public.my_org_id());

create policy "org admin can add chemical stock" on public.chemical_stock
  for insert to authenticated
  with check (org_id = public.my_org_id() and public.is_admin());

create policy "org admin can change chemical stock" on public.chemical_stock
  for update to authenticated
  using (org_id = public.my_org_id() and public.is_admin())
  with check (org_id = public.my_org_id() and public.is_admin());

-- No delete rule: nobody deletes a row (a business deleted takes its rows
-- with it, by the foreign key).

-- Granted explicitly. RLS decides which rows; a grant decides whether the
-- role may touch the table at all, and a missing one once read as
-- "permission denied" (42501) for a morning (009). No DELETE, on purpose.
-- service_role gets nothing: no Edge Function reads this.
revoke all on public.chemical_stock from public, anon, authenticated, service_role;
grant select, insert, update on public.chemical_stock to authenticated;

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from information_schema.tables where table_schema = 'public'
            and table_name = 'chemical_stock')                                          as stock_table,
  (select relrowsecurity from pg_class where oid = 'public.chemical_stock'::regclass)   as rules_on,
  (select count(*) from pg_policies where schemaname = 'public'
     and tablename = 'chemical_stock')                                                  as rules,
  has_table_privilege('authenticated', 'public.chemical_stock', 'INSERT')               as owners_can_add,
  has_table_privilege('authenticated', 'public.chemical_stock', 'DELETE')               as anyone_can_delete,
  exists (select 1 from pg_trigger where tgname = 'chemical_stock_keep')                as keep_trigger,
  (select count(*) from public.chemical_stock)                                          as rows_now;
