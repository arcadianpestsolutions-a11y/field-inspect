-- Migration 090 (v261): a safety statement's photos can be stored.
--
-- The storage rules took a file only under a job of the business
-- (<job id>/...). A safety statement usually has no job, so its photos were
-- refused and stayed on the one phone. They now go under
--   swms/<statement id>/report/<file>
-- and are the business's that holds the statement.
--
-- 'swms' is kept as a folder name: no job may have it as its id, or that
-- job's business (and its subcontractors) would be let into every
-- statement's photos.
--
-- Changes no record and no stored file. Safe to run again.

alter table public.jobs drop constraint if exists jobs_id_not_reserved;
alter table public.jobs add constraint jobs_id_not_reserved check (id <> 'swms');

create or replace function public.media_in_my_org(object_name text, include_deleted boolean)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.my_org_id() is not null and case
    when split_part(object_name, '/', 1) = 'swms' then
      exists (
        select 1 from public.swms s
        where s.id = split_part(object_name, '/', 2) and s.org_id = public.my_org_id()
      )
      -- A deleted statement's id, taken again by another business, does not
      -- open whatever of it is still stored.
      and not exists (
        select 1 from public.deletions d
        where d.table_name = 'swms' and d.record_id = split_part(object_name, '/', 2)
          and d.org_id is distinct from public.my_org_id()
      )
    else
      exists (
        select 1 from public.jobs j
        where j.id = split_part(object_name, '/', 1) and j.org_id = public.my_org_id()
      )
      or (include_deleted and exists (
        select 1 from public.deletions d
        where d.table_name = 'jobs' and d.record_id = split_part(object_name, '/', 1)
          and d.org_id = public.my_org_id() and d.confirmed
          and not exists (
            select 1 from public.jobs j2
            where j2.id = d.record_id and j2.org_id is distinct from public.my_org_id()
          )
      ))
  end;
$$;

revoke execute on function public.media_in_my_org(text, boolean) from public, anon;
grant execute on function public.media_in_my_org(text, boolean) to authenticated, service_role;
