-- 077: the business's own report templates (v233, 16 Dec 2026).
--
-- WHY. Tal, 15 Dec 2026, step 4 of his list: "templates". His to-do list
-- (item 1.1): "Owner-editable report templates: copy a standard report, add
-- your own questions, reorder, rename (the Standard's required items stay
-- locked)".
--
-- HOW THE APP USES IT (report-templates.js).
--   One row per business and report type (document_type: the five kinds of
--   report in report.js DOCUMENT_TYPES). body holds the owner's changes to
--   Scope's standard form for that type, and nothing else:
--     { v: 1, sections: { <sectionId>: {
--         add:    [ the business's own questions, in order ],
--         hide:   [ standard questions not asked ],
--         rename: { <fieldId>: 'the business''s words' } } } }
--   The app refuses to hide, rename or move a question Scope needs (the
--   Standard's items, anything required to sign, the signatures, the
--   agreement, the chemicals and whatever the print, the summary and the
--   AI read). Those rules are the app's; the body is only ever applied
--   through them, so a body naming a locked question changes nothing.
--   "Back to standard" saves an empty body ({}): there is no delete.
--   version goes up by one with every save (the trigger below). When a
--   report is started, the app copies the body and its version into the
--   report itself, so a later save here never changes a report already
--   started, signed or printed.
--
-- WHO. Everyone in the business reads (every phone fills in reports with
-- the business's questions, offline from its last copy). The owner (admin)
-- adds and changes. A technician only reads. A subcontractor has no
-- user_roles row (048): my_org_id() is null and they read nothing, so their
-- reports use Scope's standard form. No delete rule and no delete grant.
--
-- WHAT NEVER CHANGES (trigger report_templates_keep, for the app's logins):
-- the business and the report type of a row; who saved it and when are
-- stamped by the database; version only goes up, one per save.
--
-- Nothing here sends anything to anyone and nothing reads a report. Additive
-- only: one new table, its rules, a trigger and grants. No existing table,
-- row or rule changes: reports, organisations and user_roles are untouched.
-- Safe to run twice (if not exists, drop ... if exists before each create).
-- Can be tried first inside begin; ... rollback; to see the check at the end.
--
-- UNTIL THIS IS APPLIED the v233 app keeps working: Settings > Report
-- templates says saving needs Scope's next server update, and every report
-- uses Scope's standard form, exactly as before.

-- ------------------------------------------------------------- the table ---
create table if not exists public.report_templates (
  id             text primary key default ('rt_' || replace(gen_random_uuid()::text, '-', '')),
  org_id         uuid not null default public.my_org_id()
                   references public.organisations(id) on delete cascade,
  document_type  text not null,
  body           jsonb not null default '{}'::jsonb,
  version        integer not null default 1,
  updated_by     uuid default auth.uid(),
  updated_by_email text not null default '',
  updated_at     bigint not null default (extract(epoch from now()) * 1000)::bigint
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'report_templates_type_known') then
    alter table public.report_templates add constraint report_templates_type_known
      check (document_type in ('timber_pest_inspection', 'termite_action_plan', 'termite_certificate',
                               'termite_monitoring', 'general_pest'));
  end if;
  -- The app keeps a body well under this (report-templates.js MAX_BODY_BYTES).
  if not exists (select 1 from pg_constraint where conname = 'report_templates_body_shape') then
    alter table public.report_templates add constraint report_templates_body_shape
      check (jsonb_typeof(body) = 'object' and octet_length(body::text) <= 65536);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'report_templates_text_lengths') then
    alter table public.report_templates add constraint report_templates_text_lengths
      check (char_length(id) <= 80 and char_length(updated_by_email) <= 320 and version >= 1);
  end if;
end $$;

-- One row per business and report type.
create unique index if not exists report_templates_org_type_unique
  on public.report_templates(org_id, document_type);

comment on table public.report_templates is
  'v233: the business''s own changes to Scope''s standard report form, one row per report type '
  '(report-templates.js). Read by everyone in the business, saved by the owner. Never deleted: '
  '"Back to standard" saves an empty body. A report keeps a copy of the body it was started with.';

-- -------------------------------------------- who and what never changes ---
-- Security definer, so who is writing is read from the API's own claims as
-- quotes_keep (075) does. SQL run by hand is not held back.
create or replace function public.report_templates_keep()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  claims  text := nullif(current_setting('request.jwt.claims', true), '');
  caller  text;
  who     text;
  now_ms  bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  caller := coalesce(case when claims is not null then claims::jsonb ->> 'role' end,
                     nullif(current_setting('request.jwt.claim.role', true), ''), '');
  who := nullif(lower(coalesce(case when claims is not null then claims::jsonb ->> 'email' end, '')), '');
  if caller not in ('authenticated', 'anon') then
    return new;
  end if;
  new.updated_by := auth.uid();
  new.updated_by_email := coalesce(who, '');
  new.updated_at := now_ms;
  if tg_op = 'INSERT' then
    new.version := 1;
    return new;
  end if;
  -- A row stays with its business and its report type.
  if new.org_id is distinct from old.org_id then
    raise exception 'A report template stays with its business.' using errcode = '42501';
  end if;
  if new.document_type is distinct from old.document_type then
    raise exception 'A report template stays with its report type.' using errcode = '42501';
  end if;
  new.id := old.id;
  new.version := old.version + 1;
  return new;
end
$fn$;

comment on function public.report_templates_keep() is
  'Stamps who saved a report template and when, counts its version up by one per save, and keeps its business '
  'and report type, for the app''s logins (077).';

revoke all on function public.report_templates_keep() from public, anon, authenticated;

drop trigger if exists report_templates_keep on public.report_templates;
create trigger report_templates_keep
  before insert or update on public.report_templates
  for each row execute function public.report_templates_keep();

-- ----------------------------------------------------------------- rules ---
alter table public.report_templates enable row level security;

-- Dropped before created, every name, every time (42710: 016, 023).
drop policy if exists "org members can read report templates" on public.report_templates;
drop policy if exists "org admin can add report templates" on public.report_templates;
drop policy if exists "org admin can change report templates" on public.report_templates;

create policy "org members can read report templates" on public.report_templates
  for select to authenticated
  using (org_id = public.my_org_id());

create policy "org admin can add report templates" on public.report_templates
  for insert to authenticated
  with check (org_id = public.my_org_id() and public.is_admin());

create policy "org admin can change report templates" on public.report_templates
  for update to authenticated
  using (org_id = public.my_org_id() and public.is_admin())
  with check (org_id = public.my_org_id() and public.is_admin());

-- No delete rule: nobody deletes a template; "Back to standard" saves {}.

-- Granted explicitly, after taking everything away first: migration 009's
-- default privileges would otherwise hand out DELETE (and more) on a new
-- table. RLS decides which rows; a grant decides whether the role may touch
-- the table at all. No DELETE for anyone, and nothing for anon or the
-- functions (service_role): no Edge Function reads a template.
revoke all on public.report_templates from public, anon, authenticated, service_role;
grant select, insert, update on public.report_templates to authenticated;

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from information_schema.tables where table_schema = 'public'
            and table_name = 'report_templates')                                          as templates_table,
  (select relrowsecurity from pg_class where oid = 'public.report_templates'::regclass)   as rules_on,
  (select count(*) from pg_policies where schemaname = 'public'
     and tablename = 'report_templates')                                                  as rules,
  has_table_privilege('authenticated', 'public.report_templates', 'SELECT')               as members_can_read,
  has_table_privilege('authenticated', 'public.report_templates', 'UPDATE')               as owners_can_change,
  has_table_privilege('authenticated', 'public.report_templates', 'DELETE')               as anyone_can_delete,
  has_table_privilege('anon', 'public.report_templates', 'SELECT')                        as anon_can_read,
  has_table_privilege('service_role', 'public.report_templates', 'SELECT')                as functions_can_read,
  exists (select 1 from pg_trigger where tgname = 'report_templates_keep')                as keep_trigger,
  (select count(*) from public.report_templates)                                          as rows_now;
