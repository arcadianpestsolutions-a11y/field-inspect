-- 079: the client page lists the invoices sent to the client (v234, 16 Dec 2026).
--
-- WHY. Tal was asked "Should the client page only show visits after a
-- booking confirmation has gone out?" and "Should it list invoices too?" and
-- said "yes to all keep on". The client page (v232, portal.html?c=<token>,
-- the client-portal function's ?c= path) now lists, as well as before:
--   - a coming visit ONLY once the client has been told about it for that
--     time. Nothing here is needed for that: the proofs are already kept.
--       jobs.confirmation_sent_for_at, jobs.day_before_sent_for_at (019),
--         stamped by send-client-message only after a send went;
--       client_acceptances (030/034), kind 'agreement': the client's own
--         acceptance of the inspection agreement, with the start it was for
--         in presented.scheduledAt;
--       jobs.follow_up (046) clientToldForAt: the office's "Client has been
--         told" on the booking (booking-notice.js), with an entry in the
--         job's ownMessages history (who, when, the time told).
--   - the invoices emailed from Scope TO THIS CLIENT (v234 review, SEC-2:
--     the server's own stamp below, never the app's emailed_at, because the
--     send sheet's To box can be changed to an agent's address), billed to
--     them, not cancelled in Xero, not changed since. Their number, date,
--     total, paid or due. service_role can already read invoices (033).
--
-- WHAT THIS ADDS. Three columns, written only by send-report-email (the
-- server), after the email to the client went:
--   public.invoices.client_emailed_to text: the client's address the email
--     went to, in lower case, when it was the address on the invoice;
--   public.invoices.client_emailed_at bigint: when;
--   public.invoices.pay_link_sent_at bigint: when such an email last
--     carried Square's "Pay online" button.
-- An invoice emailed to anyone else (the To box changed to an agent's or a
-- property manager's address) is not stamped, so it never shows on the
-- client's page. The client page (client-portal ?c=) lists an invoice only
-- with client_emailed_to equal to the invoice's and the job's client email,
-- and offers "Pay online" only when pay_link_sent_at is set too. Invoices
-- emailed before this is applied have no stamp and are not listed until
-- they are emailed again.
--
-- THE STAMPS STAY THE SERVER'S. A signed-in member could otherwise write
-- them through the API (a new column takes the table's grants). The
-- trigger below keeps them as they were for any write from the app's
-- logins (the 069 pattern): only the Edge Functions (service_role) set them.
--
-- GRANTS. A new column of an existing table takes the table's grants: the
-- app's logins read it as they read the invoice (their rules, 016/057, are
-- not changed). service_role (the Edge Functions) could already read every
-- invoice column (033); it is given UPDATE on these three columns only, as
-- 058 did for the Square columns. Nothing is revoked from public.invoices:
-- the table's grants are the app's and are left exactly as they are.
--
-- Nothing is sent to anyone. No row changes. Additive only, safe to run twice.

alter table public.invoices add column if not exists pay_link_sent_at bigint;
alter table public.invoices add column if not exists client_emailed_to text;
alter table public.invoices add column if not exists client_emailed_at bigint;

comment on column public.invoices.pay_link_sent_at is
  'v234: when an email of this invoice to the client last carried Square''s Pay online button (written by send-report-email after '
  'the email went). The client page (client-portal ?c=) offers that link only when this is set.';
comment on column public.invoices.client_emailed_to is
  'v234: the client address (lower case) this invoice was last emailed to by send-report-email, when it was the address on the invoice.';
comment on column public.invoices.client_emailed_at is
  'v234: when send-report-email last emailed this invoice to the address on it. The client page lists only invoices with this set.';

grant update (pay_link_sent_at, client_emailed_to, client_emailed_at) on public.invoices to service_role;

-- ------------------------------------ the stamps stay the server's ---
create or replace function public.invoices_keep_client_stamps()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  claims text := nullif(current_setting('request.jwt.claims', true), '');
  caller text;
begin
  caller := coalesce(case when claims is not null then claims::jsonb ->> 'role' end,
                     nullif(current_setting('request.jwt.claim.role', true), ''), '');
  if current_user not in ('authenticated', 'anon') and caller not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.pay_link_sent_at := null;
    new.client_emailed_to := null;
    new.client_emailed_at := null;
  else
    new.pay_link_sent_at := old.pay_link_sent_at;
    new.client_emailed_to := old.client_emailed_to;
    new.client_emailed_at := old.client_emailed_at;
  end if;
  return new;
end
$fn$;

revoke all on function public.invoices_keep_client_stamps() from public, anon, authenticated;

drop trigger if exists invoices_keep_client_stamps on public.invoices;
create trigger invoices_keep_client_stamps
  before update of pay_link_sent_at, client_emailed_to, client_emailed_at on public.invoices
  for each row execute function public.invoices_keep_client_stamps();

drop trigger if exists invoices_keep_client_stamps_new on public.invoices;
create trigger invoices_keep_client_stamps_new
  before insert on public.invoices
  for each row execute function public.invoices_keep_client_stamps();

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'invoices' and column_name = 'pay_link_sent_at'
            and data_type = 'bigint')                                                           as pay_link_column,
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'invoices' and column_name = 'client_emailed_to')                  as emailed_to_column,
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'invoices' and column_name = 'client_emailed_at'
            and data_type = 'bigint')                                                           as emailed_at_column,
  has_column_privilege('service_role', 'public.invoices', 'pay_link_sent_at', 'UPDATE')         as function_can_stamp,
  has_column_privilege('service_role', 'public.invoices', 'client_emailed_at', 'UPDATE')        as function_can_stamp_sent,
  (select count(*) from pg_trigger where tgrelid = 'public.invoices'::regclass
     and tgname in ('invoices_keep_client_stamps', 'invoices_keep_client_stamps_new'))          as stamp_guards,
  has_column_privilege('service_role', 'public.invoices', 'emailed_at', 'SELECT')               as function_reads_emailed,
  has_column_privilege('service_role', 'public.jobs', 'follow_up', 'SELECT')                    as function_reads_told,
  has_column_privilege('service_role', 'public.client_acceptances', 'presented', 'SELECT')      as function_reads_agreements,
  has_table_privilege('service_role', 'public.invoices', 'DELETE')                              as function_can_delete_invoices,
  has_table_privilege('anon', 'public.invoices', 'SELECT')                                      as anon_can_read_invoices,
  (select count(*) from public.invoices where client_emailed_at is not null)                    as stamped_now;
