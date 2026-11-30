-- 053: each business's own referral reward (v198, 1 Dec 2026).
--
-- The referral register (035) promised "$50 off the next service" in the
-- code itself: right for Arcadian, wrong for any other business on Scope.
-- The amount is now the business's own, set in Settings, in cents.
-- 5000 ($50) for every business that has not chosen, which is what they all
-- offered before. Each referral row already keeps its own amount_cents, so
-- changing this never changes what an earlier referral was promised.
-- Same limits as referrals.amount_cents: $0 to $1,000.
--
-- Additive and safe to run twice.

alter table public.organisations
  add column if not exists referral_credit_cents integer not null default 5000;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organisations_referral_credit_range') then
    alter table public.organisations
      add constraint organisations_referral_credit_range
      check (referral_credit_cents >= 0 and referral_credit_cents <= 100000);
  end if;
end $$;

-- --------------------------------------------------------------- check ---
select
  (select count(*) from information_schema.columns
     where table_schema = 'public' and table_name = 'organisations' and column_name = 'referral_credit_cents') as column_added,
  (select count(*) from public.organisations where referral_credit_cents <> 5000) as not_fifty;
