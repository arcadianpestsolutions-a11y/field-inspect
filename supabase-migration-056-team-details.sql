-- 056: a team member's name, mobile and licence number, set from the app
-- (v204, 1 Dec 2026).
--
-- v200 texts a technician when a job is given to them, to the mobile in
-- user_roles.phone. Nothing in the app could set that number: user_roles is
-- readable by the business and writable by nobody through the app (migration
-- 033), so the only way in was by hand in the database. Tal: "make all
-- fixes".
--
-- public.team_member_save() is the one way in. It changes the name, mobile
-- and licence number and nothing else: never the role, the business or the
-- email, which stay exactly as they are. Who may use it:
--   - anyone, for their own details;
--   - the business's admin, for anyone in the same business.
-- Somebody in another business is "not on your team", whoever is asking.
--
-- The checks are the server's own, not the app's: a name of at most 80
-- characters, a licence number of at most 40, and a phone number that is
-- empty or 8 to 15 digits with only spaces, brackets, dashes and a leading +
-- around them.
--
-- Additive and safe to run twice.

create or replace function public.team_member_save(
  p_user uuid, p_display_name text, p_phone text, p_licence text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me      uuid := auth.uid();
  my_org  uuid;
  target  public.user_roles%rowtype;
  name_in text := btrim(coalesce(p_display_name, ''));
  phone_in text := btrim(coalesce(p_phone, ''));
  lic_in  text := btrim(coalesce(p_licence, ''));
  digits  text;
begin
  if me is null then
    raise exception 'Sign in again to change team details.' using errcode = '28000';
  end if;
  my_org := public.my_org_id();

  select * into target from public.user_roles where user_id = p_user;
  if not found or target.org_id is distinct from my_org or my_org is null then
    raise exception 'That person is not on your team.' using errcode = '42501';
  end if;
  if p_user <> me and not public.is_admin() then
    raise exception 'Only the business owner can change someone else''s details.' using errcode = '42501';
  end if;

  if char_length(name_in) > 80 then
    raise exception 'A name can be at most 80 characters.' using errcode = '22023';
  end if;
  if char_length(lic_in) > 40 then
    raise exception 'A licence number can be at most 40 characters.' using errcode = '22023';
  end if;
  if phone_in <> '' then
    if phone_in !~ '^\+?[0-9 ()-]+$' then
      raise exception 'A phone number can only have digits, spaces, brackets, dashes and a + at the front.' using errcode = '22023';
    end if;
    digits := regexp_replace(phone_in, '[^0-9]', '', 'g');
    if char_length(digits) < 8 or char_length(digits) > 15 then
      raise exception 'That phone number has % digits; a phone number has 8 to 15.', char_length(digits) using errcode = '22023';
    end if;
  end if;

  update public.user_roles
     set display_name   = name_in,
         phone          = phone_in,
         licence_number = lic_in,
         updated_at     = now()
   where user_id = p_user;

  return jsonb_build_object(
    'userId', p_user, 'email', target.email, 'role', target.role,
    'displayName', name_in, 'phone', phone_in, 'licenceNumber', lic_in
  );
end
$$;

revoke all on function public.team_member_save(uuid, text, text, text) from public, anon;
grant execute on function public.team_member_save(uuid, text, text, text) to authenticated;
