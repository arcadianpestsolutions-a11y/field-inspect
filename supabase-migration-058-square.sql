-- 058: Scope invoices copied into Square, and Square's "paid" coming back
-- (v209 part B, 3 Dec 2026).
--
-- Tal: Square stays the business's payment app, but every invoice Scope
-- issues is copied into Square already filled in, so it can be charged in
-- the Square app or paid online from the link in Scope's invoice email, and
-- a Square payment marks the Scope invoice paid by itself. The Edge
-- Functions square-invoice (the app calls it) and square-webhook (Square
-- calls it) do the work; this is where they keep what they know.
--
-- 1. THE SWITCH. organisations.square_on, off for every business until its
--    owner turns on Settings > Square > "Copy invoices to Square". Owners
--    change it (the existing "admin can write their organisation" rule);
--    everyone in the business can read it, so a technician's phone knows to
--    copy their invoices.
--
-- 2. THE SQUARE COPY, ON THE INVOICE. square_invoice_id, square_order_id,
--    square_customer_id, square_version, square_status, square_public_url
--    (the pay-online link), square_number (Scope's number, or "-2" etc. for a
--    fresh copy after a change), square_fingerprint (what the copy said),
--    square_copy (how many copies), square_synced_at, square_error (why the
--    last copy failed, in plain words). One Scope invoice per Square invoice
--    (invoices_square_invoice_id_unique).
--
-- 3. ONLY THE SERVER WRITES THE SQUARE COPY, AND SQUARE'S "PAID" STAYS PAID.
--    A phone saves its whole copy of an invoice every time it is saved, and a
--    phone that has been offline holds an old copy. invoices_guard_square
--    (before insert or update, for anyone signed in through the app) keeps
--    the square_* columns as the server last wrote them, and once Square has
--    taken the money (square_status 'PAID') it keeps paid_at and paid_method
--    too, so no older copy from any device can make a Square-paid invoice
--    unpaid again. When it has to keep a value it also stamps the row later
--    than the copy that tried, so that device takes the server's copy at its
--    next sync. The Edge Functions use the service role and are not held back,
--    with one exception that holds for everyone (v209 review): once Square
--    says PAID, the status only ever moves on to a refund. A save that read
--    Square a moment before the payment landed cannot put "waiting for
--    payment" and its link back. Who is writing is the database login or,
--    inside a function that runs with its owner's rights, the API caller's
--    own claims, so no future function can let a phone past this by accident.
--
-- 4. THE SERVICE ROLE MAY WRITE THOSE COLUMNS. It could only read invoices
--    until now. It is given UPDATE on exactly the columns Square changes:
--    the square_* ones, paid_at, paid_method, status and updated_at.
--
-- 5. THREE SMALL TABLES, server only (row-level security on, no policies,
--    nothing for anyone signed in or out):
--      square_webhook_events  each Square event id once: Square sends an
--                             event again for up to a day until it hears back.
--      square_customers       which Square customer is which client, per
--                             business (Square's own search lags behind).
--      square_cancel_queue    the live Square copy of an invoice that was
--                             deleted (deleting a job deletes its invoices),
--                             or marked paid by hand on a device that did not
--                             know it had a copy (v209 review): written by a
--                             trigger as it happens, cancelled in Square the
--                             next time the business uses it. The phones
--                             cancel such copies themselves as they sync;
--                             this is the backstop.
--
-- Additive and safe to run twice. Grants and revokes are explicit: a missing
-- GRANT once read as "permission denied" (42501) for a morning (009).

-- --------------------------------------------------------- 1. the switch ---
alter table public.organisations add column if not exists square_on boolean not null default false;

-- ----------------------------------------------- 2. the copy on the invoice ---
alter table public.invoices add column if not exists square_invoice_id  text;
alter table public.invoices add column if not exists square_order_id    text;
alter table public.invoices add column if not exists square_customer_id text;
alter table public.invoices add column if not exists square_version     integer;
alter table public.invoices add column if not exists square_status      text;
alter table public.invoices add column if not exists square_public_url  text;
alter table public.invoices add column if not exists square_number      text;
alter table public.invoices add column if not exists square_fingerprint text;
alter table public.invoices add column if not exists square_copy        integer not null default 0;
alter table public.invoices add column if not exists square_synced_at   bigint;
alter table public.invoices add column if not exists square_error       text;

create unique index if not exists invoices_square_invoice_id_unique
  on public.invoices (square_invoice_id)
  where square_invoice_id is not null;

-- ------------------------------------ 3. the server's columns stay the server's ---
-- Not security definer: it only changes the row being written, and it has to
-- see who is writing (current_user is 'authenticated' for the app, and
-- 'service_role' for the Edge Functions).
create or replace function public.invoices_guard_square()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  kept   boolean := false;
  claims text := nullif(current_setting('request.jwt.claims', true), '');
  caller text;
begin
  -- Square's PAID is final for everyone, the Edge Functions included: only a
  -- refund moves it on.
  if tg_op = 'UPDATE' and upper(coalesce(old.square_status, '')) = 'PAID'
     and upper(coalesce(new.square_status, '')) not in ('PAID', 'REFUNDED', 'PARTIALLY_REFUNDED') then
    new.square_status := old.square_status;
    new.square_public_url := old.square_public_url;
  end if;
  caller := coalesce(case when claims is not null then claims::jsonb ->> 'role' end,
                     nullif(current_setting('request.jwt.claim.role', true), ''), '');
  if current_user not in ('authenticated', 'anon') and caller not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.square_invoice_id := null;  new.square_order_id := null;   new.square_customer_id := null;
    new.square_version := null;     new.square_status := null;     new.square_public_url := null;
    new.square_number := null;      new.square_fingerprint := null; new.square_copy := 0;
    new.square_synced_at := null;   new.square_error := null;
    return new;
  end if;
  if new.square_invoice_id is distinct from old.square_invoice_id
     or new.square_status is distinct from old.square_status
     or new.square_public_url is distinct from old.square_public_url
     or new.square_version is distinct from old.square_version then
    kept := true;
  end if;
  new.square_invoice_id := old.square_invoice_id;   new.square_order_id := old.square_order_id;
  new.square_customer_id := old.square_customer_id; new.square_version := old.square_version;
  new.square_status := old.square_status;           new.square_public_url := old.square_public_url;
  new.square_number := old.square_number;           new.square_fingerprint := old.square_fingerprint;
  new.square_copy := old.square_copy;               new.square_synced_at := old.square_synced_at;
  new.square_error := old.square_error;
  -- Square took the money: paid stays paid, however old the copy saved over it.
  if upper(coalesce(old.square_status, '')) = 'PAID' and old.paid_at is not null
     and (new.paid_at is distinct from old.paid_at or new.paid_method is distinct from old.paid_method) then
    new.paid_at := old.paid_at;
    new.paid_method := old.paid_method;
    kept := true;
  end if;
  if kept then
    new.updated_at := greatest(coalesce(new.updated_at, 0), coalesce(old.updated_at, 0)) + 1;
  end if;
  return new;
end
$fn$;

revoke all on function public.invoices_guard_square() from public, anon, authenticated;

drop trigger if exists invoices_guard_square on public.invoices;
create trigger invoices_guard_square
  before insert or update on public.invoices
  for each row execute function public.invoices_guard_square();

-- ------------------------------------------- 4. the service role may write ---
grant update (square_invoice_id, square_order_id, square_customer_id, square_version, square_status,
              square_public_url, square_number, square_fingerprint, square_copy, square_synced_at,
              square_error, paid_at, paid_method, status, updated_at)
  on public.invoices to service_role;

-- ----------------------------------------------------- 5. server-only tables ---
create table if not exists public.square_webhook_events (
  event_id    text primary key,
  event_type  text not null default '',
  received_at timestamptz not null default now()
);
comment on table public.square_webhook_events is
  'Square webhook event ids already handled (square-webhook). Server only.';
alter table public.square_webhook_events enable row level security;
revoke all on public.square_webhook_events from public, anon, authenticated;
grant select, insert, delete on public.square_webhook_events to service_role;

create table if not exists public.square_customers (
  org_id             uuid not null references public.organisations(id) on delete cascade,
  contact_key        text not null,
  square_customer_id text not null,
  updated_at         timestamptz not null default now(),
  primary key (org_id, contact_key)
);
comment on table public.square_customers is
  'Which Square customer a client is, per business, keyed e:<email> or p:<+61 phone> (square-invoice). Server only.';
alter table public.square_customers enable row level security;
revoke all on public.square_customers from public, anon, authenticated;
grant select, insert, update, delete on public.square_customers to service_role;

create table if not exists public.square_cancel_queue (
  square_invoice_id text primary key,
  org_id            uuid not null references public.organisations(id) on delete cascade,
  scope_invoice_id  text not null default '',
  square_number     text not null default '',
  queued_at         timestamptz not null default now()
);
comment on table public.square_cancel_queue is
  'Live Square copies of deleted Scope invoices, or of invoices marked paid by hand, cancelled by square-invoice on the business''s next use. Server only.';
alter table public.square_cancel_queue enable row level security;
revoke all on public.square_cancel_queue from public, anon, authenticated;
grant select, insert, delete on public.square_cancel_queue to service_role;

-- Security definer: whoever deletes the invoice (the owner, deleting a job)
-- has no access to the queue, on purpose. It writes only the deleted row's
-- own Square id.
create or replace function public.invoices_queue_square_cancel()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if old.square_invoice_id is not null and old.org_id is not null
     and upper(coalesce(old.square_status, '')) not in ('PAID', 'CANCELED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED') then
    insert into public.square_cancel_queue (square_invoice_id, org_id, scope_invoice_id, square_number)
    values (old.square_invoice_id, old.org_id, coalesce(old.id, ''), coalesce(old.square_number, ''))
    on conflict (square_invoice_id) do nothing;
  end if;
  return old;
end
$fn$;

revoke all on function public.invoices_queue_square_cancel() from public, anon, authenticated;

drop trigger if exists invoices_queue_square_cancel on public.invoices;
create trigger invoices_queue_square_cancel
  after delete on public.invoices
  for each row execute function public.invoices_queue_square_cancel();

-- Marked paid by hand (cash, a transfer, a card outside Square) while its
-- copy can still be paid in Square: the copy is written down to be cancelled
-- (v209 review). The device that marked it usually cancels it a moment
-- later itself; this catches a device that did not know about the copy.
-- Part paid is left alone: money is already in Square.
create or replace function public.invoices_queue_square_cancel_paid()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if old.paid_at is null and new.paid_at is not null
     and coalesce(new.paid_method, '') <> 'Card (Square)'
     and new.square_invoice_id is not null and new.org_id is not null
     and upper(coalesce(new.square_status, '')) in ('DRAFT', 'UNPAID', 'SCHEDULED') then
    insert into public.square_cancel_queue (square_invoice_id, org_id, scope_invoice_id, square_number)
    values (new.square_invoice_id, new.org_id, coalesce(new.id, ''), coalesce(new.square_number, ''))
    on conflict (square_invoice_id) do nothing;
  end if;
  return null;
end
$fn$;

revoke all on function public.invoices_queue_square_cancel_paid() from public, anon, authenticated;

drop trigger if exists invoices_queue_square_cancel_paid on public.invoices;
create trigger invoices_queue_square_cancel_paid
  after update of paid_at on public.invoices
  for each row execute function public.invoices_queue_square_cancel_paid();

-- --------------------------------------------------------------- check ---
select
  (select count(*) from information_schema.columns where table_schema = 'public'
     and table_name = 'invoices' and column_name like 'square\_%')                as square_columns,
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'organisations' and column_name = 'square_on')      as square_switch,
  exists (select 1 from pg_trigger where tgname = 'invoices_guard_square')        as guard_trigger,
  exists (select 1 from pg_trigger where tgname = 'invoices_queue_square_cancel') as cancel_trigger,
  exists (select 1 from pg_trigger where tgname = 'invoices_queue_square_cancel_paid') as cancel_paid_trigger,
  (select count(*) from public.organisations where square_on)                     as businesses_switched_on;
