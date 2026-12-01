-- 055: three limits from the security checklist (v203, 1 Dec 2026).
--
-- Tal asked whether the security checklist was all set up for Scope. Most of
-- it was; these three were not, and he said "make all fixes".
--
-- 1. STORAGE. The one bucket (inspection-media) took any file of any size.
--    It is private, so nothing in it is public, but a stolen login could have
--    filled it with anything at all. Now: 50 MB a file (the free plan's own
--    ceiling, kept if the plan changes), and only what the app makes. Photos
--    are re-encoded to JPEG on the phone (photo-prep.js); PNG, WebP and
--    HEIC/HEIF stay allowed for a photo the phone could not re-encode. The
--    app records no video and no voice notes any more, but older ones are in
--    the bucket and a phone may still be holding one to send, so audio/* and
--    video/* stay. Wildcards there because a recorder's type carries its
--    codecs ("audio/webm;codecs=opus") and an exact entry would refuse it.
--    The finished report goes up as application/pdf. Anything else (a web
--    page, a script, a program, an SVG that can carry script) is refused.
--
-- 2. AI ALLOWANCE. Each AI call costs real money and nothing limited how many
--    one login could make. public.take_ai_call() is asked before every call
--    by analyze-inspection and schedule-agent: at most 120 an hour and 500 in
--    24 hours for one person, and 2000 in 24 hours for a business. A normal
--    inspection walk is about 50 (one check per photo), so a full day is well
--    inside; a stolen login or a loop is not. The client portal's chat has
--    had its own limits since v189. The function counts the CALLER only
--    (auth.uid()), so it can never spend somebody else's allowance; calling
--    it by hand only uses up your own.
--
-- 3. ERROR LOG. client_errors holds what broke on a phone. The app cuts each
--    message short and reads only the error itself, but a message can still
--    carry an email, a phone number, an address or a sign-in token that was
--    inside the value that failed. public.scrub_personal() takes those out,
--    on every insert (so phones still on an older build are covered), and
--    once over the rows already there. error-log.js does the same on the
--    phone before anything is stored or sent (v203).
--
-- Additive and safe to run twice.

-- ---------- 1. storage ----------
update storage.buckets
   set file_size_limit = 52428800,
       allowed_mime_types = array[
         'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
         'audio/*', 'video/*',
         'application/pdf'
       ]
 where id = 'inspection-media';

-- ---------- 2. AI allowance ----------
create table if not exists public.ai_calls (
  id       bigint generated always as identity primary key,
  user_id  uuid not null,
  org_id   uuid,
  fn       text not null default '' check (char_length(fn) <= 40),
  action   text not null default '' check (char_length(action) <= 40),
  at       timestamptz not null default now()
);
create index if not exists ai_calls_user_at_idx on public.ai_calls (user_id, at desc);
create index if not exists ai_calls_org_at_idx  on public.ai_calls (org_id, at desc);

-- Nobody reads or writes this table directly: only take_ai_call() does, as
-- its owner. RLS on with no policies, and no grants, means exactly that.
alter table public.ai_calls enable row level security;
revoke all on public.ai_calls from anon, authenticated;

create or replace function public.take_ai_call(p_fn text, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  uid       uuid := auth.uid();
  org       uuid;
  hour_used integer;
  day_used  integer;
  org_used  integer;
  per_hour  constant integer := 120;
  per_day   constant integer := 500;
  org_day   constant integer := 2000;
begin
  if uid is null then
    return jsonb_build_object('allowed', false, 'reason', 'signed-out');
  end if;
  begin
    org := public.my_org_id();
  exception when others then
    org := null; -- a subcontractor or a login with no business: the per-person limits still hold
  end;

  -- One call at a time per person, so two at once cannot both slip under.
  perform pg_advisory_xact_lock(hashtextextended('take_ai_call:' || uid::text, 0));

  select count(*) filter (where at > now() - interval '1 hour'), count(*)
    into hour_used, day_used
    from public.ai_calls
   where user_id = uid and at > now() - interval '24 hours';

  if hour_used >= per_hour then
    return jsonb_build_object('allowed', false, 'reason', 'hour', 'limit', per_hour);
  end if;
  if day_used >= per_day then
    return jsonb_build_object('allowed', false, 'reason', 'day', 'limit', per_day);
  end if;
  if org is not null then
    select count(*) into org_used
      from public.ai_calls
     where org_id = org and at > now() - interval '24 hours';
    if org_used >= org_day then
      return jsonb_build_object('allowed', false, 'reason', 'business', 'limit', org_day);
    end if;
  end if;

  insert into public.ai_calls (user_id, org_id, fn, action)
  values (uid, org, left(coalesce(p_fn, ''), 40), left(coalesce(p_action, ''), 40));

  -- Housekeeping: a week is plenty to look back on.
  delete from public.ai_calls where user_id = uid and at < now() - interval '8 days';

  return jsonb_build_object('allowed', true, 'used', day_used + 1, 'limit', per_day);
end
$$;

revoke all on function public.take_ai_call(text, text) from public, anon;
grant execute on function public.take_ai_call(text, text) to authenticated;

-- ---------- 3. error log ----------
-- The same patterns as error-log.js scrub(). Postgres spells a word boundary
-- \y, not \b (which here means backspace).
create or replace function public.scrub_personal(t text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case when t is null then null else
    regexp_replace(
    regexp_replace(
    regexp_replace(
    regexp_replace(
    regexp_replace(
    regexp_replace(
    regexp_replace(
    regexp_replace(
    regexp_replace(t,
      'data:[a-zA-Z]+/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]{16,}', '[data]', 'g'),
      'eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}', '[token]', 'g'),
      '(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}', '\1[token]', 'gi'),
      '\y(sk|pk|rk|re)[-_][A-Za-z0-9_-]{16,}', '[token]', 'g'),
      '([?&](t|token|key|apikey|api_key|access_token|refresh_token|code|sig|signature|password)=)[^&#[:space:]"'']+', '\1[removed]', 'gi'),
      '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[email]', 'g'),
      '(\+61[ -]?|\y0)[2-478]\)?([ -]?[0-9]){8}\y', '[phone]', 'g'),
      '\y1[38]00([ -]?[0-9]){6}\y', '[phone]', 'g'),
      '\y[0-9]{1,5}[A-Za-z]?(/[0-9]{1,5})?\s+([A-Z][A-Za-z''-]+\s+){1,3}(Street|St|Road|Rd|Avenue|Ave|Drive|Dr|Court|Ct|Place|Pl|Crescent|Cres|Close|Cl|Parade|Pde|Lane|Ln|Way|Highway|Hwy|Terrace|Tce|Boulevard|Blvd|Circuit|Cct|Grove|Gr)\y', '[address]', 'g')
  end
$$;

create or replace function public.client_errors_scrub()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.message := public.scrub_personal(new.message);
  new.stack   := public.scrub_personal(new.stack);
  new.source  := public.scrub_personal(new.source);
  return new;
end
$$;

drop trigger if exists client_errors_scrub on public.client_errors;
create trigger client_errors_scrub
  before insert on public.client_errors
  for each row execute function public.client_errors_scrub();

-- Once over what is already there.
update public.client_errors
   set message = public.scrub_personal(message),
       stack   = public.scrub_personal(stack),
       source  = public.scrub_personal(source)
 where message is distinct from public.scrub_personal(message)
    or stack   is distinct from public.scrub_personal(stack)
    or source  is distinct from public.scrub_personal(source);
