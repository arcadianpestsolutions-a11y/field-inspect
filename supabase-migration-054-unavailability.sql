-- 054: blocked-out time, and the alerts sent to a technician (v200, 1 Dec 2026).
--
-- Tal: "It should be very easy to block out unavailability so things are not
-- scheduled when a person can't commit to the job. Also there should be an
-- email or a text sent to the phone of the assigned technician when a new job
-- is added to his list."
--
-- 1. public.unavailability: a stretch of time one person (or, with
--    person_email '', the whole business) cannot take work. Times are epoch
--    milliseconds like every other time on a job. repeat_weekly makes it
--    every week at the same time (a day off, a school run). Never deleted:
--    deleted_at is set, so a booking made against a block that later went
--    can still be explained.
--    Who may write one: anyone for their own time; an admin for anyone's,
--    and for the whole business. Everyone in the business can read them all,
--    because the diary is shared and has to show who is away.
--
-- 2. public.technician_notifications: one row per alert sent, per channel,
--    so the same assignment is never messaged twice however often the app
--    asks. Written only by the notify-technician Edge Function.
--
-- Additive and safe to run twice.

create table if not exists public.unavailability (
  id               text primary key check (char_length(id) between 8 and 64),
  org_id           uuid not null default public.my_org_id() references public.organisations(id) on delete cascade,
  person_email     text not null default '' check (char_length(person_email) <= 200 and person_email = lower(person_email)),
  starts_at        bigint not null,
  ends_at          bigint not null,
  all_day          boolean not null default false,
  repeat_weekly    boolean not null default false,
  reason           text not null default '' check (char_length(reason) <= 120),
  created_by       uuid default auth.uid(),
  created_by_email text not null default '' check (char_length(created_by_email) <= 200),
  created_at       bigint not null,
  updated_at       bigint not null,
  deleted_at       bigint,
  constraint unavailability_order check (ends_at > starts_at),
  -- Up to a year and a bit in one go; a weekly repeat is at most a day long.
  constraint unavailability_span check (ends_at - starts_at <= 400::bigint * 86400000),
  constraint unavailability_repeat_span check (not repeat_weekly or ends_at - starts_at <= 86400000)
);

comment on table public.unavailability is
  'Time a person (person_email) or the whole business (person_email = '''') cannot take work. '
  'Read by the diary, the free-slot finder and the booking checks. Soft-deleted only.';

create index if not exists unavailability_org_idx on public.unavailability (org_id, ends_at);

alter table public.unavailability enable row level security;

drop policy if exists "members can read their business's unavailability" on public.unavailability;
create policy "members can read their business's unavailability" on public.unavailability
  for select to authenticated
  using (org_id = public.my_org_id());

drop policy if exists "own time, or an admin for anyone" on public.unavailability;
create policy "own time, or an admin for anyone" on public.unavailability
  for insert to authenticated
  with check (org_id = public.my_org_id()
    and (public.is_admin() or person_email = lower(coalesce(auth.jwt() ->> 'email', ''))));

drop policy if exists "change own time, or an admin anyone's" on public.unavailability;
create policy "change own time, or an admin anyone's" on public.unavailability
  for update to authenticated
  using (org_id = public.my_org_id()
    and (public.is_admin() or person_email = lower(coalesce(auth.jwt() ->> 'email', ''))))
  with check (org_id = public.my_org_id()
    and (public.is_admin() or person_email = lower(coalesce(auth.jwt() ->> 'email', ''))));

revoke all on public.unavailability from anon, authenticated;
grant select, insert, update on public.unavailability to authenticated;
grant select on public.unavailability to service_role;

create table if not exists public.technician_notifications (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.organisations(id) on delete cascade,
  job_id          text not null,
  assignee_email  text not null check (char_length(assignee_email) <= 200),
  channel         text not null check (channel in ('email', 'sms')),
  sent_at         bigint not null,
  provider_id     text,
  triggered_by    uuid,
  constraint technician_notifications_once unique (job_id, assignee_email, channel)
);

comment on table public.technician_notifications is
  'One row per alert sent to a technician about a job assigned to them. The unique key is what '
  'stops the same assignment being messaged twice. Written only by notify-technician.';

alter table public.technician_notifications enable row level security;

drop policy if exists "members can read their business's technician alerts" on public.technician_notifications;
create policy "members can read their business's technician alerts" on public.technician_notifications
  for select to authenticated
  using (org_id = public.my_org_id());

revoke all on public.technician_notifications from anon, authenticated;
grant select on public.technician_notifications to authenticated;
grant select, insert on public.technician_notifications to service_role;

-- notify-technician reads the technician's phone from here (and from
-- subcontractors, which 048 already grants).
grant select on public.user_roles to service_role;

-- --------------------------------------------------------------- check ---
select
  (select count(*) from information_schema.tables where table_schema = 'public'
     and table_name in ('unavailability', 'technician_notifications')) as tables,
  (select count(*) from information_schema.role_table_grants where table_schema = 'public'
     and table_name in ('unavailability', 'technician_notifications') and grantee in ('anon', 'authenticated')
     and privilege_type in ('DELETE', 'TRUNCATE')) as deletable_through_api;
