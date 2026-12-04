-- 063: asking the owner to move a job, and taking a job nobody has as a
-- permission (v217, 4 Dec 2026).
--
-- WHY. After v216 (migration 062) a technician with "Can invoice jobs nobody
-- is assigned to" switched off could still give such a job to himself (the
-- jobs rule, 016 / 023: owns_job() is true for a job nobody has) and then
-- invoice it. Asked whether to leave it, block it or add a second switch,
-- Tal said: "as default alex should be able to assign himself jobs or switch
-- them around, or it opens a request to put it on someone else."
--
-- 1. A SECOND PERMISSION. takeUnassigned, "Can take jobs nobody is assigned
--    to", on by default. public.team_permission_defaults() is redefined with
--    it and the check on user_roles.permissions is made again (062's shape),
--    so the owner switches it on the Team screen through 062's
--    team_member_set_permission. invoiceUnassigned is unchanged. No row is
--    changed: every technician keeps the default (allowed).
--
-- 2. THE GUARD ON JOBS. public.jobs_guard_take_unassigned(), before an
--    update of assigned_to: for a signed-in technician only (not the owner,
--    not the Edge Functions, not SQL run by hand: who is writing is read
--    from the API's own claims, as 057's invoices_guard_number does), a
--    change from nobody (coalesce(old.assigned_to, '') = '', owns_job()'s
--    own "nobody") to someone is refused unless my_permission('takeUnassigned').
--    Plain words, errcode 42501, hint 'scope:take-refused'. Giving their own
--    job back to nobody is never limited, and nor is a new job (an insert):
--    a technician still makes their own jobs. A subcontractor saves through
--    sub_save_job (048), which never changes assigned_to.
--
-- 3. REQUESTS. public.job_requests: one row per request to the owner to give
--    a job to a person. Read through row-level security: a technician their
--    own; the owner every one of their business; another business nothing;
--    a login with no team row (a subcontractor, 048) nothing. Written ONLY
--    through three functions (there is no insert, update or delete grant):
--      job_request_make(id, job, from, to, note, created_at)
--          a technician asks, as themselves, about an unfinished job of
--          their own business, from the job's person right now (otherwise
--          'scope:job-changed'), to someone on the team, with a note of at
--          most 200 characters. The same id again hands back the same row,
--          so a retry never makes a second. Asking again about the same job
--          replaces their own open request; someone else's open request on
--          it is refused ('scope:already-asked'). One open request per job
--          is also held by a unique index.
--      job_request_cancel(id)
--          the person who asked takes back their own open request.
--      job_request_decide(id, status)
--          the owner of that business records 'approved', 'declined' or
--          'closed' (no longer needed).
--    Both answers lock the row first, so two at once (the owner approving
--    as the technician cancels, or two of the owner's devices) never
--    overwrite each other: the first stands and the second gets it back.
--    The owner's app asks job_request_decide BEFORE it moves the job and
--    moves it only on 'approved'. A job that is not on the server (made on
--    a phone with no signal, its sync still to come) is refused with the
--    hint 'scope:job-missing', so the app keeps the request and tries again.
--    The job itself is changed by the owner's app on the jobs path, as
--    today; a request only records the decision. updated_at (epoch
--    milliseconds, as the app's other synced tables) is stamped by the
--    server on every change, so phones can read what changed.
--
-- Nothing is sent to anyone by this file or by a request: no email, no
-- text. Additive and safe to run twice. Grants are explicit: a missing GRANT
-- once read as "permission denied" (42501) for a morning (migration 009).

-- ------------------------------------------ 1. the list, and its check ---
create or replace function public.team_permission_defaults()
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select '{"invoiceUnassigned": true, "takeUnassigned": true}'::jsonb;
$fn$;

comment on function public.team_permission_defaults() is
  'Every permission Scope knows, with its default (062, 063). The app keeps the same list in permissions.js.';

create or replace function public.team_permissions_ok(p jsonb)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select case
    when p is null or jsonb_typeof(p) <> 'object' then false
    else not exists (
      select 1 from jsonb_each(p) e
       where not (public.team_permission_defaults() ? e.key)
          or jsonb_typeof(e.value) <> 'boolean'
    )
  end;
$fn$;

comment on function public.team_permissions_ok(jsonb) is
  'True for a JSON object of known permission keys with true / false values (062, 063).';

revoke all on function public.team_permission_defaults() from public, anon;
revoke all on function public.team_permissions_ok(jsonb) from public, anon;
grant execute on function public.team_permission_defaults() to authenticated, service_role;
grant execute on function public.team_permissions_ok(jsonb) to authenticated, service_role;

-- Made again, so the new key is allowed at once.
alter table public.user_roles drop constraint if exists user_roles_permissions_known;
alter table public.user_roles
  add constraint user_roles_permissions_known
  check (public.team_permissions_ok(permissions));

-- ------------------------------------------------- 2. the guard on jobs ---
-- Security definer so it can read user_roles whatever the rules on it say.
-- That makes current_user the owner in here, so who is writing is read from
-- the API's own claims: the app's logins are 'authenticated' and 'anon'.
create or replace function public.jobs_guard_take_unassigned()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  claims  text := nullif(current_setting('request.jwt.claims', true), '');
  caller  text;
begin
  caller := coalesce(case when claims is not null then claims::jsonb ->> 'role' end,
                     nullif(current_setting('request.jwt.claim.role', true), ''), '');
  if caller not in ('authenticated', 'anon') then
    return new;
  end if;
  -- Only nobody -> someone. Their own job back to nobody, or a change
  -- between people (the jobs rule already holds that), is not this.
  if coalesce(old.assigned_to, '') <> '' or coalesce(new.assigned_to, '') = '' then
    return new;
  end if;
  -- A technician only: the owner is never limited, and a login with no
  -- team row has its own rules (048).
  if not exists (select 1 from public.user_roles g where g.user_id = auth.uid() and g.role = 'technician') then
    return new;
  end if;
  if public.my_permission('takeUnassigned') then
    return new;
  end if;
  raise exception 'You''re set to ask the owner for jobs nobody is assigned to, so this job was not taken. Ask for it instead.'
    using errcode = '42501', hint = 'scope:take-refused';
end
$fn$;

comment on function public.jobs_guard_take_unassigned() is
  'Refuses a technician taking a job nobody is assigned to while my_permission(''takeUnassigned'') is off (063).';

revoke all on function public.jobs_guard_take_unassigned() from public, anon, authenticated;

drop trigger if exists jobs_guard_take_unassigned on public.jobs;
create trigger jobs_guard_take_unassigned
  before update of assigned_to on public.jobs
  for each row execute function public.jobs_guard_take_unassigned();

-- ------------------------------------------------------- 3. requests ---
create table if not exists public.job_requests (
  id                 text primary key check (char_length(id) between 1 and 80),
  org_id             uuid not null references public.organisations(id) on delete cascade,
  job_id             text not null check (char_length(job_id) between 1 and 80),
  requested_by       uuid not null references auth.users(id) on delete cascade,
  requested_by_email text not null default '' check (char_length(requested_by_email) <= 200),
  from_assignee      text not null default '' check (char_length(from_assignee) <= 200),
  to_assignee        text not null check (char_length(to_assignee) between 1 and 200),
  note               text not null default '' check (char_length(note) <= 200),
  status             text not null default 'open'
                       check (status in ('open', 'approved', 'declined', 'cancelled', 'closed')),
  created_at         bigint not null,
  updated_at         bigint not null,
  decided_at         bigint,
  decided_by         uuid references auth.users(id) on delete set null,
  decided_by_email   text not null default '' check (char_length(decided_by_email) <= 200)
);

comment on table public.job_requests is
  'v217: a technician asks the owner to give a job to someone. Read by row-level security; written only by '
  'job_request_make / job_request_cancel / job_request_decide (063). Nothing is emailed or texted.';

-- One open request per job.
create unique index if not exists job_requests_one_open on public.job_requests (job_id) where status = 'open';
create index if not exists job_requests_org_updated on public.job_requests (org_id, updated_at);
create index if not exists job_requests_requester_updated on public.job_requests (requested_by, updated_at);

alter table public.job_requests enable row level security;

drop policy if exists "org owner can read job requests" on public.job_requests;
create policy "org owner can read job requests" on public.job_requests
  for select to authenticated
  using (org_id = public.my_org_id() and public.is_admin());

drop policy if exists "requester can read own job requests" on public.job_requests;
create policy "requester can read own job requests" on public.job_requests
  for select to authenticated
  using (org_id = public.my_org_id() and requested_by = auth.uid());

-- No insert, update or delete rule, and no grant for them either: the three
-- functions below are the only way in.
revoke all on public.job_requests from public, anon, authenticated;
grant select on public.job_requests to authenticated;
-- The Edge Functions never write a request: reading only, and none of the
-- extra rights Supabase hands out by default (033; v217 review).
revoke all on public.job_requests from service_role;
grant select on public.job_requests to service_role;

-- A technician asks.
create or replace function public.job_request_make(
  p_id text, p_job_id text, p_from text, p_to text, p_note text default '', p_created_at bigint default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me    uuid := auth.uid();
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_org   uuid;
  v_role  text;
  v_job   public.jobs%rowtype;
  v_have  public.job_requests%rowtype;
  v_row   public.job_requests%rowtype;
  v_now   bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_to    text := lower(btrim(coalesce(p_to, '')));
  v_from  text := lower(btrim(coalesce(p_from, '')));
  v_note  text := btrim(coalesce(p_note, ''));
  v_at    bigint;
begin
  if v_me is null then
    raise exception 'Sign in again to ask the owner.' using errcode = '28000';
  end if;
  select ur.org_id, ur.role into v_org, v_role from public.user_roles ur where ur.user_id = v_me;
  if v_org is null or v_role is distinct from 'technician' then
    raise exception 'Only a technician of the business can ask the owner to move a job.' using errcode = '42501';
  end if;
  if p_id is null or char_length(p_id) < 1 or char_length(p_id) > 80 then
    raise exception 'That request has no id.' using errcode = '22023';
  end if;

  -- The same request again (a retry after a lost answer): the same row back.
  select * into v_have from public.job_requests where id = p_id;
  if found then
    if v_have.requested_by is distinct from v_me then
      raise exception 'That request is not yours.' using errcode = '42501';
    end if;
    return to_jsonb(v_have);
  end if;

  select * into v_job from public.jobs where id = p_job_id and org_id = v_org;
  if not found then
    -- Also a job made on the phone with no signal whose own sync has not got
    -- here yet: the hint lets the app keep the request and try again.
    raise exception 'That job is not in your business.' using errcode = '42501', hint = 'scope:job-missing';
  end if;
  if v_to = '' or char_length(v_to) > 200 then
    raise exception 'Say who should get the job.' using errcode = '22023';
  end if;
  if char_length(v_note) > 200 then
    raise exception 'A note can be at most 200 characters.' using errcode = '22023';
  end if;
  if coalesce(v_job.status, '') in ('completed', 'review') then
    raise exception 'That job is finished, so who did it stays as it is.' using errcode = '22023';
  end if;
  if lower(coalesce(v_job.assigned_to, '')) is distinct from v_from then
    raise exception 'That job has changed since you asked, so the request was not sent.'
      using errcode = 'P0001', hint = 'scope:job-changed';
  end if;
  if v_to = lower(coalesce(v_job.assigned_to, '')) then
    raise exception 'That person already has the job.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.user_roles t where t.org_id = v_org and lower(coalesce(t.email, '')) = v_to) then
    raise exception 'Only someone on the team can be given the job.' using errcode = '22023';
  end if;

  -- Asking again about the same job replaces your own open request.
  update public.job_requests
     set status = 'cancelled', updated_at = greatest(v_now, updated_at + 1)
   where job_id = v_job.id and status = 'open' and requested_by = v_me;
  if exists (select 1 from public.job_requests where job_id = v_job.id and status = 'open') then
    raise exception 'Someone else has already asked about this job. The owner will answer that first.'
      using errcode = '23505', hint = 'scope:already-asked';
  end if;

  v_at := case when p_created_at between v_now - 30 * 86400000::bigint and v_now + 300000 then p_created_at else v_now end;
  begin
    insert into public.job_requests (id, org_id, job_id, requested_by, requested_by_email,
                                     from_assignee, to_assignee, note, status, created_at, updated_at)
    values (p_id, v_org, v_job.id, v_me, v_email, v_from, v_to, v_note, 'open', v_at, v_now)
    returning * into v_row;
  exception when unique_violation then
    -- The same id sent twice at once, or another open request a moment ago.
    select * into v_have from public.job_requests where id = p_id;
    if found and v_have.requested_by = v_me then
      return to_jsonb(v_have);
    end if;
    raise exception 'Someone else has already asked about this job. The owner will answer that first.'
      using errcode = '23505', hint = 'scope:already-asked';
  end;
  return to_jsonb(v_row);
end
$fn$;

comment on function public.job_request_make(text, text, text, text, text, bigint) is
  'A technician asks the owner to give a job of their business to someone on the team; one open request per job (063).';

-- The person who asked takes it back.
create or replace function public.job_request_cancel(p_id text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me  uuid := auth.uid();
  v_row public.job_requests%rowtype;
  v_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if v_me is null then
    raise exception 'Sign in again to cancel a request.' using errcode = '28000';
  end if;
  -- Locked: an answer at the same moment waits, then reads what was saved
  -- (two answers at once never overwrite each other; v217 review).
  select * into v_row from public.job_requests where id = p_id for update;
  if not found then
    -- Never reached the server: nothing to take back.
    return null;
  end if;
  if v_row.requested_by is distinct from v_me or v_row.org_id is distinct from public.my_org_id() then
    raise exception 'Only the person who asked can cancel a request.' using errcode = '42501';
  end if;
  if v_row.status <> 'open' then
    -- Answered already: the answer stands.
    return to_jsonb(v_row);
  end if;
  update public.job_requests
     set status = 'cancelled', updated_at = greatest(v_now, updated_at + 1)
   where id = p_id and status = 'open'
  returning * into v_row;
  if not found then
    select * into v_row from public.job_requests where id = p_id;
  end if;
  return to_jsonb(v_row);
end
$fn$;

comment on function public.job_request_cancel(text) is
  'The person who asked cancels their own open request (063).';

-- The owner answers.
create or replace function public.job_request_decide(p_id text, p_status text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_me    uuid := auth.uid();
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_org   uuid;
  v_row   public.job_requests%rowtype;
  v_now   bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if v_me is null then
    raise exception 'Sign in again to answer a request.' using errcode = '28000';
  end if;
  if p_status is null or p_status not in ('approved', 'declined', 'closed') then
    raise exception 'A request is approved, declined or closed.' using errcode = '22023';
  end if;
  v_org := public.my_org_id();
  -- Locked, as in job_request_cancel: the first answer stands. The app asks
  -- here BEFORE it moves the job, and moves it only on 'approved'.
  select * into v_row from public.job_requests where id = p_id for update;
  if not found or v_org is null or v_row.org_id is distinct from v_org then
    raise exception 'That request is not in your business.' using errcode = '42501';
  end if;
  if not public.is_admin() then
    raise exception 'Only the business owner can answer a request.' using errcode = '42501';
  end if;
  if v_row.status <> 'open' then
    -- Answered already (or cancelled): kept as it is.
    return to_jsonb(v_row);
  end if;
  update public.job_requests
     set status = p_status, decided_at = v_now, decided_by = v_me, decided_by_email = v_email,
         updated_at = greatest(v_now, updated_at + 1)
   where id = p_id and status = 'open'
  returning * into v_row;
  if not found then
    select * into v_row from public.job_requests where id = p_id;
  end if;
  return to_jsonb(v_row);
end
$fn$;

comment on function public.job_request_decide(text, text) is
  'The owner of the business records approved, declined or closed on an open request (063).';

revoke all on function public.job_request_make(text, text, text, text, text, bigint) from public, anon;
revoke all on function public.job_request_cancel(text) from public, anon;
revoke all on function public.job_request_decide(text, text) from public, anon;
grant execute on function public.job_request_make(text, text, text, text, text, bigint) to authenticated;
grant execute on function public.job_request_cancel(text) to authenticated;
grant execute on function public.job_request_decide(text, text) to authenticated;

-- --------------------------------------------------------------- check ---
select
  (public.team_permission_defaults() ->> 'takeUnassigned') = 'true'
    and (public.team_permission_defaults() ->> 'invoiceUnassigned') = 'true'                    as take_permission_listed,
  public.team_permissions_ok('{"takeUnassigned": false}'::jsonb)                                 as take_permission_allowed,
  exists (select 1 from pg_constraint where conname = 'user_roles_permissions_known')           as permissions_check,
  exists (select 1 from pg_trigger where tgname = 'jobs_guard_take_unassigned'
            and tgrelid = 'public.jobs'::regclass and tgenabled <> 'D'
            and pg_get_triggerdef(oid) ~* 'before update of assigned_to on (public\.)?jobs for each row') as take_guard,
  not has_function_privilege('authenticated', 'public.jobs_guard_take_unassigned()', 'EXECUTE')  as guard_not_callable,
  (select relrowsecurity from pg_class where oid = 'public.job_requests'::regclass)              as requests_rls,
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'job_requests'
     and cmd = 'SELECT') = 2
    and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'job_requests'
                      and cmd <> 'SELECT')                                                       as requests_read_rules_only,
  has_table_privilege('authenticated', 'public.job_requests', 'SELECT')                          as team_can_read,
  not has_table_privilege('authenticated', 'public.job_requests', 'INSERT')
    and not has_table_privilege('authenticated', 'public.job_requests', 'UPDATE')
    and not has_table_privilege('authenticated', 'public.job_requests', 'DELETE')                as team_cannot_write,
  not has_table_privilege('anon', 'public.job_requests', 'SELECT')                               as anon_cannot_read,
  exists (select 1 from pg_index i
            join pg_class c on c.oid = i.indexrelid
            join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relname = 'job_requests_one_open'
             and i.indisunique and i.indpred is not null)                                       as one_open_per_job,
  pg_get_functiondef('public.job_request_decide(text, text)'::regprocedure) ~* 'for update'
    and pg_get_functiondef('public.job_request_cancel(text)'::regprocedure) ~* 'for update'     as answers_locked,
  has_table_privilege('service_role', 'public.job_requests', 'SELECT')
    and not exists (select 1 from pg_class c cross join lateral aclexplode(c.relacl) a
                     where c.oid = 'public.job_requests'::regclass
                       and a.grantee = 'service_role'::regrole::oid and a.privilege_type <> 'SELECT') as service_reads_only,
  has_function_privilege('authenticated', 'public.job_request_make(text, text, text, text, text, bigint)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.job_request_cancel(text)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.job_request_decide(text, text)', 'EXECUTE') as team_can_ask,
  not has_function_privilege('anon', 'public.job_request_make(text, text, text, text, text, bigint)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.job_request_cancel(text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.job_request_decide(text, text)', 'EXECUTE')  as anon_cannot_ask,
  not exists (select 1 from public.user_roles where not public.team_permissions_ok(permissions)) as every_row_valid;
