-- 051: a brand colour per business (v196, 30 Nov 2026).
--
-- Tal: "when businesses are logged in everything they send the client should
-- have all their own branding". The logo already lives on the row (048); this
-- adds the one colour that the report PDFs, the invoice, the client page and
-- the emails take. '' means Scope's own green. The app normalises what it
-- writes (#rrggbb, lower case); the check keeps a hand-written row honest.
--
-- Also: a subcontractor's view of its host (sub_my_hosts) carries the colour,
-- the way it already carries the logo, so a report a subcontractor produces
-- for the business is drawn in the business's colour too.

alter table public.organisations
  add column if not exists brand_colour text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organisations_brand_colour_hex') then
    alter table public.organisations
      add constraint organisations_brand_colour_hex
      check (brand_colour = '' or brand_colour ~ '^#[0-9a-f]{6}$');
  end if;
end $$;

create or replace function public.sub_my_hosts()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'subId', s.id,
    'orgId', s.org_id,
    'status', s.status,
    'business', case when s.status = 'active' then jsonb_build_object(
        'name', o.name, 'tradingName', o.trading_name, 'abn', o.abn,
        'licenceNumber', o.licence_number, 'phone', o.phone, 'email', o.email,
        'address', o.address, 'website', o.website, 'logoDataUrl', o.logo_data_url,
        'brandColour', o.brand_colour)
      else jsonb_build_object('name', o.name, 'tradingName', o.trading_name) end,
    'me', jsonb_build_object(
        'email', s.email, 'fullName', s.full_name, 'businessName', s.business_name,
        'abn', s.abn, 'phone', s.phone,
        'licenceNumber', s.licence_number, 'licenceExpiry', s.licence_expiry,
        'insurer', s.insurer, 'insurancePolicy', s.insurance_policy,
        'insuranceExpiry', s.insurance_expiry),
    'agreementVersion', s.agreement_version,
    'agreementAcceptedAt', s.agreement_accepted_at,
    'appliedAt', s.applied_at
  ) order by s.applied_at), '[]'::jsonb)
  from public.subcontractors s
  join public.organisations o on o.id = s.org_id
  where s.user_id = auth.uid();
$$;

-- --------------------------------------------------------------- check ---
select
  (select count(*) from information_schema.columns
     where table_schema = 'public' and table_name = 'organisations' and column_name = 'brand_colour') as brand_colour_column,
  (select count(*) from pg_constraint where conname = 'organisations_brand_colour_hex') as hex_check;
