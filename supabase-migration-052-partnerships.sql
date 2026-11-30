-- 052: partner businesses (v197, 30 Nov 2026). Stage 1 of the shared pool.
--
-- Tal: two separate businesses (one part-owned 50/50, the other owned
-- outright by someone else) pool their jobs and technicians while each keeps
-- its own clients and branding. "This is something that has to be opted in
-- for both businesses."
--
-- This file is ONLY the pairing. Nothing about either business's jobs,
-- clients, diary or people becomes visible to the other because of it: no
-- existing policy is changed, and the pooled jobs come in a later stage with
-- their own policies, each of which will name the partnership on purpose.
--
-- HOW TWO BUSINESSES PAIR
--   1. An admin of business A makes a pairing code (partner_invite_create).
--      The code is shown to them once. Only its SHA-256 is kept here, so the
--      database never holds a code anyone could read back and use.
--   2. They give it to business B's admin themselves, by phone or in person.
--      Scope sends nothing.
--   3. B's admin types it in, sees A's name (partner_invite_preview), and
--      accepts (partner_accept). Only then is there a partnership.
--   4. Either admin can end it at any time (partner_end). Ending is kept, not
--      deleted: the weekly report and anyone asking later need to see when it
--      started and stopped.
-- A code works once, for 7 days, and making a new one cancels the old.
-- One partner per business for now: the colour-coding and the weekly report
-- are designed for two businesses, and a third is a decision for Tal.
--
-- Wrong codes are counted per business and stopped at 10 an hour. A code is
-- 12 characters from a 31-character alphabet, so guessing is hopeless anyway,
-- and only an admin of a real business (which only the platform owner can
-- create, 043) can try at all.
--
-- Additive and safe to run twice.

-- ---------------------------------------------------------- the pairs ---
create table if not exists public.partnerships (
  id                 uuid primary key default gen_random_uuid(),
  -- org_a made the code, org_b accepted it. Otherwise the two are equal.
  org_a              uuid not null references public.organisations(id) on delete cascade,
  org_b              uuid not null references public.organisations(id) on delete cascade,
  status             text not null default 'active' check (status in ('active', 'ended')),
  started_at         timestamptz not null default now(),
  invited_by         uuid,
  invited_by_email   text not null default '' check (char_length(invited_by_email) <= 200),
  accepted_by        uuid,
  accepted_by_email  text not null default '' check (char_length(accepted_by_email) <= 200),
  ended_at           timestamptz,
  ended_by           uuid,
  ended_by_email     text not null default '' check (char_length(ended_by_email) <= 200),
  ended_by_org       uuid,
  end_note           text not null default '' check (char_length(end_note) <= 500),
  constraint partnerships_two_businesses check (org_a <> org_b)
);

comment on table public.partnerships is
  'Two businesses that both agreed to pool jobs and technicians. Made only by '
  'partner_accept, ended only by partner_end; never deleted. Being in an '
  'active row opens nothing by itself: each shared thing has its own policy.';

-- A business is in at most one active pair. These catch a business twice on
-- the same side; partner_accept checks both sides under a lock.
create unique index if not exists partnerships_one_active_a on public.partnerships (org_a) where status = 'active';
create unique index if not exists partnerships_one_active_b on public.partnerships (org_b) where status = 'active';

alter table public.partnerships enable row level security;

drop policy if exists "members of either business can read their partnership" on public.partnerships;
create policy "members of either business can read their partnership" on public.partnerships
  for select to authenticated
  using (org_a = public.my_org_id() or org_b = public.my_org_id());

revoke all on public.partnerships from anon, authenticated;
grant select on public.partnerships to authenticated;
grant select on public.partnerships to service_role;

-- ---------------------------------------------------------- the codes ---
create table if not exists public.partnership_invites (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references public.organisations(id) on delete cascade,
  code_hash         text not null unique,
  created_by        uuid,
  created_by_email  text not null default '' check (char_length(created_by_email) <= 200),
  created_at        timestamptz not null default now(),
  expires_at        timestamptz not null,
  used_at           timestamptz,
  used_by_org       uuid,
  cancelled_at      timestamptz
);

comment on table public.partnership_invites is
  'Pairing codes, as SHA-256 only. Nobody reads this through the API: '
  'partner_status says whether a code is waiting, never what it was.';

alter table public.partnership_invites enable row level security;
revoke all on public.partnership_invites from anon, authenticated;
grant select on public.partnership_invites to service_role;

