-- 067: asking the owner for a finished job nobody is on (v218, 9 Dec 2026).
--
-- WHY. The 30-user test (B29) found a technician set to invoice only the
-- jobs given to him (062's invoiceUnassigned off), and to ask for jobs
-- nobody has (063's takeUnassigned off), told on a finished job nobody was
-- on: "Ask the owner to give you this job." There was no way to ask: the
-- app's picker opened empty, because 063's job_request_make refuses every
-- finished job ("a finished job is a record of who did it").
--
-- A finished job NOBODY is on has no record of who did it to keep. So the
-- one request now taken about a finished job is a technician asking for it
-- for themselves: the job is finished (completed or review), nobody is
-- assigned to it, the request is from nobody (p_from '') and to the caller's
-- own email. Every other request about a finished job is refused exactly as
-- before, with the same words. Everything else in job_request_make is 063's,
-- word for word.
--
-- The owner approves it as any other request: the app records 'approved'
-- (job_request_decide, unchanged) and then gives the job to the technician
-- on the jobs path, as today. 063's guard on jobs (jobs_guard_take_unassigned)
-- limits only a technician, never the owner.
--
-- UNTIL THIS IS APPLIED the app (v218) offers the request, the server
-- refuses it with 063's words, and the app says the server needs one more
-- update and to ring the owner. Nothing is lost and nothing else changes.
--
-- Nothing is sent to anyone by this file: no email, no text. Safe to run
-- twice (create or replace). Grants are explicit: a missing GRANT once read
-- as "permission denied" (42501) for a morning (migration 009).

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
  -- 067: a finished job stays as it is, except one NOBODY is on, asked for
  -- by the technician for themselves (it has no record of who did it).
  if coalesce(v_job.status, '') in ('completed', 'review')
     and not (coalesce(btrim(v_job.assigned_to), '') = '' and v_from = '' and v_to = v_email and v_email <> '') then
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
  'A technician asks the owner to give a job of their business to someone on the team; one open request per job (063). '
  'A finished job only when nobody is on it and the technician asks for it for themselves (067).';

revoke all on function public.job_request_make(text, text, text, text, text, bigint) from public, anon;
grant execute on function public.job_request_make(text, text, text, text, text, bigint) to authenticated;

-- --------------------------------------------------------------- check ---
select
  pg_get_functiondef('public.job_request_make(text, text, text, text, text, bigint)'::regprocedure)
    ~* 'v_to = v_email'                                                                          as finished_unassigned_self_ask,
  pg_get_functiondef('public.job_request_make(text, text, text, text, text, bigint)'::regprocedure)
    ~* 'security definer'                                                                        as still_definer,
  has_function_privilege('authenticated', 'public.job_request_make(text, text, text, text, text, bigint)', 'EXECUTE') as team_can_ask,
  not has_function_privilege('anon', 'public.job_request_make(text, text, text, text, text, bigint)', 'EXECUTE') as anon_cannot_ask;
