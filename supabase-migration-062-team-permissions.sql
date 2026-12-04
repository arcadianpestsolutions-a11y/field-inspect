-- 062: what each technician may do, switched by the owner (v216, 4 Dec 2026).
--
-- WHY. Since v209 (migration 057) a technician can invoice their own jobs,
-- and "their own" is public.owns_job(): assigned to them, or to nobody yet.
-- Asked whether any technician should keep invoicing jobs nobody is
-- assigned to, Tal said: "keep it for now but put it on a permissions base
-- so you should be able to allow or disallow. start as allowed as default".
--
-- 1. user_roles.permissions (jsonb, never null, '{}' to start). One key per
--    permission, true or false. A key that is missing means that
--    permission's default, so every technician starts exactly as before and
--    nothing has to be filled in. The check allows only a JSON object whose
--    keys are permissions Scope knows and whose values are true or false.
--
-- 2. public.team_permission_defaults() is the one list on the server: each
--    known key and its default. The app keeps the same list once
--    (permissions.js). A new permission is one key here (and in the app);
--    the check and my_permission() both read this list.
--    Today: invoiceUnassigned (default true) - "Can invoice jobs nobody is
--    assigned to".
--
-- 3. public.my_permission(key) answers for the caller only: their own row's
--    value, or the default when it says nothing. A key Scope does not know
--    is false, and so is everything for someone with no place in a business
--    (signed out, or a subcontractor: they have no user_roles row, 048).
--
-- 4. public.tech_may_invoice_job() (057) is redefined: a job assigned to the
--    caller is allowed as before; a job assigned to nobody is allowed only
--    while my_permission('invoiceUnassigned') says so. "Nobody" is exactly
--    owns_job()'s own test: coalesce(assigned_to, '') = '' (016, 041). The
--    three technician invoice rules (057) call it, so with the switch off a
--    technician can no longer read, add or change an invoice on a job nobody
--    is assigned to. Their jobs, reports and photos are not touched:
--    owns_job() and every other rule stay exactly as they are. The owner
--    has their own invoice rules and is never limited.
--
-- 5. public.team_member_set_permission(user, key, allowed) is the one way
--    in, from the Team screen. Only the business's owner (admin), only for a
--    technician in the same business (never the owner's own row), only a
--    known key, and only true or false. It changes that one key and
--    updated_at, nothing else, and returns the person's permissions.
--
-- Nothing is sent to anyone by this file, and no row is changed: every
-- technician keeps the default (allowed) until the owner switches it off.
-- Additive and safe to run twice. Grants are explicit: a missing GRANT once
-- read as "permission denied" (42501) for a morning (migration 009).

-- ------------------------------------------- 2. the list, and its check ---
create or replace function public.team_permission_defaults()
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $$
  select '{"invoiceUnassigned": true}'::jsonb;
$$;

comment on function public.team_permission_defaults() is
  'Every permission Scope knows, with its default (062). The app keeps the same list in permissions.js.';

create or replace function public.team_permissions_ok(p jsonb)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p is null or jsonb_typeof(p) <> 'object' then false
    else not exists (
      select 1 from jsonb_each(p) e
       where not (public.team_permission_defaults() ? e.key)
          or jsonb_typeof(e.value) <> 'boolean'
    )
  end;
$$;

comment on function public.team_permissions_ok(jsonb) is
  'True for a JSON object of known permission keys with true / false values (062).';

revoke all on function public.team_permission_defaults() from public, anon;
revoke all on function public.team_permissions_ok(jsonb) from public, anon;
grant execute on function public.team_permission_defaults() to authenticated, service_role;
grant execute on function public.team_permissions_ok(jsonb) to authenticated, service_role;

-- ------------------------------------------------------- 1. the column ---
alter table public.user_roles add column if not exists permissions jsonb not null default '{}'::jsonb;

-- Made again each run, so a later permission added to the list above is
-- allowed here at once.
alter table public.user_roles drop constraint if exists user_roles_permissions_known;
alter table public.user_roles
  add constraint user_roles_permissions_known
  check (public.team_permissions_ok(permissions));

comment on column public.user_roles.permissions is
  'v216: what the owner allows this technician, {key: true/false}. A missing key means its default '
  '(team_permission_defaults). Set only through team_member_set_permission (062).';

-- Read by the business as the rest of the row is (016, 033). Nobody writes
-- user_roles through the app: there is no insert or update rule, so the
-- one way in is the function below.
grant select (permissions) on public.user_roles to authenticated;
grant select (permissions) on public.user_roles to service_role;

-- ------------------------------------------------ 3. one permission, mine ---
create or replace function public.my_permission(p_key text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_key is null or not (public.team_permission_defaults() ? p_key) then false
    else coalesce((
      select case
               when jsonb_typeof(r.permissions -> p_key) = 'boolean' then (r.permissions ->> p_key)::boolean
               else (public.team_permission_defaults() ->> p_key)::boolean
             end
        from public.user_roles r
       where r.user_id = auth.uid()
    ), false)
  end;
$$;

comment on function public.my_permission(text) is
  'The caller''s own answer for one permission: their row''s value, or the default. Unknown key or no row: false (062).';

revoke all on function public.my_permission(text) from public, anon;
grant execute on function public.my_permission(text) to authenticated;

-- ------------------------------- 4. who may invoice a job nobody has ---
-- As 057, with one more line: a job assigned to nobody is the caller's to
-- invoice only while the owner allows it. owns_job() itself is not changed.
create or replace function public.tech_may_invoice_job(p_job_id text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.user_roles r
    join public.jobs j on j.org_id = r.org_id
    where r.user_id = auth.uid()
      and r.role = 'technician'
      and r.org_id is not null
      and p_job_id is not null
      and j.id = p_job_id
      and public.owns_job(j.assigned_to)
      and (coalesce(j.assigned_to, '') <> '' or public.my_permission('invoiceUnassigned'))
  );
$$;

comment on function public.tech_may_invoice_job(text) is
  'True when the caller is a technician of the job''s own business and the job is theirs by owns_job(); '
  'a job assigned to nobody only while my_permission(''invoiceUnassigned''). Used by the technician invoice rules (057, 062).';

revoke all on function public.tech_may_invoice_job(text) from public, anon;
grant execute on function public.tech_may_invoice_job(text) to authenticated;

-- ---------------------------------------------- 5. the owner sets one ---
create or replace function public.team_member_set_permission(p_user uuid, p_key text, p_allowed boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me      uuid := auth.uid();
  my_org  uuid;
  target  public.user_roles%rowtype;
  result  jsonb;
begin
  if me is null then
    raise exception 'Sign in again to change what someone can do.' using errcode = '28000';
  end if;
  my_org := public.my_org_id();

  select * into target from public.user_roles where user_id = p_user;
  if not found or target.org_id is distinct from my_org or my_org is null then
    raise exception 'That person is not on your team.' using errcode = '42501';
  end if;
  if not public.is_admin() then
    raise exception 'Only the business owner can change what someone can do.' using errcode = '42501';
  end if;
  if p_user = me or target.role is distinct from 'technician' then
    raise exception 'Only a technician''s permissions can be changed. The owner can do everything.' using errcode = '42501';
  end if;
  if p_key is null or not (public.team_permission_defaults() ? p_key) then
    raise exception 'Scope does not know that permission.' using errcode = '22023';
  end if;
  if p_allowed is null then
    raise exception 'A permission is either on or off.' using errcode = '22023';
  end if;

  update public.user_roles
     set permissions = coalesce(permissions, '{}'::jsonb) || jsonb_build_object(p_key, p_allowed),
         updated_at  = now()
   where user_id = p_user
  returning permissions into result;

  return result;
end
$$;

comment on function public.team_member_set_permission(uuid, text, boolean) is
  'The owner switches one permission for a technician of the same business; returns their permissions (062).';

revoke all on function public.team_member_set_permission(uuid, text, boolean) from public, anon;
grant execute on function public.team_member_set_permission(uuid, text, boolean) to authenticated;

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'user_roles' and column_name = 'permissions' and is_nullable = 'NO')  as permissions_column,
  exists (select 1 from pg_constraint where conname = 'user_roles_permissions_known')              as permissions_check,
  has_column_privilege('authenticated', 'public.user_roles', 'permissions', 'SELECT')            as team_can_read,
  has_function_privilege('authenticated', 'public.my_permission(text)', 'EXECUTE')               as my_permission_for_team,
  not has_function_privilege('anon', 'public.my_permission(text)', 'EXECUTE')                    as my_permission_not_anon,
  has_function_privilege('authenticated', 'public.team_member_set_permission(uuid, text, boolean)', 'EXECUTE')
                                                                                                  as owner_can_set,
  not has_function_privilege('anon', 'public.team_member_set_permission(uuid, text, boolean)', 'EXECUTE')
                                                                                                  as set_not_anon,
  position('invoiceUnassigned' in pg_get_functiondef('public.tech_may_invoice_job(text)'::regprocedure)) > 0
                                                                                                  as invoice_rule_asks,
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'invoices'
     and policyname like 'org technician can %') = 3                                              as technician_invoice_rules,
  not exists (select 1 from public.user_roles where not public.team_permissions_ok(permissions))  as every_row_valid;
