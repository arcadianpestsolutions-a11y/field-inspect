-- 072: a client's locations (v227, 13 Dec 2026).
--
-- WHY. Tal, 13 Dec 2026, about the contact import: "show the user that
-- there is a duplicate or possible duplicate and make sure that each client
-- has a allowance for multiple locations". An agent, a strata manager or a
-- landlord is one client with many properties. Until now a client had one
-- address (the postal / main one, clients.address) and the other places
-- were only known from the jobs done there, so a property with no job yet,
-- or one brought in by a contact import, had nowhere to live.
--
-- 1. clients.sites (jsonb, default '[]'). The client's saved locations as a
--    list: [{ "id", "address", "label", "notes", "addedAt", "importBatch" }].
--    "label" is optional ("Rental - Unit 3"), "notes" are optional access
--    notes, "importBatch" names the contact import that added it (so "Undo
--    this import" removes only the locations that import added). The app
--    keeps no more than 500 locations a client, an address to 300
--    characters, a label to 80 and notes to 500 (clients.js). The check
--    below keeps a hand-written value sane: always a list, no more than 500
--    entries, and the whole value no more than 512 KB.
--
--    clients.address is unchanged: it is still the main / postal address.
--    A job keeps its own address as before; nothing here changes a job.
--
-- No Edge Function and no database function reads clients.sites. Nothing
-- here sends anything. The clients rules are unchanged: everyone in the
-- business reads and writes clients (029/042), only an admin or the person
-- who made one deletes it (050).
--
-- GRANTS. A new column on an existing table is covered by the table's
-- grants already (029), so none is strictly needed. Granted again by column
-- below anyway, so a missing grant can never pass for an RLS fault: a
-- missing GRANT once read as "permission denied" (42501) for a morning (009).
--
-- UNTIL THIS IS APPLIED the v227 app keeps working: locations are saved on
-- the device that added them and are never wiped by a server without the
-- column; they are sent once the column exists (sync.js, clientSites).
--
-- Additive only: no row's other values change. Safe to run twice (add
-- column if not exists, the check guarded). Can be tried first inside
-- begin; ... rollback; to see the check at the end without keeping it.

-- ------------------------------------------------ a client's locations ---
alter table public.clients add column if not exists sites jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'clients_sites_shape') then
    alter table public.clients
      add constraint clients_sites_shape
      check (jsonb_typeof(sites) = 'array'
         and jsonb_array_length(sites) <= 500
         and octet_length(sites::text) <= 524288);
  end if;
end $$;

comment on column public.clients.sites is
  'v227: the client''s saved locations: [{id, address, label, notes, addedAt, importBatch}]. clients.address stays '
  'the main / postal address. At most 500. Nothing on the server reads it, so it never sends anything.';

-- Explicit, by column. The table's grants (029) already cover new columns;
-- said again so a missing grant can never pass for an RLS fault (009).
-- service_role keeps only the SELECT it has on the table: no Edge Function
-- reads this.
grant select (sites), insert (sites), update (sites)
  on public.clients to authenticated;

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'clients' and column_name = 'sites')                         as sites_column,
  exists (select 1 from pg_constraint where conname = 'clients_sites_shape')               as sites_check,
  (select count(*) from public.clients where jsonb_typeof(sites) <> 'array')               as bad_rows;
