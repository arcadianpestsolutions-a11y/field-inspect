-- 059: the business's services (v210, 3 Dec 2026).
--
-- Tal: "make a call on everything else". New Job used to offer three chips
-- (Inspection, Monitoring, General Pest). It now offers the business's own
-- services, about a dozen to start with, taken from the job types Tal used in
-- Formitize: General Pest Spray, Flea Treatment, Termite Inspection,
-- Reticulation System Refill and so on. Each service says which form it
-- starts, how long it is booked for, its starting price, its colour in the
-- diary, after how many months the client is reminded, and the PPE ticked
-- when a general pest report starts. The app does the work (services.js);
-- this is where it is kept.
--
-- 1. organisations.services (jsonb). The business's list, in its order. null
--    means "the starting list" (the app has it built in), which is what every
--    business has until its owner saves a change in Settings > Services.
--    Owners change it (the existing "admin can write their organisation"
--    rule); everyone in the business can read it, so a technician's phone
--    offers the same services. Services are never deleted from the list, so
--    old jobs can always find theirs; a service the business stops offering
--    is hidden. The check keeps a hand-written value sane: a list of at most
--    100 objects, each with a text id and name, and no more than 256 KB.
--    (v210 review: 256 KB, not 64, because the app's own longest list came
--    within a few hundred bytes of 64 KB; and a strict second test, because
--    the lax one let a list inside a list through.)
--
-- 2. jobs.service_id and jobs.service_name. Which service a job was booked
--    as, and its name at the time (so a phone that does not know that
--    service yet still shows the right words). '' for every job made before
--    this, which keeps working exactly as before: its job_type and
--    preferred_document_type still decide the report.
--
-- Nothing here sends anything. A service's "remind the client after N
-- months" is read by the app, which asks before every message (v210 point 4).
--
-- Additive and safe to run twice. Grants are explicit, although the
-- table-level grants already cover new columns: a missing GRANT once read as
-- "permission denied" (42501) for a morning (009).

-- ------------------------------------------------- 1. the business's list ---
alter table public.organisations add column if not exists services jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organisations_services_shape') then
    alter table public.organisations
      add constraint organisations_services_shape
      check (services is null or (
        jsonb_typeof(services) = 'array'
        and jsonb_array_length(services) between 1 and 100
        and octet_length(services::text) <= 262144
        and not jsonb_path_exists(services, 'strict $[*] ? (@.type() != "object")')
        and not jsonb_path_exists(services,
          '$[*] ? (@.type() != "object" || !exists(@.id) || @.id.type() != "string" || !exists(@.name) || @.name.type() != "string")')
      ));
  end if;
end $$;

comment on column public.organisations.services is
  'The business''s services (v210, services.js), in order: [{id, name, documentType, lengthMins, priceCents, colour, '
  'remindMonths, ppe, hidden}]. null means the starting list built into the app. Never shortened by hand: old jobs '
  'point at a service by its id.';

grant select (services), update (services) on public.organisations to authenticated;

-- -------------------------------------------------- 2. the service on a job ---
alter table public.jobs add column if not exists service_id   text not null default '';
alter table public.jobs add column if not exists service_name text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'jobs_service_id_length') then
    alter table public.jobs add constraint jobs_service_id_length check (char_length(service_id) <= 60);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'jobs_service_name_length') then
    alter table public.jobs add constraint jobs_service_name_length check (char_length(service_name) <= 120);
  end if;
end $$;

comment on column public.jobs.service_id is
  'Which of the business''s services (organisations.services) the job was booked as. '''' for a job made before v210.';
comment on column public.jobs.service_name is
  'The service''s name when the job was booked, for a device that does not know that service yet.';

grant select (service_id, service_name), insert (service_id, service_name), update (service_id, service_name)
  on public.jobs to authenticated;
grant select (service_id, service_name) on public.jobs to service_role;

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'organisations' and column_name = 'services')               as services_column,
  exists (select 1 from pg_constraint where conname = 'organisations_services_shape')    as services_check,
  (select count(*) from information_schema.columns where table_schema = 'public'
     and table_name = 'jobs' and column_name in ('service_id', 'service_name'))          as job_service_columns,
  has_column_privilege('authenticated', 'public.organisations', 'services', 'UPDATE')   as owners_can_save,
  has_column_privilege('authenticated', 'public.jobs', 'service_id', 'INSERT')          as phones_can_store,
  (select count(*) from public.organisations where services is not null)                as businesses_with_own_list;
