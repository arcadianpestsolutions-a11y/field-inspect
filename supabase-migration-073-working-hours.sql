-- 073: the business's working hours, and review requests (v228, 15 Dec 2026).
--
-- WHY. Tal, 15 Dec 2026, item 1 of the launch plan: "working hours". The
-- diary, one-tap Book and the booking assistant all worked to 7am-6pm every
-- day, written into the app. A business that does not work Sundays, or stops
-- at 4 on a Friday, had no way to say so.
--
-- 1. organisations.working_hours (jsonb, null until the owner chooses).
--    The owner sets it in Settings > Working hours (working-hours.js):
--    { "v": 1, "days": { "0": [7, 18], "1": [7.5, 17], ..., "6": null } }
--    Sunday is "0", as JavaScript counts days. Each open day is
--    [opens, closes] in hours on the local clock, in half hours (7.5 is
--    7:30am); null is closed. Null for the whole column means every day
--    7am-6pm, which is what every business had before v228.
--    The check below keeps a hand-written value sane: an object, no more
--    than 4 KB.
--
-- What reads it: only the app (the diary's shading, the "outside working
-- hours" question, one-tap Book, the booking assistant, a better order for
-- the day). No Edge Function and no database function reads it, so it sends
-- nothing to anyone. Booking outside the hours is asked about, never refused.
--
-- Who may change it: the owner, by the existing "admin can write their
-- organisation" rule (042). Everyone in the business reads it, so every
-- phone's diary shades the same hours.
--
-- UNTIL THIS IS APPLIED the v228 app keeps working: the owner's choice is
-- kept on the device they set it on, and sent up by itself once the column
-- exists (working-hours.js). Other phones use 7am-6pm meanwhile.
--
-- Additive only: no row's other values change. Safe to run twice (add
-- column if not exists, the check guarded). Can be tried first inside
-- begin; ... rollback; to see the check at the end without keeping it.

-- --------------------------------------------------------- working hours ---
alter table public.organisations add column if not exists working_hours jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organisations_working_hours_shape') then
    alter table public.organisations
      add constraint organisations_working_hours_shape
      check (working_hours is null
         or (jsonb_typeof(working_hours) = 'object'
             and octet_length(working_hours::text) <= 4096));
  end if;
end $$;

comment on column public.organisations.working_hours is
  'v228: the business''s working hours: {v, days: {"0".."6": [opens, closes] or null}} in local hours (7.5 = 7:30am), '
  'Sunday = "0". Null = every day 7am-6pm. Read only by the app (diary shading, booking questions); sends nothing.';

-- Explicit, by column, like 071: organisations has column grants, and a
-- missing grant once read as "permission denied" (42501) for a morning (009).
-- service_role keeps a SELECT for a later server-side booking page.
grant select (working_hours), update (working_hours)
  on public.organisations to authenticated;
grant select (working_hours)
  on public.organisations to service_role;

-- ---------------------------------------------------- review requests ---
-- 2. organisations.review_link (text, null until set) and
--    organisations.review_requests_on (boolean, false). Also v228, item 1:
--    "review requests". The owner sets them in Settings > Review requests
--    (quick-texts.js). When on, a finished job (report sent or invoice paid)
--    offers "Ask for a review", and Follow-ups lists the last 14 days'.
--
--    NOTHING IS SENT BY THE SERVER. No Edge Function and no database
--    function reads these columns. "Ask for a review" opens the person's own
--    Messages or email app with the words filled in; they press send. The
--    switch starts off, so nothing changes for anyone until the owner turns
--    it on. The check keeps the link a web address of sane length. It is
--    case-blind (~*), like the app's own check: an "Https://" link from a
--    phone's auto-capitals must never make the whole Settings save fail.
--
--    Until this is applied the app keeps the owner's choice on the device it
--    was set on, and sends it up by itself once the columns exist.
alter table public.organisations add column if not exists review_link text;
alter table public.organisations add column if not exists review_requests_on boolean not null default false;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organisations_review_link_shape') then
    alter table public.organisations
      add constraint organisations_review_link_shape
      check (review_link is null
         or (char_length(review_link) <= 500 and review_link ~* '^https://'));
  end if;
end $$;

comment on column public.organisations.review_link is
  'v228: the business''s Google review link (https://...), put into review requests a person sends from their own phone. Read only by the app.';
comment on column public.organisations.review_requests_on is
  'v228: whether the app suggests asking finished clients for a review. Off until the owner turns it on. Sends nothing by itself.';

-- By column, as above. service_role too, so a server read of the whole row
-- (select *) never meets a column it may not see.
grant select (review_link, review_requests_on), update (review_link, review_requests_on)
  on public.organisations to authenticated;
grant select (review_link, review_requests_on)
  on public.organisations to service_role;

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'organisations' and column_name = 'working_hours')            as hours_column,
  exists (select 1 from pg_constraint where conname = 'organisations_working_hours_shape')  as hours_check,
  (select count(*) from public.organisations where working_hours is not null)               as businesses_with_hours,
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'organisations' and column_name = 'review_link')              as review_link_column,
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'organisations' and column_name = 'review_requests_on')       as review_switch_column,
  exists (select 1 from pg_constraint where conname = 'organisations_review_link_shape')    as review_link_check,
  (select count(*) from public.organisations where review_requests_on)                      as businesses_asking_for_reviews;
