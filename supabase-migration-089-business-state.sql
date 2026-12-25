-- Migration 089 (v255, audit DATA-4 and PROD-10): which state a business is in.
--
-- The clock its clients are told times on, and the public holidays online
-- booking skips, come from this (availability.js STATES). null means not
-- chosen: the state in the business's own address, else NSW, as before.
--
-- Changes no business. Safe to run again.

alter table public.organisations add column if not exists state text;
alter table public.organisations drop constraint if exists organisations_state_known;
alter table public.organisations add constraint organisations_state_known
  check (state is null or state in ('NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'ACT', 'NT'));
comment on column public.organisations.state is
  'v255: the state or territory the business works in. Sets its clock and public holidays. null: read from its address, else NSW.';

-- The table's own rules decide who may write (the owner). By column, as 085.
grant select (state), update (state) on public.organisations to authenticated;
grant select (state) on public.organisations to service_role;