-- --------------------------------------------------------- the record ---
create table if not exists public.partnership_events (
  id              uuid primary key default gen_random_uuid(),
  partnership_id  uuid references public.partnerships(id) on delete cascade,
  -- The business whose admin did it.
  org_id          uuid not null references public.organisations(id) on delete cascade,
  user_id         uuid,
  user_email      text not null default '' check (char_length(user_email) <= 200),
  kind            text not null check (kind in ('invite_made', 'invite_cancelled', 'accepted', 'ended', 'code_wrong')),
  note            text not null default '' check (char_length(note) <= 500),
  at              timestamptz not null default now()
);

create index if not exists partnership_events_org_idx on public.partnership_events (org_id, at desc);
create index if not exists partnership_events_pair_idx on public.partnership_events (partnership_id, at desc);

alter table public.partnership_events enable row level security;

drop policy if exists "admins of either business can read partnership events" on public.partnership_events;
create policy "admins of either business can read partnership events" on public.partnership_events
  for select to authenticated
  using (public.is_admin() and (
    org_id = public.my_org_id()
    or partnership_id in (select p.id from public.partnerships p
                          where p.org_a = public.my_org_id() or p.org_b = public.my_org_id())));

revoke all on public.partnership_events from anon, authenticated;
grant select on public.partnership_events to authenticated;
grant select on public.partnership_events to service_role;

-- ------------------------------------------------------------ helpers ---
-- The caller's partner business while a partnership is active, else null.
-- Later stages build their policies on this one function.
create or replace function public.my_partner_org_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select case when p.org_a = public.my_org_id() then p.org_b else p.org_a end
  from public.partnerships p
  where p.status = 'active' and public.my_org_id() in (p.org_a, p.org_b)
  limit 1;
$$;

-- Twelve characters, no 0/O, 1/I/L: read out over the phone without
-- mistakes. Bytes 6 and 8 of a v4 uuid carry fixed bits, so they are skipped.
create or replace function public.partner_new_code()
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  raw bytea := uuid_send(gen_random_uuid());
  pos int[] := array[0, 1, 2, 3, 4, 5, 7, 9, 10, 11, 12, 13];
  out text := '';
  i int;
begin
  foreach i in array pos loop
    out := out || substr(alphabet, (get_byte(raw, i) % 31) + 1, 1);
  end loop;
  return out;
end;
$$;

