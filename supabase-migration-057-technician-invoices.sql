-- 057: technicians invoice their own jobs, and one invoice number counter per
-- business (v209, 3 Dec 2026).
--
-- Tal: "Alex raises invoices on site." Until now invoices were the owner's
-- alone (migration 016, kept per business by 042): a technician's phone could
-- not read or store a single one. And every phone numbered its own invoices
-- (INV-2026-0001, INV-2026-0002, ...), so the PC and Alex's phone could both
-- hand out INV-2026-0007 to two different clients.
--
-- 1. WHO MAY TOUCH WHICH INVOICE
--    The owner's two rules are kept exactly as they are ("org admin can read
--    invoices", "org admin can write invoices"). Three are added for a
--    technician of the business:
--      - read, add and change an invoice whose job is theirs, by the same
--        rule as changing the job itself (public.owns_job: assigned to their
--        email, or to nobody yet);
--      - never delete one: there is no delete rule for them at all, so a
--        delete from a technician changes nothing;
--      - the new copy must still be for a job of theirs in their own business
--        (the WITH CHECK half), so an invoice cannot be moved onto somebody
--        else's job or into another business. An invoice with no job is the
--        owner's only.
--    A subcontractor has no row in user_roles (migration 048), so none of
--    this reaches them: public.tech_may_invoice_job() asks for a
--    technician's row in the job's own business.
--
-- 2. ONE COUNTER PER BUSINESS
--    public.invoice_counters keeps the last number given out, per business
--    and per year. Nobody reads or writes it directly. The app asks
--    public.next_invoice_number(year), which:
--      - works only for a signed-in member of a business (owner or
--        technician; not a subcontractor, not someone signed out);
--      - locks that business's row for the year, so two phones asking at the
--        same moment queue one behind the other and get different numbers;
--      - never goes below a number already used by that business that year,
--        whichever phone made it: it looks at every INV-<year>-<n> invoice
--        stored for the business each time, so a number made by a phone
--        still on its own count (before this migration) is stepped over;
--      - answers in the format the app has always used: INV-2026-0042 (four
--        digits, more once past 9999).
--    A phone with no signal gives a new invoice no number ("number given when
--    online") and asks the counter once it is back online.
--
--    A STARTING NUMBER. Scope has no setting for one. To carry on from an
--    old system's numbers, set the counter once, here, for that business and
--    year, and the next invoice is one more:
--      insert into public.invoice_counters (org_id, year, last_number)
--      values ('<business id>', 2026, 1045)
--      on conflict (org_id, year)
--      do update set last_number = greatest(public.invoice_counters.last_number, excluded.last_number);
--
-- 3. A BACKSTOP. No two invoices of one business may carry the same number
--    (invoices_org_number_unique). Made only if no business already has two
--    with one number; the app gives a clashing draft a fresh number from the
--    counter if one ever arrives.
--
-- 4. NUMBERS CANNOT BE PUSHED AROUND (v209 review). The counter never goes
--    below a number already used, so one invoice saved straight through the
--    API as INV-2026-999999999 would have sent every later number for the
--    year past a billion. invoices_guard_number, for anyone signed in through
--    the app (owner included):
--      - an invoice's number, once it has one, stays: a change is quietly
--        put back (and the row stamped, so that device takes it back);
--      - a new number more than 100 past the business's last one for that
--        year (the counter, or the highest used) is refused.
--    The app never changes a number and only ever uses the counter's, so it
--    is never held back by this.
--
-- Additive and safe to run twice. Grants are explicit: a missing GRANT once
-- read as "permission denied" (42501) for a morning (migration 009).

-- ------------------------------------------------- 1. who may touch which ---
-- True when the caller is a technician in the job's own business and the job
-- is theirs (assigned to their email, or to nobody). Security definer so the
-- invoice rules below can ask it without running into the rules on jobs and
-- user_roles; it answers only for the caller.
create or replace function public.tech_may_invoice_job(p_job_id text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (
    select 1
    from public.user_roles r
    join public.jobs j on j.org_id = r.org_id
    where r.user_id = auth.uid()
      and r.role = 'technician'
      and r.org_id is not null
      and p_job_id is not null
      and j.id = p_job_id
      and public.owns_job(j.assigned_to)
  );
$fn$;

comment on function public.tech_may_invoice_job(text) is
  'True when the caller is a technician of the job''s own business and the job '
  'is theirs by owns_job(). Used by the technician invoice rules (057).';

revoke all on function public.tech_may_invoice_job(text) from public, anon;
grant execute on function public.tech_may_invoice_job(text) to authenticated;

drop policy if exists "org technician can read own job invoices" on public.invoices;
create policy "org technician can read own job invoices" on public.invoices
  for select to authenticated
  using (org_id = public.my_org_id() and public.tech_may_invoice_job(job_id));

drop policy if exists "org technician can add own job invoices" on public.invoices;
create policy "org technician can add own job invoices" on public.invoices
  for insert to authenticated
  with check (org_id = public.my_org_id() and public.tech_may_invoice_job(job_id));

drop policy if exists "org technician can change own job invoices" on public.invoices;
create policy "org technician can change own job invoices" on public.invoices
  for update to authenticated
  using (org_id = public.my_org_id() and public.tech_may_invoice_job(job_id))
  with check (org_id = public.my_org_id() and public.tech_may_invoice_job(job_id));

-- No delete rule for technicians, on purpose (see the header).

-- --------------------------------------------------- 2. the counter ---
create table if not exists public.invoice_counters (
  org_id      uuid not null references public.organisations(id) on delete cascade,
  year        integer not null check (year between 2000 and 2999),
  last_number integer not null default 0 check (last_number >= 0),
  updated_at  timestamptz not null default now(),
  primary key (org_id, year)
);

comment on table public.invoice_counters is
  'The last invoice number given out, per business and year. Read and written '
  'only by public.next_invoice_number(); clients have no access at all.';

alter table public.invoice_counters enable row level security;
-- No policies: nothing gets in through the API.
revoke all on public.invoice_counters from public, anon, authenticated;
grant select, insert, update on public.invoice_counters to service_role;

create index if not exists invoices_org_number_idx on public.invoices (org_id, number);

-- p_year is the phone's own calendar year (an invoice made at 8am on
-- 1 January in Sydney is still 31 December on the server's clock). Only this
-- year, last year or next year is accepted.
create or replace function public.next_invoice_number(p_year integer default null)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  me        uuid := auth.uid();
  org       uuid;
  this_year integer := extract(year from (now() at time zone 'Australia/Sydney'))::integer;
  yr        integer;
  prefix    text;
  used      integer;
  last_n    integer;
  n         integer;
begin
  if me is null then
    raise exception 'Sign in again to get an invoice number.' using errcode = '28000';
  end if;
  select r.org_id into org
    from public.user_roles r
   where r.user_id = me and r.org_id is not null and r.role in ('admin', 'technician');
  if org is null then
    raise exception 'Only people in the business can number its invoices.' using errcode = '42501';
  end if;

  yr := coalesce(p_year, this_year);
  if yr < this_year - 1 or yr > this_year + 1 then
    raise exception 'An invoice number can only be for this year.' using errcode = '22023';
  end if;
  prefix := 'INV-' || yr::text || '-';

  -- The business's row for the year, made on first use, then locked: anyone
  -- else asking waits here until this one is done.
  insert into public.invoice_counters (org_id, year) values (org, yr)
  on conflict (org_id, year) do nothing;
  select c.last_number into last_n
    from public.invoice_counters c
   where c.org_id = org and c.year = yr
     for update;

  -- Never below a number this business already used this year.
  select coalesce(max((substring(i.number from ('^INV-' || yr::text || '-([0-9]{1,9})$')))::integer), 0)
    into used
    from public.invoices i
   where i.org_id = org and i.number like (prefix || '%');

  n := greatest(coalesce(last_n, 0), coalesce(used, 0)) + 1;
  update public.invoice_counters
     set last_number = n, updated_at = now()
   where org_id = org and year = yr;

  return prefix || case when n < 10000 then lpad(n::text, 4, '0') else n::text end;
end
$fn$;

comment on function public.next_invoice_number(integer) is
  'Hands out the next invoice number for the caller''s business, INV-<year>-0001 '
  'onwards, above every number that business has used. Members only (057).';

revoke all on function public.next_invoice_number(integer) from public, anon;
grant execute on function public.next_invoice_number(integer) to authenticated;

-- --------------------------------------- 4. numbers cannot be pushed around ---
-- Security definer so it can see the counter and every invoice of the
-- business (a technician sees only their own). That makes current_user the
-- owner in here, so who is writing is read from the API's own claims: the
-- app's logins are 'authenticated' and 'anon'. The Edge Functions
-- ('service_role') and SQL run by hand are not held back.
create or replace function public.invoices_guard_number()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  claims  text := nullif(current_setting('request.jwt.claims', true), '');
  caller  text;
  m       text[];
  yr      integer;
  n       numeric;
  last_n  integer;
  used    integer;
begin
  caller := coalesce(case when claims is not null then claims::jsonb ->> 'role' end,
                     nullif(current_setting('request.jwt.claim.role', true), ''), '');
  if caller not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if new.number is not distinct from old.number then
      return new;
    end if;
    if coalesce(old.number, '') <> '' then
      -- Given once, kept: the device that tried takes it back at its next sync.
      new.number := old.number;
      new.updated_at := greatest(coalesce(new.updated_at, 0), coalesce(old.updated_at, 0)) + 1;
      return new;
    end if;
  end if;
  m := regexp_match(coalesce(new.number, ''), '^INV-([0-9]{4})-([0-9]{1,15})$');
  if m is null or new.org_id is null then
    return new;
  end if;
  yr := m[1]::integer;
  n := m[2]::numeric;
  select c.last_number into last_n
    from public.invoice_counters c
   where c.org_id = new.org_id and c.year = yr;
  select coalesce(max((substring(i.number from ('^INV-' || yr::text || '-([0-9]{1,9})$')))::integer), 0)
    into used
    from public.invoices i
   where i.org_id = new.org_id and i.number like ('INV-' || yr::text || '-%') and i.id <> new.id;
  if n > greatest(coalesce(last_n, 0), coalesce(used, 0)) + 100 then
    raise exception 'Invoice number % is far past this business''s last one, so it was not saved.', new.number
      using errcode = '22023';
  end if;
  return new;
end
$fn$;

comment on function public.invoices_guard_number() is
  'Keeps an invoice number once given and refuses one far past the business''s '
  'last, for the app''s logins (057, v209 review).';

revoke all on function public.invoices_guard_number() from public, anon, authenticated;

drop trigger if exists invoices_guard_number on public.invoices;
create trigger invoices_guard_number
  before insert or update on public.invoices
  for each row execute function public.invoices_guard_number();

-- ------------------------------------------------------ 3. the backstop ---
do $chk$
begin
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'invoices_org_number_unique') then
    if exists (
      select 1 from public.invoices
       where coalesce(number, '') <> ''
       group by org_id, number
      having count(*) > 1
    ) then
      raise notice 'Two invoices in one business share a number, so invoices_org_number_unique was not made. Renumber one and run this file again.';
    else
      create unique index invoices_org_number_unique
        on public.invoices (org_id, number)
        where coalesce(number, '') <> '';
    end if;
  end if;
end
$chk$;

-- --------------------------------------------------------------- check ---
select
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'invoices'
     and policyname like 'org technician can %')                              as technician_invoice_rules,
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'invoices'
     and policyname like 'org admin can %')                                   as owner_invoice_rules,
  (select count(*) from public.invoice_counters)                             as counters,
  exists (select 1 from pg_indexes where schemaname = 'public'
            and indexname = 'invoices_org_number_unique')                     as unique_numbers,
  exists (select 1 from pg_trigger where tgname = 'invoices_guard_number')    as number_guard;
