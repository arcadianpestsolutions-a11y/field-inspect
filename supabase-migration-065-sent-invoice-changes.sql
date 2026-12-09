-- 065: notes of changes made to an invoice after it was sent (v218, 8 Dec 2026).
--
-- WHY. The 30-user test (B02) found an invoice already emailed to the client
-- and pushed to Xero could be changed with no warning, and saved itself: a
-- slipped zero took one from $489.50 to $4,251.50, and Scope, Xero and the
-- client's copy then had three amounts under one invoice number. From v218 a
-- sent invoice is locked in the app. Changing one takes a deliberate step
-- ("Change a sent invoice") that asks why, and the reason, the old and new
-- totals, what changed, when and who are noted on the invoice.
--
-- WHAT. One column, public.invoices.sent_changes: a JSON list of those notes,
-- oldest first, each { id, at, by, reason, oldTotalCents, newTotalCents,
-- what }. The app only ever adds to it (two copies are joined by note id,
-- invoicing.js mergeSentChanges), and sends it only when there is at least
-- one note, so an invoice never changed after sending is stored exactly as
-- before.
--
-- BEFORE THIS IS APPLIED. The app works without it: the first save that
-- carries a note is refused for the unknown column, sync.js leaves the column
-- off from then on (sentChangesMissing), and the notes stay on the device
-- that made them, kept through every pull (remoteInvoiceToLocal joins them
-- with the server's). Once 065 is in, the next save of that invoice sends
-- them.
--
-- WHO SEES IT. The same people who see the invoice: the owner, and a
-- technician the invoices of their own jobs (057's rules on the row; nothing
-- here changes them). A subcontractor sees no invoices (048). The client page
-- and portal chat name the columns they read (client-portal, portal-chat),
-- and this is not one of them, so a reason never reaches a client.
--
-- Nothing else is changed. No existing row is touched.

alter table public.invoices add column if not exists sent_changes jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'invoices_sent_changes_shape') then
    alter table public.invoices
      add constraint invoices_sent_changes_shape
      check (sent_changes is null or (
        jsonb_typeof(sent_changes) = 'array'
        and jsonb_array_length(sent_changes) <= 200
        and pg_column_size(sent_changes) <= 65536
      ));
  end if;
end $$;

comment on column public.invoices.sent_changes is
  'v218 (B02, invoice-ui.js): notes of changes made after the invoice was sent (emailed, in Xero or Square): '
  'reason, old and new totals, what changed, when, who. Added to only; never shown on the client''s copy.';

-- Explicit, as every new column since 059: the table-wide grants of 009 cover
-- it today, but a later column-level revoke would not.
grant select (sent_changes), insert (sent_changes), update (sent_changes) on public.invoices to authenticated;
grant select (sent_changes), insert (sent_changes), update (sent_changes) on public.invoices to service_role;
-- anon has nothing on invoices (009, 016) and is given nothing here.

-- --------------------------------------------------------------- check ---
select
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'invoices' and column_name = 'sent_changes' and data_type = 'jsonb') as sent_changes_column,
  exists (select 1 from pg_constraint where conname = 'invoices_sent_changes_shape')            as sent_changes_check,
  has_column_privilege('authenticated', 'public.invoices', 'sent_changes', 'UPDATE')
    and has_column_privilege('authenticated', 'public.invoices', 'sent_changes', 'INSERT')
    and has_column_privilege('authenticated', 'public.invoices', 'sent_changes', 'SELECT')    as phones_can_store,
  not has_column_privilege('anon', 'public.invoices', 'sent_changes', 'SELECT')                 as anon_cannot_read,
  (select count(*) from public.invoices where sent_changes is not null)                         as invoices_with_notes;