-- What a person typed, as the twelve characters, or '' if it cannot be one.
create or replace function public.partner_clean_code(p_code text)
returns text
language sql
immutable
set search_path = public
as $$
  select case when c ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{12}$' then c else '' end
  from (select upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')) as c) s;
$$;

create or replace function public.partner_code_hash(p_clean text)
returns text
language sql
immutable
set search_path = public
as $$
  select encode(sha256(convert_to(p_clean, 'UTF8')), 'hex');
$$;

create or replace function public.partner_in_pair(p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.partnerships p where p.status = 'active' and p_org in (p.org_a, p.org_b));
$$;

-- ------------------------------------------------ admin: make a code ---
create or replace function public.partner_invite_create()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  org uuid := public.my_org_id();
  who text := lower(coalesce(auth.jwt() ->> 'email', ''));
  code text;
  expires timestamptz := now() + interval '7 days';
begin
  if org is null or not public.is_admin() then
    raise exception 'Only the business owner can pair with a partner business.';
  end if;
  if public.partner_in_pair(org) then
    raise exception 'You already have a partner business. End that partnership before making a new code.';
  end if;
  update public.partnership_invites set cancelled_at = now()
    where org_id = org and used_at is null and cancelled_at is null;
  code := public.partner_new_code();
  insert into public.partnership_invites (org_id, code_hash, created_by, created_by_email, expires_at)
    values (org, public.partner_code_hash(code), auth.uid(), who, expires);
  insert into public.partnership_events (org_id, user_id, user_email, kind)
    values (org, auth.uid(), who, 'invite_made');
  return jsonb_build_object('code', code, 'expiresAt', expires);
end;
$$;

create or replace function public.partner_invite_cancel()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  org uuid := public.my_org_id();
  who text := lower(coalesce(auth.jwt() ->> 'email', ''));
  n int;
begin
  if org is null or not public.is_admin() then
    raise exception 'Only the business owner can pair with a partner business.';
  end if;
  update public.partnership_invites set cancelled_at = now()
    where org_id = org and used_at is null and cancelled_at is null;
  get diagnostics n = row_count;
  if n > 0 then
    insert into public.partnership_events (org_id, user_id, user_email, kind)
      values (org, auth.uid(), who, 'invite_cancelled');
  end if;
  return jsonb_build_object('cancelled', n);
end;
$$;

-- ------------------------------------------- admin: use a code from them ---
-- Shared by preview and accept. A refusal is an answer, not an error, so a
-- wrong code can be counted: raising would roll the count back.
-- Reasons: not-a-code, too-many-tries, wrong-code, code-finished, own-code,
-- you-have-a-partner, they-have-a-partner.
create or replace function public.partner_check_code(p_code text, p_org uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  clean text := public.partner_clean_code(p_code);
  inv public.partnership_invites;
  biz record;
begin
  if (select count(*) from public.partnership_events e
        where e.org_id = p_org and e.kind = 'code_wrong' and e.at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('ok', false, 'reason', 'too-many-tries');
  end if;
  if clean = '' then return jsonb_build_object('ok', false, 'reason', 'not-a-code'); end if;
  select * into inv from public.partnership_invites where code_hash = public.partner_code_hash(clean);
  if not found then
    insert into public.partnership_events (org_id, user_id, user_email, kind)
      values (p_org, auth.uid(), lower(coalesce(auth.jwt() ->> 'email', '')), 'code_wrong');
    return jsonb_build_object('ok', false, 'reason', 'wrong-code');
  end if;
  if inv.used_at is not null or inv.cancelled_at is not null or inv.expires_at <= now() then
    return jsonb_build_object('ok', false, 'reason', 'code-finished');
  end if;
  if inv.org_id = p_org then return jsonb_build_object('ok', false, 'reason', 'own-code'); end if;
  if public.partner_in_pair(p_org) then return jsonb_build_object('ok', false, 'reason', 'you-have-a-partner'); end if;
  if public.partner_in_pair(inv.org_id) then return jsonb_build_object('ok', false, 'reason', 'they-have-a-partner'); end if;
  select coalesce(nullif(btrim(o.trading_name), ''), o.name) as name, o.brand_colour into biz
    from public.organisations o where o.id = inv.org_id;
  return jsonb_build_object('ok', true, 'inviteId', inv.id, 'orgId', inv.org_id,
    'business', jsonb_build_object('name', biz.name, 'brandColour', biz.brand_colour));
end;
$$;

create or replace function public.partner_invite_preview(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  org uuid := public.my_org_id();
  res jsonb;
begin
  if org is null or not public.is_admin() then
    raise exception 'Only the business owner can pair with a partner business.';
  end if;
  res := public.partner_check_code(p_code, org);
  -- The other business's id stays here.
  return res - 'inviteId' - 'orgId';
end;
$$;

create or replace function public.partner_accept(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  org uuid := public.my_org_id();
  who text := lower(coalesce(auth.jwt() ->> 'email', ''));
  res jsonb;
  inv public.partnership_invites;
  pair uuid;
begin
  if org is null or not public.is_admin() then
    raise exception 'Only the business owner can pair with a partner business.';
  end if;
  -- Two acceptances at once must not make a business part of two pairs.
  perform pg_advisory_xact_lock(hashtext('scope-partnerships'));
  res := public.partner_check_code(p_code, org);
  if not (res ->> 'ok')::boolean then return res; end if;
  select * into inv from public.partnership_invites where id = (res ->> 'inviteId')::uuid;
  insert into public.partnerships (org_a, org_b, invited_by, invited_by_email, accepted_by, accepted_by_email)
    values (inv.org_id, org, inv.created_by, inv.created_by_email, auth.uid(), who)
    returning id into pair;
  update public.partnership_invites set used_at = now(), used_by_org = org where id = inv.id;
  -- Any other code either business had waiting is finished: they are paired.
  update public.partnership_invites set cancelled_at = now()
    where org_id in (inv.org_id, org) and used_at is null and cancelled_at is null;
  insert into public.partnership_events (partnership_id, org_id, user_id, user_email, kind)
    values (pair, org, auth.uid(), who, 'accepted');
  return jsonb_build_object('ok', true, 'partnershipId', pair, 'business', res -> 'business');
end;
$$;

-- -------------------------------------------------------- admin: end it ---
create or replace function public.partner_end(p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  org uuid := public.my_org_id();
  who text := lower(coalesce(auth.jwt() ->> 'email', ''));
  pair uuid;
begin
  if org is null or not public.is_admin() then
    raise exception 'Only the business owner can end a partnership.';
  end if;
  update public.partnerships set status = 'ended', ended_at = now(), ended_by = auth.uid(),
      ended_by_email = who, ended_by_org = org, end_note = left(btrim(coalesce(p_note, '')), 500)
    where status = 'active' and org in (org_a, org_b)
    returning id into pair;
  if pair is null then raise exception 'There is no partnership to end.'; end if;
  insert into public.partnership_events (partnership_id, org_id, user_id, user_email, kind, note)
    values (pair, org, auth.uid(), who, 'ended', left(btrim(coalesce(p_note, '')), 500));
  return jsonb_build_object('ok', true, 'partnershipId', pair);
end;
$$;

-- ---------------------------------------------------- anyone: the state ---
-- Every member sees who the partner is (later stages colour jobs by it).
-- Only an admin sees the waiting code and the history.
create or replace function public.partner_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  org uuid := public.my_org_id();
  adm boolean := public.is_admin();
  p public.partnerships;
  other uuid;
  res jsonb;
begin
  if org is null then raise exception 'Your account is not linked to a business yet.'; end if;
  res := jsonb_build_object('isAdmin', adm, 'partnership', null, 'invite', null, 'history', '[]'::jsonb);
  select * into p from public.partnerships x where x.status = 'active' and org in (x.org_a, x.org_b) limit 1;
  if found then
    other := case when p.org_a = org then p.org_b else p.org_a end;
    res := res || jsonb_build_object('partnership', jsonb_build_object(
      'id', p.id, 'since', p.started_at, 'weInvited', p.org_a = org,
      'partner', (select jsonb_build_object('id', o.id,
          'name', coalesce(nullif(btrim(o.trading_name), ''), o.name),
          'brandColour', o.brand_colour, 'phone', o.phone, 'email', o.email)
        from public.organisations o where o.id = other)));
  end if;
  if adm then
    res := res || jsonb_build_object('invite', (
      select jsonb_build_object('createdAt', i.created_at, 'expiresAt', i.expires_at)
      from public.partnership_invites i
      where i.org_id = org and i.used_at is null and i.cancelled_at is null and i.expires_at > now()
      order by i.created_at desc limit 1));
    res := res || jsonb_build_object('history', coalesce((
      select jsonb_agg(h order by h.at desc) from (
        select e.kind, e.at, e.note, e.user_email as "byEmail",
               coalesce(nullif(btrim(o.trading_name), ''), o.name) as "byBusiness",
               (e.org_id = org) as "byUs"
        from public.partnership_events e
        join public.organisations o on o.id = e.org_id
        where e.org_id = org
           or e.partnership_id in (select x.id from public.partnerships x where org in (x.org_a, x.org_b))
        order by e.at desc limit 20) h), '[]'::jsonb));
  end if;
  return res;
end;
$$;

-- ------------------------------------------------------------- access ---
revoke execute on function public.my_partner_org_id() from public, anon;
revoke execute on function public.partner_new_code() from public, anon, authenticated;
revoke execute on function public.partner_clean_code(text) from public, anon;
revoke execute on function public.partner_code_hash(text) from public, anon, authenticated;
revoke execute on function public.partner_in_pair(uuid) from public, anon, authenticated;
revoke execute on function public.partner_check_code(text, uuid) from public, anon, authenticated;
revoke execute on function public.partner_invite_create() from public, anon;
revoke execute on function public.partner_invite_cancel() from public, anon;
revoke execute on function public.partner_invite_preview(text) from public, anon;
revoke execute on function public.partner_accept(text) from public, anon;
revoke execute on function public.partner_end(text) from public, anon;
revoke execute on function public.partner_status() from public, anon;

grant execute on function public.my_partner_org_id() to authenticated, service_role;
grant execute on function public.partner_clean_code(text) to authenticated;
grant execute on function public.partner_invite_create() to authenticated;
grant execute on function public.partner_invite_cancel() to authenticated;
grant execute on function public.partner_invite_preview(text) to authenticated;
grant execute on function public.partner_accept(text) to authenticated;
grant execute on function public.partner_end(text) to authenticated;
grant execute on function public.partner_status() to authenticated;

-- --------------------------------------------------------------- check ---
select
  (select count(*) from information_schema.tables
     where table_schema = 'public' and table_name in ('partnerships', 'partnership_invites', 'partnership_events')) as tables,
  (select count(*) from information_schema.role_table_grants
     where table_schema = 'public' and table_name like 'partnership%' and grantee in ('anon', 'authenticated')
       and privilege_type in ('INSERT', 'UPDATE', 'DELETE')) as writable_through_api;
