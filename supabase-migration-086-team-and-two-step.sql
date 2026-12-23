-- 086: batch 2 of the v244 audit fixes, second half (v247, 23 Dec 2026).
--
-- WHY. Tal asked for an audit of Scope on 22 Dec 2026 ("Audit this app"),
-- then said "yes go ahead with batch 1 and 2", and then "keep going".
-- Batch 1 was migration 084, the first half of batch 2 was 085. This file is
-- the database part of batch 2's second half. Each part below is its own
-- section, says which audit item it is for, and is safe to run twice.
-- Nothing here changes how an existing business works unless its section
-- says so.
--
-- ===========================================================================
-- SECTION A. OWNERS ADD AND REMOVE THEIR OWN STAFF (audit PROD-3, and P11)
-- ===========================================================================
--
-- WHAT IT DOES, IN PLAIN WORDS.
--
--   A1. INVITES. An owner (role 'admin') makes a one-time invite for a
--       technician or another owner, with a name if they like. Scope makes
--       a long random code; the app shows the link with the code in it, and
--       the OWNER sends it themselves (Scope sends nothing). Only a hash of
--       the code is kept (team_invites.code_hash), so nobody reading the
--       table, the owner included, can rebuild a link. An invite works once,
--       for 7 days, and the owner can cancel it. At most 20 can wait at a
--       time per business.
--   A2. JOINING. The person opens the link (join-team.html) and signs in or
--       makes a login with an email and password. The team-invite Edge
--       Function (service role) checks the code and adds them to the
--       business in the role the owner chose (team_invite_redeem). Refused,
--       in a sentence: a wrong, used, cancelled or expired code, a login that
--       already belongs to another business (one business per login: that is
--       how my_org_id works), or a subcontractor's login. Wrong codes from
--       one place and wrong passwords on one invite are limited (20 and 5 an
--       hour: team_join_tries, team_invites.failed_tries).
--   A3. REMOVING. The owner removes someone (team_member_remove): never
--       themselves, never the last owner. In one step: their open jobs go to
--       the person the owner chose or to nobody; their team row is deleted
--       (which also switches the business's calendar link off: migration
--       084's trigger calendar_feed_revoke_on_leave); a row in team_removals
--       records it; and every login session they have is ended on the
--       server (auth.sessions; their refresh tokens go with them), so every
--       phone and computer they use is signed out at its next refresh. Their
--       reports, photos and invoices stay with the business.
--   A4. THE PHONE WIPES ITSELF, ONLY ON A DEFINITE ANSWER. While someone is
--       on a team, each of their phones registers a random secret
--       (team_devices, hash only). team_removed_check answers one question
--       for whoever holds that secret: was this person removed from this
--       business after this phone was registered, and are they still out?
--       Only a "yes" from here makes a phone delete the business's work (the
--       app: team-leave.js). Nothing else does: no network error, no expired
--       session, no missing team row. The answer needs no login, because the
--       removed person's sessions have been ended.
--
--   For every business today nothing changes: no invite, no removal, no
--   device exists until someone uses the new screens. No existing table
--   loses a grant; user_roles gets no new grant at all (it is still written
--   only by security definer functions and the dashboard).
--
-- NEW TABLES are closed to everyone first ("revoke all ... from public,
-- anon, authenticated, service_role") and opened column by column.
-- Functions pin search_path; execute is revoked from public, anon,
-- authenticated and service_role and given back only where needed.

-- ----------------------------------------------------------------- A1 ---
create table if not exists public.team_invites (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.organisations(id) on delete cascade,
  role           text not null check (role in ('admin', 'technician')),
  name           text not null default '' check (char_length(name) <= 80),
  code_hash      text not null unique check (code_hash ~ '^[a-f0-9]{64}$'),
  created_by     uuid,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null,
  used_at        timestamptz,
  used_by        uuid,
  revoked_at     timestamptz,
  failed_tries   integer not null default 0,
  last_failed_at timestamptz
);
comment on table public.team_invites is
  'One-time invites to join a business''s team (086, audit PROD-3). The code '
  'is kept as SHA-256 only. Owners read their own business''s invites (no '
  'hash); made, cancelled and used only through security definer functions.';
create index if not exists team_invites_org_idx on public.team_invites (org_id, created_at desc);

alter table public.team_invites enable row level security;
revoke all on public.team_invites from public, anon, authenticated, service_role;
grant select (id, org_id, role, name, created_at, expires_at, used_at, revoked_at)
  on public.team_invites to authenticated;
drop policy if exists "team owner reads invites" on public.team_invites;
create policy "team owner reads invites" on public.team_invites
  for select to authenticated
  using (org_id = public.my_org_id() and public.is_admin());

-- Wrong codes, by where they came from (a hash of the address the Edge
-- Function saw, never the address). Only the functions below touch it.
create table if not exists public.team_join_tries (
  id       bigserial primary key,
  at       timestamptz not null default now(),
  who_hash text not null check (who_hash ~ '^[a-f0-9]{64}$'),
  kind     text not null check (kind in ('wrong-code', 'wrong-password'))
);
create index if not exists team_join_tries_who_idx on public.team_join_tries (who_hash, at desc);
alter table public.team_join_tries enable row level security;
revoke all on public.team_join_tries from public, anon, authenticated, service_role;
revoke all on sequence public.team_join_tries_id_seq from public, anon, authenticated, service_role;

create table if not exists public.team_removals (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organisations(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  removed_by uuid,
  removed_at timestamptz not null default now()
);
comment on table public.team_removals is
  'Who was removed from which business, when (086, audit PROD-3). The '
  'removed person reads their own rows only; written only by team_member_remove.';
create index if not exists team_removals_user_idx on public.team_removals (user_id, org_id, removed_at desc);
alter table public.team_removals enable row level security;
revoke all on public.team_removals from public, anon, authenticated, service_role;
grant select (id, org_id, user_id, removed_at) on public.team_removals to authenticated;
drop policy if exists "removed person reads own removals" on public.team_removals;
create policy "removed person reads own removals" on public.team_removals
  for select to authenticated
  using (user_id = auth.uid());

create table if not exists public.team_devices (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  org_id      uuid not null references public.organisations(id) on delete cascade,
  secret_hash text not null unique check (secret_hash ~ '^[a-f0-9]{64}$'),
  created_at  timestamptz not null default now()
);
comment on table public.team_devices is
  'A random secret per phone per team member, as SHA-256 only (086). It lets '
  'a phone ask team_removed_check whether its person was removed, with no login.';
create index if not exists team_devices_user_idx on public.team_devices (user_id, org_id);
alter table public.team_devices enable row level security;
revoke all on public.team_devices from public, anon, authenticated, service_role;

-- The hash every part of this section uses (the same as partner codes, 052).
create or replace function public.team_code_hash(p_code text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select encode(sha256(convert_to(coalesce(p_code, ''), 'UTF8')), 'hex');
$$;

-- A name typed by a person: one line, no control characters, at most 80.
create or replace function public.team_clean_name(p_name text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select left(btrim(regexp_replace(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g')), 80);
$$;

-- The owner makes an invite. Returns the code ONCE; it is never kept.
create or replace function public.team_invite_create(p_role text, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me      uuid := auth.uid();
  org     uuid := public.my_org_id();
  clean   text := public.team_clean_name(p_name);
  code    text;
  expires timestamptz := now() + interval '7 days';
  new_id  uuid;
begin
  if me is null then
    raise exception 'Sign in again to invite someone.' using errcode = '28000';
  end if;
  if org is null or not public.is_admin() then
    raise exception 'Only the business owner can invite people to the team.' using errcode = '42501';
  end if;
  if coalesce(p_role, '') not in ('admin', 'technician') then
    raise exception 'An invite is for a technician or an owner.' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_name, ''))) > 80 then
    raise exception 'A name can be at most 80 characters.' using errcode = '22023';
  end if;
  if (select count(*) from public.team_invites i
        where i.org_id = org and i.used_at is null and i.revoked_at is null and i.expires_at > now()) >= 20 then
    raise exception 'You have 20 invites waiting. Cancel some before you make another.' using errcode = '54000';
  end if;
  code := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.team_invites (org_id, role, name, code_hash, created_by, expires_at)
    values (org, p_role, clean, public.team_code_hash(code), me, expires)
    returning id into new_id;
  return jsonb_build_object('id', new_id, 'code', code, 'role', p_role, 'name', clean, 'expiresAt', expires);
end;
$$;

create or replace function public.team_invite_cancel(p_invite uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  org uuid := public.my_org_id();
  inv public.team_invites;
begin
  if auth.uid() is null then
    raise exception 'Sign in again to cancel an invite.' using errcode = '28000';
  end if;
  if org is null or not public.is_admin() then
    raise exception 'Only the business owner can cancel an invite.' using errcode = '42501';
  end if;
  select * into inv from public.team_invites where id = p_invite for update;
  if not found or inv.org_id is distinct from org then
    raise exception 'That invite is not one of yours.' using errcode = '42501';
  end if;
  if inv.used_at is not null then
    raise exception 'That invite has been used already. To take the person off the team, remove them.' using errcode = '55000';
  end if;
  if inv.revoked_at is null then
    update public.team_invites set revoked_at = now() where id = inv.id;
  end if;
  return jsonb_build_object('cancelled', true, 'id', inv.id);
end;
$$;

-- ----------------------------------------------------------------- A2 ---
-- Is this code good for joining? Called by the team-invite Edge Function
-- only (service role), before anything is made. A refusal is an answer, not
-- an error, so a wrong code is counted (raising would undo the count).
-- Reasons: not-a-code, too-many-tries, not-found, used, cancelled, expired.
create or replace function public.team_invite_check(p_code text, p_who text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  who text := case when coalesce(p_who, '') ~ '^[a-f0-9]{64}$' then p_who else repeat('0', 64) end;
  inv public.team_invites;
  biz text;
begin
  if (select count(*) from public.team_join_tries t
        where t.who_hash = who and t.at > now() - interval '1 hour') >= 20 then
    return jsonb_build_object('ok', false, 'reason', 'too-many-tries');
  end if;
  if coalesce(p_code, '') !~ '^[a-f0-9]{64}$' then
    insert into public.team_join_tries (who_hash, kind) values (who, 'wrong-code');
    return jsonb_build_object('ok', false, 'reason', 'not-a-code');
  end if;
  select * into inv from public.team_invites where code_hash = public.team_code_hash(p_code);
  if not found then
    insert into public.team_join_tries (who_hash, kind) values (who, 'wrong-code');
    return jsonb_build_object('ok', false, 'reason', 'not-found');
  end if;
  if inv.used_at is not null then return jsonb_build_object('ok', false, 'reason', 'used'); end if;
  if inv.revoked_at is not null then return jsonb_build_object('ok', false, 'reason', 'cancelled'); end if;
  if inv.expires_at <= now() then return jsonb_build_object('ok', false, 'reason', 'expired'); end if;
  if inv.failed_tries >= 5 and inv.last_failed_at > now() - interval '1 hour' then
    return jsonb_build_object('ok', false, 'reason', 'too-many-tries');
  end if;
  select coalesce(nullif(btrim(o.trading_name), ''), o.name) into biz from public.organisations o where o.id = inv.org_id;
  return jsonb_build_object('ok', true, 'business', coalesce(biz, ''), 'role', inv.role, 'name', inv.name);
end;
$$;

-- A wrong password typed against an existing login on this invite.
create or replace function public.team_invite_failed_signin(p_code text, p_who text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.team_invites
     set failed_tries = case when last_failed_at > now() - interval '1 hour' then failed_tries + 1 else 1 end,
         last_failed_at = now()
   where code_hash = public.team_code_hash(p_code);
  if coalesce(p_who, '') ~ '^[a-f0-9]{64}$' then
    insert into public.team_join_tries (who_hash, kind) values (p_who, 'wrong-password');
  end if;
end;
$$;

-- Adds the login to the business in the invite's role, once. Service role
-- only: the Edge Function has proved who p_user is (it made the login, or
-- the person typed its password) before it calls this.
-- Reasons: not-found, used, cancelled, expired, no-login, already-member,
-- other-business, subcontractor.
create or replace function public.team_invite_redeem(p_code text, p_user uuid, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  inv   public.team_invites;
  mail  text;
  have  public.user_roles;
  biz   text;
  shown text;
begin
  if coalesce(p_code, '') !~ '^[a-f0-9]{64}$' then return jsonb_build_object('ok', false, 'reason', 'not-found'); end if;
  select * into inv from public.team_invites where code_hash = public.team_code_hash(p_code) for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not-found'); end if;
  if inv.used_at is not null then return jsonb_build_object('ok', false, 'reason', 'used'); end if;
  if inv.revoked_at is not null then return jsonb_build_object('ok', false, 'reason', 'cancelled'); end if;
  if inv.expires_at <= now() then return jsonb_build_object('ok', false, 'reason', 'expired'); end if;
  select lower(btrim(u.email)) into mail from auth.users u where u.id = p_user;
  if mail is null then return jsonb_build_object('ok', false, 'reason', 'no-login'); end if;
  select coalesce(nullif(btrim(o.trading_name), ''), o.name) into biz from public.organisations o where o.id = inv.org_id;
  select * into have from public.user_roles r where r.user_id = p_user;
  if found then
    if have.org_id = inv.org_id then
      return jsonb_build_object('ok', true, 'already', true, 'business', coalesce(biz, ''), 'role', have.role);
    end if;
    return jsonb_build_object('ok', false, 'reason', 'other-business');
  end if;
  if exists (select 1 from public.subcontractors s where s.user_id = p_user and s.status in ('pending', 'active')) then
    return jsonb_build_object('ok', false, 'reason', 'subcontractor');
  end if;
  shown := coalesce(nullif(public.team_clean_name(p_name), ''), inv.name);
  insert into public.user_roles (user_id, email, role, org_id, display_name)
    values (p_user, mail, inv.role, inv.org_id, shown);
  update public.team_invites set used_at = now(), used_by = p_user where id = inv.id;
  return jsonb_build_object('ok', true, 'already', false, 'business', coalesce(biz, ''), 'role', inv.role);
end;
$$;

-- ----------------------------------------------------------------- A3 ---
-- p_jobs_to: the email of another person on the team to give the removed
-- person's open jobs to, or '' (or null) to leave them with nobody.
create or replace function public.team_member_remove(p_user uuid, p_jobs_to text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me       uuid := auth.uid();
  org      uuid := public.my_org_id();
  target   public.user_roles;
  to_email text := lower(btrim(coalesce(p_jobs_to, '')));
  moved    int := 0;
  ended    int := 0;
  stamp    bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if me is null then
    raise exception 'Sign in again to change the team.' using errcode = '28000';
  end if;
  -- One removal at a time per business, so two owners removing each other at
  -- the same moment cannot leave it with nobody: the second one waits, and is
  -- then refused because they are no longer an owner.
  if org is not null then
    perform pg_advisory_xact_lock(hashtextextended('team-remove:' || org::text, 0));
  end if;
  if org is null or not public.is_admin() then
    raise exception 'Only the business owner can remove someone from the team.' using errcode = '42501';
  end if;
  if p_user = me then
    raise exception 'You cannot remove yourself from the team.' using errcode = '22023';
  end if;
  select * into target from public.user_roles where user_id = p_user for update;
  if not found or target.org_id is distinct from org then
    raise exception 'That person is not on your team.' using errcode = '42501';
  end if;
  if target.role = 'admin'
     and (select count(*) from public.user_roles r where r.org_id = org and r.role = 'admin' and r.user_id <> p_user) = 0 then
    raise exception 'A business needs at least one owner. Make someone else an owner first.' using errcode = '55000';
  end if;
  if to_email <> '' and not exists (
       select 1 from public.user_roles r
        where r.org_id = org and r.user_id <> p_user and lower(r.email) = to_email) then
    raise exception 'The jobs can only go to someone else on your team.' using errcode = '22023';
  end if;

  update public.jobs
     set assigned_to = to_email, updated_at = greatest(coalesce(updated_at, 0) + 1, stamp)
   where org_id = org
     and lower(coalesce(assigned_to, '')) = lower(coalesce(target.email, ''))
     and coalesce(target.email, '') <> ''
     and coalesce(status, '') <> 'completed';
  get diagnostics moved = row_count;

  -- Their team row goes: they see nothing of the business from now on, and
  -- 084's trigger switches the business's calendar link off.
  delete from public.user_roles where user_id = p_user;
  insert into public.team_removals (org_id, user_id, removed_by) values (org, p_user, me);
  -- Signed out everywhere: no session, so no refresh token, survives.
  delete from auth.sessions where user_id = p_user;
  get diagnostics ended = row_count;

  return jsonb_build_object('removed', true, 'jobsMoved', moved, 'sessionsEnded', ended);
end;
$$;

-- ----------------------------------------------------------------- A4 ---
-- A phone of a team member registers its secret (only while they are on a
-- team). Returns which business, so the phone can ask about it later.
create or replace function public.team_device_register(p_secret text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me  uuid := auth.uid();
  org uuid := public.my_org_id();
begin
  if me is null or org is null then
    return jsonb_build_object('registered', false);
  end if;
  if coalesce(p_secret, '') !~ '^[a-f0-9]{64}$' then
    raise exception 'That is not a device secret.' using errcode = '22023';
  end if;
  insert into public.team_devices (user_id, org_id, secret_hash)
    values (me, org, public.team_code_hash(p_secret))
    on conflict (secret_hash) do nothing;
  -- At most 20 phones per person: the oldest go.
  delete from public.team_devices d
   where d.user_id = me and d.id not in (
     select d2.id from public.team_devices d2 where d2.user_id = me order by d2.created_at desc, d2.id limit 20);
  return jsonb_build_object('registered', true, 'orgId', org);
end;
$$;

-- The one answer a phone wipes on. True only when this secret belongs to a
-- phone of p_user in p_org, p_user was removed from p_org after that phone
-- registered, and they are not back on that team. Says nothing else.
create or replace function public.team_removed_check(p_user uuid, p_org uuid, p_secret text)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object('removed', coalesce((
    select true
      from public.team_devices d
      join public.team_removals r on r.user_id = d.user_id and r.org_id = d.org_id and r.removed_at >= d.created_at
     where coalesce(p_secret, '') ~ '^[a-f0-9]{64}$'
       and d.secret_hash = public.team_code_hash(p_secret)
       and d.user_id = p_user and d.org_id = p_org
       and not exists (select 1 from public.user_roles u where u.user_id = p_user and u.org_id = p_org)
     limit 1), false));
$$;

-- ----------------------------------------------------- who may run them ---
revoke all on function public.team_code_hash(text) from public, anon, authenticated, service_role;
revoke all on function public.team_clean_name(text) from public, anon, authenticated, service_role;
revoke all on function public.team_invite_create(text, text) from public, anon, authenticated, service_role;
revoke all on function public.team_invite_cancel(uuid) from public, anon, authenticated, service_role;
revoke all on function public.team_invite_check(text, text) from public, anon, authenticated, service_role;
revoke all on function public.team_invite_failed_signin(text, text) from public, anon, authenticated, service_role;
revoke all on function public.team_invite_redeem(text, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.team_member_remove(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.team_device_register(text) from public, anon, authenticated, service_role;
revoke all on function public.team_removed_check(uuid, uuid, text) from public, anon, authenticated, service_role;

grant execute on function public.team_invite_create(text, text) to authenticated;
grant execute on function public.team_invite_cancel(uuid) to authenticated;
grant execute on function public.team_member_remove(uuid, text) to authenticated;
grant execute on function public.team_device_register(text) to authenticated;
grant execute on function public.team_invite_check(text, text) to service_role;
grant execute on function public.team_invite_failed_signin(text, text) to service_role;
grant execute on function public.team_invite_redeem(text, uuid, text) to service_role;
grant execute on function public.team_removed_check(uuid, uuid, text) to anon, authenticated;

-- ===========================================================================
-- SECTION B. TWO-STEP LOGIN IS CHECKED BY THE SERVER (audit SEC-4 / PROD-9)
-- ===========================================================================
--
-- IN PLAIN WORDS. Until now only the app asked for the 6-digit code; the
-- server let a password alone read everything. From here, a person who has
-- two-step login ON and has not typed the code in this sign-in is nobody to
-- the server: no table, no photo, no function gives them business data. A
-- person who has not set it up is not affected at all (on 23 Dec 2026 that
-- was everyone: 0 verified factors live).
--
--   B1. aal_ok(): has this sign-in had its code, or does it need none?
--   B2. signed_uid(): auth.uid(), or null while the code is still owed.
--       Every security definer function a signed-in person can run used
--       auth.uid(); each now uses signed_uid() instead, so each treats them
--       as not signed in. A LATER MIGRATION that writes such a function must
--       use public.signed_uid() too, or end by running this section again.
--   B3. One restrictive rule on every table, and on the stored photos and
--       files. A LATER MIGRATION that makes a table must add the rule too.
--
-- The service role (Edge Functions) and signed-out pages are not touched.

create or replace function public.aal_ok()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is null
      or coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
      or not exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified');
$$;
create or replace function public.signed_uid()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case when public.aal_ok() then auth.uid() end;
$$;
revoke all on function public.aal_ok() from public, anon, authenticated, service_role;
revoke all on function public.signed_uid() from public, anon, authenticated, service_role;
grant execute on function public.aal_ok() to authenticated;

do $b$
declare
  f record;
  t record;
begin
  for f in
    select p.oid
      from pg_proc p join pg_language l on l.oid = p.prolang
     where p.pronamespace = 'public'::regnamespace
       and p.prosecdef and p.prokind = 'f'
       and l.lanname in ('sql', 'plpgsql')
       and p.prorettype <> 'trigger'::regtype
       and has_function_privilege('authenticated', p.oid, 'EXECUTE')
       and p.prosrc like '%auth.uid()%'
       and p.proname not in ('aal_ok', 'signed_uid')
  loop
    execute replace(pg_get_functiondef(f.oid), 'auth.uid()', 'public.signed_uid()');
  end loop;

  for t in
    select c.relname from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relrowsecurity
  loop
    execute format('drop policy if exists "two-step code first" on public.%I', t.relname);
    execute format('create policy "two-step code first" on public.%I as restrictive for all to authenticated '
      'using ((select public.aal_ok())) with check ((select public.aal_ok()))', t.relname);
  end loop;
end
$b$;

drop policy if exists "two-step code first" on storage.objects;
create policy "two-step code first" on storage.objects as restrictive for all to authenticated
  using ((select public.aal_ok())) with check ((select public.aal_ok()));

-- ===== later sections of 086 go above this line =====

-- --------------------------------------------------------------- check ---
-- Read-only. One row.
select
  (select count(*) from information_schema.tables where table_schema = 'public'
     and table_name in ('team_invites', 'team_removals', 'team_devices', 'team_join_tries')) = 4                as a_tables,
  not has_column_privilege('authenticated', 'public.team_invites', 'code_hash', 'SELECT')
    and has_column_privilege('authenticated', 'public.team_invites', 'revoked_at', 'SELECT')
    and not has_table_privilege('authenticated', 'public.team_invites', 'INSERT')
    and not has_table_privilege('authenticated', 'public.team_invites', 'UPDATE')
    and not has_table_privilege('anon', 'public.team_invites', 'SELECT')
    and not has_table_privilege('service_role', 'public.team_invites', 'INSERT')                               as a_invites_closed,
  not has_table_privilege('authenticated', 'public.team_removals', 'INSERT')
    and not has_table_privilege('authenticated', 'public.team_removals', 'DELETE')
    and not has_table_privilege('authenticated', 'public.team_devices', 'SELECT')
    and not has_table_privilege('anon', 'public.team_devices', 'SELECT')
    and not has_table_privilege('authenticated', 'public.team_join_tries', 'SELECT')                           as a_records_closed,
  has_function_privilege('authenticated', 'public.team_invite_create(text, text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.team_invite_create(text, text)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.team_member_remove(uuid, text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.team_member_remove(uuid, text)', 'EXECUTE')
    and has_function_privilege('service_role', 'public.team_invite_redeem(text, uuid, text)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.team_invite_redeem(text, uuid, text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.team_invite_check(text, text)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.team_invite_check(text, text)', 'EXECUTE')
    and has_function_privilege('anon', 'public.team_removed_check(uuid, uuid, text)', 'EXECUTE')             as a_functions_right,
  exists (select 1 from pg_trigger where tgname = 'calendar_feed_revoke_on_leave'
     and tgrelid = 'public.user_roles'::regclass)                                                              as a_feed_off_on_leave,
  not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
     and not exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname = 'two-step code first' and not p.polpermissive))
    and exists (select 1 from pg_policy p where p.polrelid = 'storage.objects'::regclass
     and p.polname = 'two-step code first' and not p.polpermissive)                                           as b_every_table,
  not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef
     and p.prorettype <> 'trigger'::regtype and has_function_privilege('authenticated', p.oid, 'EXECUTE')
     and p.prosrc like '%auth.uid()%' and p.proname <> 'aal_ok')                                              as b_every_function,
  (select count(distinct user_id) from auth.mfa_factors where status = 'verified')                            as b_people_with_two_step,
  (select count(*) from public.team_invites)                                                                  as a_invites_now,
  (select count(*) from public.team_removals)                                                                 as a_removals_now,
  (select count(*) from public.user_roles)                                                                    as a_team_rows_now;
