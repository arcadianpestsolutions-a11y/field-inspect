-- Migration 087 (v249, audit DATA-6): a signed report's answers cannot change
-- without the change being in its history.
--
-- An update to a signed report that brings no new 'field-changed' history
-- line keeps every answer the report was signed with: a phone that had not
-- synced for a while could put an old answer back, with the history still
-- listing the amendment that was no longer there. The update itself is not
-- refused, so nothing is stuck on a phone: photo paths, an answer that was
-- blank, and the email's status still go through. The phone takes the kept
-- answers at its next sync.
--
-- Not covered: the service role (Edge Functions), a report being signed, and
-- one being reopened (reports_guard_update has its own rule for that).
-- Lists of photos are left alone: their paths arrive after signing.
--
-- Safe to run again. Adds one function and one trigger; changes no rows.

create or replace function public.reports_keep_signed_answers()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  s record;
  f record;
begin
  if old.finalized_at is null or new.finalized_at is null
     or coalesce(auth.role(), '') = 'service_role'
     or new.sections is not distinct from old.sections
     or jsonb_typeof(old.sections) is distinct from 'object' then
    return new;
  end if;
  -- Amended with its line (new.audit_log already holds the old lines:
  -- reports_guard_update runs first, triggers firing in name order).
  if exists (
    select 1
      from jsonb_array_elements(case when jsonb_typeof(new.audit_log) = 'array' then new.audit_log else '[]'::jsonb end) e
     where e->>'event' = 'field-changed'
       and not (case when jsonb_typeof(old.audit_log) = 'array' then old.audit_log else '[]'::jsonb end) @> jsonb_build_array(e)
  ) then
    return new;
  end if;

  if jsonb_typeof(new.sections) is distinct from 'object' then
    new.sections := old.sections;
    return new;
  end if;
  for s in select key, value from jsonb_each(old.sections) where jsonb_typeof(value) = 'object' loop
    if jsonb_typeof(new.sections->s.key) is distinct from 'object' then
      new.sections := jsonb_set(new.sections, array[s.key], s.value, true);
      continue;
    end if;
    for f in select key, value from jsonb_each(s.value) loop
      continue when f.value in ('null'::jsonb, '""'::jsonb, '[]'::jsonb, '{}'::jsonb);
      continue when jsonb_typeof(f.value) = 'array' and jsonb_path_exists(f.value, '$[*] ? (exists (@.id))');
      if new.sections->s.key->f.key is distinct from f.value then
        new.sections := jsonb_set(new.sections, array[s.key, f.key], f.value, true);
      end if;
    end loop;
  end loop;
  return new;
end;
$$;

revoke execute on function public.reports_keep_signed_answers() from public, anon, authenticated;

drop trigger if exists reports_keep_signed_answers on public.reports;
create trigger reports_keep_signed_answers
  before update on public.reports
  for each row execute function public.reports_keep_signed_answers();

-- ---------- Check (read-only): both true ----------
select
  exists (select 1 from pg_trigger where tgname = 'reports_keep_signed_answers' and tgrelid = 'public.reports'::regclass and tgenabled <> 'D') as answers_kept,
  exists (select 1 from pg_trigger where tgname = 'reports_guard_update' and tgrelid = 'public.reports'::regclass and tgenabled <> 'D')        as guard_still_there;
