-- 071: "Help improve Scope's AI", the owner's opt-out (v225, 12 Dec 2026).
--
-- WHY. Tal, 12 Dec 2026: "with the AI off it should be an OPT out button in
-- settings rather than an up front choice", meaning the "Help improve
-- Scope's AI" switch promised by the draft Data Agreement (clause 8.3): a
-- business's photos, findings and report wording may be used, de-identified,
-- to teach Scope's AI, unless its owner switches that off.
--
-- 1. organisations.ai_learning_off (boolean, default false): ON for every
--    business unless the owner switches it off in Settings. Its own column,
--    not an entry in parts_off: every app before v225 saves parts_off as a
--    whole list, and would have switched the choice back on without a word.
-- 2. ai_learning_changed_at / ai_learning_changed_by: when, and by whom, it
--    was last switched. Written only by the trigger below, from the
--    server's own clock and the signed-in user, so the record of an opt-out
--    can be relied on. The app cannot write them.
--
-- Nothing reads the switch yet: nothing gathers anything to teach the AI.
-- Whatever does, later, must skip every business that has it off.
--
-- UNTIL THIS IS APPLIED the v225 app does not show the switch.
--
-- Additive only: no row's other values change, nothing is sent to anyone.
-- Safe to run twice (add column if not exists, create or replace, drop
-- trigger if exists). Grants are explicit: a missing GRANT once read as
-- "permission denied" (42501) for a morning (migration 009).

alter table public.organisations add column if not exists ai_learning_off boolean not null default false;
alter table public.organisations add column if not exists ai_learning_changed_at bigint;
alter table public.organisations add column if not exists ai_learning_changed_by uuid;

comment on column public.organisations.ai_learning_off is
  'v225: true once the owner has switched off "Help improve Scope''s AI" in Settings (Data Agreement 8.3). '
  'Nothing from this business may be used to teach Scope''s AI while it is true.';
comment on column public.organisations.ai_learning_changed_at is
  'v225: when ai_learning_off last changed (epoch ms, server clock). Written only by organisations_stamp_ai_learning.';
comment on column public.organisations.ai_learning_changed_by is
  'v225: the user who last changed ai_learning_off. Written only by organisations_stamp_ai_learning.';

create or replace function public.organisations_stamp_ai_learning()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.ai_learning_off is distinct from old.ai_learning_off then
    new.ai_learning_changed_at := (extract(epoch from clock_timestamp()) * 1000)::bigint;
    new.ai_learning_changed_by := auth.uid();
  else
    new.ai_learning_changed_at := old.ai_learning_changed_at;
    new.ai_learning_changed_by := old.ai_learning_changed_by;
  end if;
  return new;
end;
$$;

drop trigger if exists organisations_stamp_ai_learning on public.organisations;
create trigger organisations_stamp_ai_learning
  before update on public.organisations
  for each row execute function public.organisations_stamp_ai_learning();

-- Trigger functions are never called directly.
revoke execute on function public.organisations_stamp_ai_learning() from public, anon, authenticated;

-- The owner reads and switches it (the "admin can write their organisation"
-- rule, 042, decides who may). Anyone in the business may read when it was
-- last changed; nobody writes that but the trigger.
grant select (ai_learning_off, ai_learning_changed_at, ai_learning_changed_by),
      update (ai_learning_off)
  on public.organisations to authenticated;
grant select (ai_learning_off, ai_learning_changed_at, ai_learning_changed_by)
  on public.organisations to service_role;
