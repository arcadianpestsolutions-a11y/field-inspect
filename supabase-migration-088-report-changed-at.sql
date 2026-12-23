-- Migration 088 (v251, audit OPS-3): when the server last changed a report.
--
-- Every sync downloaded every report the business has ever written. With
-- this stamp a phone reads a short list (id and stamp) and downloads only the
-- reports that are not as it last saw them. updated_at cannot say that: the
-- phones write it, and an email's status or a kept answer (087) changes a
-- report without it.
--
-- Set by the server on every insert and update, whatever was sent. Nothing
-- reads it but the sync. Safe to run again. Changes no report.

alter table public.reports add column if not exists changed_at timestamptz not null default now();

create or replace function public.reports_stamp_changed()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.changed_at := clock_timestamp();
  return new;
end;
$$;

revoke execute on function public.reports_stamp_changed() from public, anon, authenticated;

drop trigger if exists reports_stamp_changed on public.reports;
create trigger reports_stamp_changed
  before insert or update on public.reports
  for each row execute function public.reports_stamp_changed();

-- ---------- Check (read-only): all true ----------
select
  exists (select 1 from pg_trigger where tgname = 'reports_stamp_changed' and tgrelid = 'public.reports'::regclass and tgenabled <> 'D') as stamped,
  has_column_privilege('authenticated', 'public.reports', 'changed_at', 'SELECT') as phones_can_read,
  not has_column_privilege('anon', 'public.reports', 'changed_at', 'SELECT') as strangers_cannot;
